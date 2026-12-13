/**
 * Les montantes de l'équipe (13 décembre 2026).
 *
 * Décisions de l'utilisateur ce jour-là :
 * - une mise de départ et un objectif : chaque palier rejoue tout le capital,
 *   une défaite arrête la montante, l'objectif atteint la termine gagnée ;
 * - un palier est un combiné publié (combines_publies.service.ts) : une ou
 *   plusieurs sélections, pronostics PronoWin ou libres, et un code coupon ;
 * - suivie par tous, le code coupon réservé au Premium, comme les combinés ;
 * - un onglet « Montante » dans Pronos et une carte sur l'accueil.
 *
 * Ni le capital ni l'état ne sont stockés : ils se recalculent sur les
 * paliers et leurs résultats. Une correction de résultat se reporte donc
 * d'elle-même sur toute la montante.
 */
import { prisma } from '../lib/prisma';
import { ErreurMetier } from '../utils/erreurs';
import { premiumEnCours } from '../utils/premium';
import {
  AVEC_SELECTIONS, combineAdmin, combinePublic, publierCombine, resultatCombine, resultatSelection,
  type CombineLu,
} from './combines_publies.service';
import type { Resultat } from './combines.service';

export const MISE_MIN = 100;
export const MISE_MAX = 10_000_000;
export const OBJECTIF_MAX = 1_000_000_000;
/** L'historique que l'application montre, après la fin d'une montante. */
export const FENETRE_HISTORIQUE_JOURS = 30;

export type StatutMontante = 'en_cours' | 'gagnee' | 'perdue' | 'arretee';

// ─── Le calcul, sans base ────────────────────────────────────────────────────

interface SelectionLue { cote: number; resultat: string | null; pronostic?: { result: string | null } | null }
interface PalierLu { id: string; palier: number | null; retire: boolean; publieLe: Date; selections: SelectionLue[] }

/** Ce que rend un palier gagné : le produit des cotes gagnées (une remboursée compte pour 1). */
export function multiplicateur(selections: SelectionLue[]): number {
  return selections.filter(s => resultatSelection(s) === 'WIN').reduce((p, s) => p * s.cote, 1);
}

export interface PalierCalcule {
  id: string;
  numero: number;
  /** Le capital joué sur ce palier. */
  mise: number;
  resultat: Resultat | null;
  /** Le capital après le palier ; nul tant qu'il est en jeu. */
  capitalApres: number | null;
}

/**
 * L'état d'une montante d'après ses paliers. Les paliers retirés ne comptent
 * pas ; les autres se jouent dans l'ordre de leur numéro.
 */
export function etatMontante(
  m: { miseDepart: number; objectif: number; arreteeLe: Date | null },
  paliers: PalierLu[],
) {
  const effectifs = paliers.filter(p => !p.retire)
    .sort((a, b) => (a.palier ?? 0) - (b.palier ?? 0) || a.publieLe.getTime() - b.publieLe.getTime());
  let capital = m.miseDepart;
  let statut: StatutMontante = 'en_cours';
  let enJeu: string | null = null;
  const calcules: PalierCalcule[] = [];
  for (const [i, p] of effectifs.entries()) {
    if (statut !== 'en_cours' || enJeu) break;
    const resultat = resultatCombine(p.selections);
    const mise = capital;
    if (resultat === null) {
      enJeu = p.id;
      calcules.push({ id: p.id, numero: i + 1, mise, resultat, capitalApres: null });
      continue;
    }
    if (resultat === 'LOSS') {
      capital = 0;
      statut = 'perdue';
    } else if (resultat === 'WIN') {
      capital = Math.round(capital * multiplicateur(p.selections));
    }
    calcules.push({ id: p.id, numero: i + 1, mise, resultat, capitalApres: capital });
    if (statut === 'en_cours' && capital >= m.objectif) statut = 'gagnee';
  }
  if (statut === 'en_cours' && !enJeu && m.arreteeLe) statut = 'arretee';
  return {
    statut,
    capital,
    paliers: calcules,
    palierEnJeu: enJeu,
    prochainNumero: calcules.length + 1,
    peutAjouterPalier: statut === 'en_cours' && !enJeu && !m.arreteeLe,
  };
}

// ─── L'équipe lance, publie, arrête ──────────────────────────────────────────

const texte = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const optionnel = (v: unknown) => texte(v) || null;
/** « 1 000 », « 1000 » ou 1000 : un entier en FCFA, sinon NaN. */
function montant(v: unknown): number {
  const brut = typeof v === 'number' ? String(v) : texte(v).replace(/[\s  ]/g, '');
  return /^\d+$/.test(brut) ? Number(brut) : NaN;
}

/** POST /admin/montantes — lance une montante, sans palier encore. */
export async function creerMontante(entree: any, auteur: string) {
  const titre = texte(entree?.titre);
  const titreEn = optionnel(entree?.titre_en);
  const description = optionnel(entree?.description);
  const descriptionEn = optionnel(entree?.description_en);
  const miseDepart = montant(entree?.mise_depart);
  const objectif = montant(entree?.objectif);
  if (titre.length < 2 || titre.length > 80) throw new ErreurMetier('Le titre compte de 2 à 80 caractères.', 422, 'MONTANTE_TITLE');
  if (titreEn && titreEn.length > 80) throw new ErreurMetier('Le titre anglais dépasse 80 caractères.', 422, 'MONTANTE_TITLE');
  if ((description?.length ?? 0) > 1000 || (descriptionEn?.length ?? 0) > 1000) {
    throw new ErreurMetier('La présentation dépasse 1 000 caractères.', 422, 'MONTANTE_DESCRIPTION');
  }
  if (!Number.isInteger(miseDepart) || miseDepart < MISE_MIN || miseDepart > MISE_MAX) {
    throw new ErreurMetier('Mise de départ invalide : un nombre entier de FCFA, de 100 à 10 000 000.', 422, 'MONTANTE_STAKE');
  }
  if (!Number.isInteger(objectif) || objectif <= miseDepart || objectif > OBJECTIF_MAX) {
    throw new ErreurMetier('Objectif invalide : un nombre entier de FCFA, supérieur à la mise de départ.', 422, 'MONTANTE_TARGET');
  }
  return prisma.montante.create({ data: { titre, titreEn, description, descriptionEn, miseDepart, objectif, auteur } });
}

function lireMontante(id: string) {
  return prisma.montante.findUnique({
    where: { id },
    include: { paliers: { include: AVEC_SELECTIONS, orderBy: { publieLe: 'asc' } } },
  });
}

async function trouver(id: string) {
  const m = await lireMontante(id);
  if (!m) throw new ErreurMetier('Montante introuvable.', 404, 'MONTANTE_NOT_FOUND');
  return m;
}

function refusPalier(etat: ReturnType<typeof etatMontante>, numeroEnJeu: number | null): ErreurMetier {
  if (etat.statut === 'gagnee') return new ErreurMetier('La montante a atteint son objectif : elle est terminée.', 409, 'MONTANTE_OVER');
  if (etat.statut === 'perdue') return new ErreurMetier('La montante est perdue : elle est terminée.', 409, 'MONTANTE_OVER');
  if (etat.statut === 'arretee') return new ErreurMetier('La montante est arrêtée.', 409, 'MONTANTE_OVER');
  return new ErreurMetier(`Le palier ${numeroEnJeu ?? ''} est en jeu : attendez son résultat avant de publier le suivant.`, 409, 'STEP_PENDING');
}

/**
 * POST /admin/montantes/:id/paliers — publie le palier suivant : la montante
 * est en cours et le palier précédent est réglé (gagné ou remboursé).
 */
export async function publierPalier(id: string, entree: any, auteur: string, maintenant = new Date()) {
  const m = await trouver(id);
  const etat = etatMontante(m, m.paliers);
  if (!etat.peutAjouterPalier) {
    throw refusPalier(etat, etat.paliers.find(p => p.id === etat.palierEnJeu)?.numero ?? null);
  }
  return publierCombine(entree, auteur, maintenant, {
    montanteId: m.id, palier: etat.prochainNumero, titreMontante: m.titre, titreMontanteEn: m.titreEn,
  });
}

/** POST /admin/montantes/:id/arreter — avant son terme, sans palier en jeu. */
export async function arreterMontante(id: string, maintenant = new Date()) {
  const m = await trouver(id);
  const etat = etatMontante(m, m.paliers);
  if (!etat.peutAjouterPalier) throw refusPalier(etat, etat.paliers.find(p => p.id === etat.palierEnJeu)?.numero ?? null);
  return prisma.montante.update({ where: { id }, data: { arreteeLe: maintenant } });
}

// ─── La lecture ──────────────────────────────────────────────────────────────

type MontanteLue = NonNullable<Awaited<ReturnType<typeof lireMontante>>>;

/** La date du dernier mouvement : le dernier coup d'envoi, ou la création. */
function derniereActivite(m: MontanteLue): number {
  return Math.max(m.creeLe.getTime(), m.arreteeLe?.getTime() ?? 0, ...m.paliers.map(p => p.premierCoupEnvoi.getTime()));
}

/** Une montante pour l'application : le code coupon de chaque palier ne part qu'aux abonnés. */
export function montantePublique(m: MontanteLue, premium: boolean, maintenant = new Date()) {
  const etat = etatMontante(m, m.paliers);
  const parId = new Map<string, CombineLu>(m.paliers.map(p => [p.id, p]));
  return {
    id: m.id,
    titre: m.titre,
    titre_en: m.titreEn ?? m.titre,
    description: m.description,
    description_en: m.descriptionEn ?? m.description,
    mise_depart: m.miseDepart,
    objectif: m.objectif,
    capital: etat.capital,
    statut: etat.statut,
    progression: Math.min(1, Math.round((etat.capital / m.objectif) * 1000) / 1000),
    paliers: etat.paliers.map(p => {
      const c = combinePublic(parId.get(p.id)!, premium, maintenant);
      return {
        ...c,
        numero: p.numero,
        mise: p.mise,
        // Le gain dévoilerait la cote d'une sélection cachée.
        gain_potentiel: c.cote_totale == null ? null : Math.round(p.mise * c.cote_totale),
        capital_apres: p.capitalApres,
      };
    }),
  };
}

/** GET /montantes — celles en cours d'abord, puis celles terminées depuis moins de 30 jours. */
export async function listerMontantesPubliques(userId: string | undefined, maintenant = new Date()) {
  const user = userId
    ? await prisma.user.findUnique({ where: { id: userId }, select: { subscriptionPlan: true, subscriptionExpiresAt: true } })
    : null;
  const premium = !!user && premiumEnCours(user, maintenant);
  const lues = await prisma.montante.findMany({
    orderBy: { creeLe: 'desc' },
    take: 30,
    include: { paliers: { where: { retire: false }, include: AVEC_SELECTIONS, orderBy: { publieLe: 'asc' } } },
  });
  const limite = maintenant.getTime() - FENETRE_HISTORIQUE_JOURS * 86_400_000;
  const montantes = lues.map(m => ({ m, vue: montantePublique(m, premium, maintenant) }))
    .filter(({ m, vue }) => vue.statut === 'en_cours' || derniereActivite(m) >= limite)
    .map(({ vue }) => vue);
  return {
    premium,
    montantes: [...montantes.filter(v => v.statut === 'en_cours'), ...montantes.filter(v => v.statut !== 'en_cours')],
  };
}

function montanteAdmin(m: MontanteLue, maintenant: Date) {
  const etat = etatMontante(m, m.paliers);
  const calcules = new Map(etat.paliers.map(p => [p.id, p]));
  const enJeu = etat.paliers.find(p => p.id === etat.palierEnJeu);
  return {
    id: m.id, titre: m.titre, titreEn: m.titreEn, description: m.description, descriptionEn: m.descriptionEn,
    miseDepart: m.miseDepart, objectif: m.objectif, arreteeLe: m.arreteeLe, auteur: m.auteur, creeLe: m.creeLe,
    statut: etat.statut, capital: etat.capital, prochainNumero: etat.prochainNumero,
    peutAjouterPalier: etat.peutAjouterPalier, palierEnJeu: enJeu?.numero ?? null,
    paliers: m.paliers.map(p => {
      const calcul = calcules.get(p.id);
      return { ...combineAdmin(p, maintenant), numero: calcul?.numero ?? null, mise: calcul?.mise ?? null, capitalApres: calcul?.capitalApres ?? null };
    }),
  };
}

export async function lireMontanteAdmin(id: string, maintenant = new Date()) {
  return montanteAdmin(await trouver(id), maintenant);
}

/** GET /admin/montantes — de la plus récente à la plus ancienne. */
export async function listerMontantesAdmin(maintenant = new Date()) {
  const lues = await prisma.montante.findMany({
    orderBy: { creeLe: 'desc' }, take: 100,
    include: { paliers: { include: AVEC_SELECTIONS, orderBy: { publieLe: 'asc' } } },
  });
  return { montantes: lues.map(m => montanteAdmin(m, maintenant)) };
}
