import { journal } from '../utils/logger';
import type { ConfigGeniusPay } from './geniuspay.service';

/**
 * Les opérateurs Mobile Money proposés avant la page GeniusPay (26 décembre
 * 2026).
 *
 * Tout le monde arrivait sur la même page GeniusPay, quel que soit son pays.
 * Sur vingt membres qui avaient ouvert un paiement, la plupart n'avaient jamais
 * choisi de moyen, et deux membres du Cameroun avaient essayé dix fois un
 * prestataire qui n'y sert pas. L'application demande maintenant le pays et
 * l'opérateur, et le paiement s'ouvre directement chez lui.
 *
 * ── D'où vient la liste ──────────────────────────────────────────────────
 *
 * 1. `GET /pawapay/providers` : les opérateurs que GeniusPay déclare ouverts,
 *    pays par pays. C'est la source la plus sûre.
 * 2. Le Burkina, le Mali et le Togo n'y figurent pas. Pour eux, les codes de
 *    la documentation GeniusPay (« Codes de paiement »), qui nomme ces pays.
 *
 * Un opérateur annoncé mais refusé à l'ouverture ne bloque personne :
 * `creerPaiement` retombe alors sur la page GeniusPay.
 *
 * ── Pourquoi la zone franc seulement ─────────────────────────────────────
 *
 * Nos prix sont en francs CFA. L'Afrique de l'Ouest (XOF) et l'Afrique
 * centrale (XAF) ont la même parité avec l'euro : 6 000 valent 6 000. Ailleurs
 * (Congo-Kinshasa, Ouganda…), la documentation ne dit pas qui convertit : un
 * abonné pourrait payer 6 000 shillings. Ces pays gardent la page GeniusPay.
 */

export interface MoyenPaiement {
  /** Notre nom de l'opérateur, stable : orange_money, mtn_money… */
  code: string;
  nom:  string;
}
export interface PaysPaiement {
  pays:      string;
  indicatif: string;
  /** Nombres de chiffres possibles d'un numéro, sans l'indicatif. */
  longueurs: number[];
  moyens:    MoyenPaiement[];
}
/** Ce que GeniusPay attend pour ouvrir le paiement chez l'opérateur. */
export interface ChoixDirect { code: string; pays: string; telephone: string; api: Record<string, string> }

interface MoyenInterne extends MoyenPaiement { api: Record<string, string> }

/** La zone franc : indicatif, et longueur des numéros. */
const ZONE_FRANC: Record<string, { indicatif: string; longueurs: number[] }> = {
  BF: { indicatif: '226', longueurs: [8] },
  CI: { indicatif: '225', longueurs: [10] },
  SN: { indicatif: '221', longueurs: [9] },
  ML: { indicatif: '223', longueurs: [8] },
  // Dix chiffres depuis novembre 2024 ; les comptes plus anciens en ont huit.
  BJ: { indicatif: '229', longueurs: [8, 10] },
  TG: { indicatif: '228', longueurs: [8] },
  NE: { indicatif: '227', longueurs: [8] },
  GW: { indicatif: '245', longueurs: [7, 9] },
  CM: { indicatif: '237', longueurs: [9] },
  GA: { indicatif: '241', longueurs: [8, 9] },
  CG: { indicatif: '242', longueurs: [9] },
  TD: { indicatif: '235', longueurs: [8] },
  CF: { indicatif: '236', longueurs: [8] },
  GQ: { indicatif: '240', longueurs: [9] },
};

const NOMS: Record<string, string> = {
  orange_money: 'Orange Money', mtn_money: 'MTN Mobile Money', moov_money: 'Moov Money',
  airtel_money: 'Airtel Money', free_money: 'Free Money', wave: 'Wave', mpesa: 'M-Pesa',
};

/** Codes de la documentation GeniusPay, pour les pays qu'elle nomme. */
const DOCUMENTES: Record<string, string[]> = {
  BF: ['orange_money', 'moov_money'],
  ML: ['orange_money'],
  TG: ['moov_money'],
  CI: ['wave', 'moov_money'],
};

/** « ORANGE_CMR » → « orange_money ». */
function codeDe(fournisseur: string): string {
  const f = fournisseur.toUpperCase();
  if (f.includes('MPESA'))      return 'mpesa';
  if (f.startsWith('ORANGE_'))  return 'orange_money';
  if (f.startsWith('MTN_'))     return 'mtn_money';
  if (f.startsWith('MOOV_'))    return 'moov_money';
  if (f.startsWith('AIRTEL_'))  return 'airtel_money';
  if (f.startsWith('FREE_'))    return 'free_money';
  if (f.startsWith('WAVE_'))    return 'wave';
  return f.toLowerCase();
}

/** Le catalogue, à partir de la réponse de GeniusPay (`null` : injoignable). */
export function construireCatalogue(reponse: any): Map<string, MoyenInterne[]> {
  const catalogue = new Map<string, MoyenInterne[]>();
  const ajouter = (pays: string, m: MoyenInterne) => {
    if (!ZONE_FRANC[pays]) return;
    const liste = catalogue.get(pays) ?? [];
    if (!liste.some((x) => x.code === m.code)) liste.push(m);
    catalogue.set(pays, liste);
  };
  for (const p of Array.isArray(reponse?.countries) ? reponse.countries : []) {
    for (const f of Array.isArray(p?.providers) ? p.providers : []) {
      if (typeof f?.code !== 'string') continue;
      const code = codeDe(f.code);
      ajouter(String(p.country ?? '').toUpperCase(), {
        code, nom: NOMS[code] ?? String(f.name ?? f.code),
        api: { payment_method: 'pawapay', mmo_provider: f.code },
      });
    }
  }
  for (const [pays, codes] of Object.entries(DOCUMENTES)) {
    for (const code of codes) ajouter(pays, { code, nom: NOMS[code], api: { payment_method: code } });
  }
  return catalogue;
}

const DUREE_MS = 12 * 3_600_000;
/** GeniusPay injoignable : on réessaie vite, sans l'appeler à chaque écran. */
const REESSAI_MS = 5 * 60_000;
let memoire: { catalogue: Map<string, MoyenInterne[]>; jusqua: number } | null = null;
let enCours: Promise<Map<string, MoyenInterne[]>> | null = null;

/** Pour les bancs : repartir sans mémoire. */
export function oublierCatalogue() { memoire = null; enCours = null; }

type LireOperateurs = (cfg: ConfigGeniusPay) => Promise<any>;

async function catalogue(cfg: ConfigGeniusPay, lire: LireOperateurs) {
  if (memoire && Date.now() < memoire.jusqua) return memoire.catalogue;
  enCours ??= (async () => {
    try {
      const c = construireCatalogue(await lire(cfg));
      memoire = { catalogue: c, jusqua: Date.now() + DUREE_MS };
    } catch (e: any) {
      journal.warn('[GeniusPay] Liste des opérateurs illisible', { statut: e?.response?.status, message: e?.message });
      // La dernière liste connue, sinon les seuls codes de la documentation.
      memoire = { catalogue: memoire?.catalogue ?? construireCatalogue(null), jusqua: Date.now() + REESSAI_MS };
    } finally { enCours = null; }
    return memoire!.catalogue;
  })();
  return enCours;
}

/** Les pays où l'application propose l'opérateur elle-même. */
export async function paysProposes(cfg: ConfigGeniusPay, lire: LireOperateurs): Promise<PaysPaiement[]> {
  return [...await catalogue(cfg, lire)].map(([pays, moyens]) => ({
    pays, ...ZONE_FRANC[pays], moyens: moyens.map(({ code, nom }) => ({ code, nom })),
  }));
}

/** « +226 70 12 34 56 » → « +22670123456 », ou `null` si ce n'est pas un numéro. */
export function telephoneNormalise(brut: unknown): string | null {
  const s = String(brut ?? '').replace(/[\s.\-()]/g, '');
  return /^\+\d{8,15}$/.test(s) ? s : null;
}

/** Le numéro appartient-il à ce pays, avec le bon nombre de chiffres ? */
export function numeroDuPays(telephone: string, pays: string): boolean {
  const z = ZONE_FRANC[pays];
  return !!z && telephone.startsWith(`+${z.indicatif}`)
    && z.longueurs.includes(telephone.length - 1 - z.indicatif.length);
}

/** L'opérateur demandé, ou `null` s'il n'est pas (ou plus) proposé. */
export async function trouverMoyen(
  cfg: ConfigGeniusPay, lire: LireOperateurs, pays: string, code: string,
): Promise<MoyenInterne | null> {
  return (await catalogue(cfg, lire)).get(pays)?.find((m) => m.code === code) ?? null;
}
