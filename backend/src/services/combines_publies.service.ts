/**
 * Les combinés publiés par l'équipe, avec le code coupon 1xBet
 * (11 décembre 2026).
 *
 * Décisions de l'utilisateur ce jour-là :
 * - le combiné est visible par tous ; le code coupon, par les abonnés Premium
 *   seulement — le serveur ne l'envoie pas aux autres ;
 * - l'équipe le compose de pronostics PronoWin publiés, réglés avec eux, et
 *   de sélections libres qu'elle règle à la main ;
 * - un onglet « Combinés » dans Pronos et une carte sur l'accueil ;
 * - toutes les versions de l'application, comme le code promo.
 *
 * Les sélections sont celles du coupon chargé chez le bookmaker : elles ne
 * changent plus après la publication. Un pronostic modifié ou supprimé
 * ensuite ne correspond plus au coupon : sa sélection se détache et l'équipe
 * la règle à la main (`detacherSelectionsPubliees`).
 *
 * Le résultat n'est pas stocké : il se lit à chaque fois sur les sélections —
 * celui fixé par l'équipe, sinon celui du pronostic. Une correction de
 * pronostic se reporte donc d'elle-même sur le combiné.
 */
import { prisma } from '../lib/prisma';
import { ErreurMetier } from '../utils/erreurs';
import { journal } from '../utils/logger';
import { rencontre, traduireEquipes } from '../utils/noms_equipes';
import { premiumEnCours } from '../utils/premium';
import { COMBINE_MAX, COMBINE_MIN, COTE_MAX, COTE_MIN, coteTotale, etatCombine, type Resultat } from './combines.service';
import { refusDePari } from './verrou_pari';
import { FCM_TOPICS, NotificationService } from './notification.service';
import type { Tx } from './bankroll_journal';
import { country, prediction } from '../i18n/football';

export const TITRE_MAX = 80;
export const ANALYSE_MAX = 1000;
/** Les codes de réservation du bookmaker : des lettres et des chiffres. */
export const FORMAT_CODE_COUPON = /^[A-Za-z0-9-]{3,40}$/;
/** L'historique que l'application montre. */
export const FENETRE_HISTORIQUE_JOURS = 30;
/** Jusqu'où l'on choisit les pronostics à combiner. */
export const FENETRE_ELIGIBLES_JOURS = 30;

const RESULTATS = new Set(['WIN', 'LOSS', 'PUSH']);

// ─── Le calcul, sans base ────────────────────────────────────────────────────

interface SelectionLue {
  cote: number;
  resultat: string | null;
  pronostic?: { result: string | null } | null;
}

/** Le résultat d'une sélection : celui de l'équipe, sinon celui du pronostic. */
export function resultatSelection(s: SelectionLue): Resultat | null {
  const r = s.resultat ?? s.pronostic?.result ?? null;
  return r && RESULTATS.has(r) ? (r as Resultat) : null;
}

/** Le résultat du combiné : une sélection perdue suffit, sinon toutes réglées. */
export function resultatCombine(selections: SelectionLue[]): Resultat | null {
  return etatCombine(1, selections.map(s => ({ cote: s.cote, result: resultatSelection(s) })), 'XOF').result;
}

export type EtatCombinePublie = 'a_venir' | 'en_cours' | 'gagne' | 'perdu' | 'rembourse';

export function etatDuCombine(resultat: Resultat | null, premierCoupEnvoi: Date, maintenant: Date): EtatCombinePublie {
  if (resultat === 'WIN') return 'gagne';
  if (resultat === 'LOSS') return 'perdu';
  if (resultat === 'PUSH') return 'rembourse';
  return premierCoupEnvoi.getTime() <= maintenant.getTime() ? 'en_cours' : 'a_venir';
}

// ─── Les sélections demandées ────────────────────────────────────────────────

const texte = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const optionnel = (v: unknown) => texte(v) || null;

function lireCote(v: unknown): number | null {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(',', '.'));
  if (!Number.isFinite(n) || n < COTE_MIN || n > COTE_MAX) return null;
  return Math.round(n * 1000) / 1000;
}

interface SelectionResolue {
  pronosticId: string | null;
  matchId: string | null;
  rencontre: string;
  selection: string;
  selectionEn: string | null;
  coupEnvoi: Date;
  cote: number;
  premium: boolean;
}

async function resoudre(entrees: unknown, maintenant: Date, minimum = COMBINE_MIN): Promise<SelectionResolue[]> {
  if (!Array.isArray(entrees) || entrees.length < minimum || entrees.length > COMBINE_MAX) {
    throw new ErreurMetier(minimum === 1
      ? `Un palier compte de 1 à ${COMBINE_MAX} sélections.`
      : `Un combiné compte de ${minimum} à ${COMBINE_MAX} sélections.`, 422, 'COMBINE_SIZE');
  }
  const vusMatchs = new Set<string>();
  const lignes: SelectionResolue[] = [];
  for (const [i, e] of (entrees as any[]).entries()) {
    const rang = `Sélection ${i + 1}`;
    if (e && typeof e.pronostic_id === 'string' && e.pronostic_id) {
      const p = await prisma.pronostic.findUnique({ where: { id: e.pronostic_id }, include: { match: true } });
      if (!p || !p.isPublished || !p.publicationRecordedAt || !p.match) {
        throw new ErreurMetier(`${rang} : pronostic introuvable ou non publié.`, 422, 'PRONOSTIC_NOT_FOUND');
      }
      const duel = rencontre(p.match.homeTeam, p.match.awayTeam);
      if (refusDePari({ resultat: p.result, statutMatch: p.match.status, dateMatch: p.match.matchDate, maintenant })) {
        throw new ErreurMetier(`${rang} (${duel}) : le match a commencé ou le pronostic est déjà réglé.`, 422, 'BET_CLOSED');
      }
      if (vusMatchs.has(p.matchId)) {
        throw new ErreurMetier(`Deux sélections de ${duel} ne se combinent pas : leurs issues sont liées.`, 422, 'COMBINE_SAME_MATCH');
      }
      vusMatchs.add(p.matchId);
      // La cote du coupon peut différer de celle du pronostic : celle que
      // l'équipe a lue chez le bookmaker en chargeant le coupon.
      const cote = e.cote == null || e.cote === '' ? lireCote(p.oddsRecommended) : lireCote(e.cote);
      if (cote == null) throw new ErreurMetier(`${rang} : cote invalide, entre 1,01 et 1 000.`, 422, 'COMBINE_ODDS');
      lignes.push({
        pronosticId: p.id, matchId: p.matchId, rencontre: duel,
        selection: traduireEquipes(p.predictionLabel, [p.match.homeTeam, p.match.awayTeam]),
        selectionEn: p.predictionLabelEn || prediction(p.predictionLabel, 'en', p.match.homeTeam, p.match.awayTeam).text,
        coupEnvoi: p.match.matchDate, cote, premium: p.isPremium,
      });
      continue;
    }
    const libre = e?.libre;
    const duel = texte(libre?.rencontre);
    const selection = texte(libre?.selection);
    const selectionEn = optionnel(libre?.selection_en);
    const cote = lireCote(libre?.cote);
    const coupEnvoi = new Date(texte(libre?.coup_envoi));
    if (duel.length < 3 || duel.length > 80) throw new ErreurMetier(`${rang} : indique le match (3 à 80 caractères).`, 422, 'COMBINE_FREE_MATCH');
    if (selection.length < 2 || selection.length > 80) throw new ErreurMetier(`${rang} : indique la sélection (2 à 80 caractères).`, 422, 'COMBINE_FREE_SELECTION');
    if (selectionEn && selectionEn.length > 80) throw new ErreurMetier(`${rang} : la sélection en anglais dépasse 80 caractères.`, 422, 'COMBINE_FREE_SELECTION');
    if (cote == null) throw new ErreurMetier(`${rang} : cote invalide, entre 1,01 et 1 000.`, 422, 'COMBINE_ODDS');
    if (!Number.isFinite(coupEnvoi.getTime())) throw new ErreurMetier(`${rang} : indique la date et l'heure du match.`, 422, 'COMBINE_FREE_DATE');
    if (coupEnvoi.getTime() <= maintenant.getTime()) {
      throw new ErreurMetier(`${rang} (${duel}) : le match a déjà commencé.`, 422, 'BET_CLOSED');
    }
    lignes.push({ pronosticId: null, matchId: null, rencontre: duel, selection, selectionEn, coupEnvoi, cote, premium: false });
  }
  return lignes;
}

interface ChampsTexte { titre: string; titreEn: string | null; analyse: string | null; analyseEn: string | null; codeCoupon: string }

function lireChamps(entree: any): ChampsTexte {
  const titre = texte(entree?.titre);
  const titreEn = optionnel(entree?.titre_en);
  const analyse = optionnel(entree?.analyse);
  const analyseEn = optionnel(entree?.analyse_en);
  const codeCoupon = texte(entree?.code_coupon);
  if (titre.length < 2 || titre.length > TITRE_MAX) throw new ErreurMetier(`Le titre compte de 2 à ${TITRE_MAX} caractères.`, 422, 'COMBINE_TITLE');
  if (titreEn && titreEn.length > TITRE_MAX) throw new ErreurMetier(`Le titre anglais dépasse ${TITRE_MAX} caractères.`, 422, 'COMBINE_TITLE');
  if ((analyse?.length ?? 0) > ANALYSE_MAX || (analyseEn?.length ?? 0) > ANALYSE_MAX) {
    throw new ErreurMetier(`L'analyse dépasse ${ANALYSE_MAX} caractères.`, 422, 'COMBINE_ANALYSIS');
  }
  if (!FORMAT_CODE_COUPON.test(codeCoupon)) {
    throw new ErreurMetier('Code coupon invalide : 3 à 40 lettres ou chiffres, tel que le bookmaker l’affiche.', 422, 'COMBINE_CODE');
  }
  return { titre, titreEn, analyse, analyseEn, codeCoupon };
}

// ─── L'équipe publie, corrige, retire, règle ─────────────────────────────────

/**
 * Un palier de montante (13 décembre 2026) : un combiné rattaché à sa
 * montante, qui peut ne compter qu'une sélection, et dont l'annonce dit le
 * palier. Les vérifications propres à la montante sont dans montantes.service.ts.
 */
export interface PalierAPublier { montanteId: string; palier: number; titreMontante: string; titreMontanteEn: string | null }

/** POST /admin/combines — publie le combiné et, sur demande, l'annonce. */
export async function publierCombine(entree: any, auteur: string, maintenant = new Date(), palier: PalierAPublier | null = null) {
  const champs = lireChamps(entree);
  const lignes = await resoudre(entree?.selections, maintenant, palier ? 1 : COMBINE_MIN);
  const premierCoupEnvoi = new Date(Math.min(...lignes.map(l => l.coupEnvoi.getTime())));
  const combine = await prisma.combinePublie.create({
    data: {
      ...champs, auteur, coteTotale: coteTotale(lignes.map(l => l.cote)), premierCoupEnvoi,
      ...(palier ? { montanteId: palier.montanteId, palier: palier.palier } : {}),
      selections: { create: lignes.map((l, ordre) => ({ ...l, ordre })) },
    },
    include: { selections: true },
  });
  if (entree?.notifier === true || entree?.notifier === 'true' || entree?.notifier === '1') {
    (palier ? notifierPalierPublie(palier, combine.selections.length) : notifierCombinePublie(combine))
      .catch((e: Error) => journal.error('[Combinés]', e.message));
  }
  return combine;
}

async function trouver(id: string) {
  const c = await prisma.combinePublie.findUnique({ where: { id } });
  if (!c) throw new ErreurMetier('Combiné introuvable.', 404, 'COMBINE_NOT_FOUND');
  return c;
}

/** POST /admin/combines/:id — titre, analyse et code, avant le premier coup d'envoi. */
export async function modifierCombine(id: string, entree: any, maintenant = new Date()) {
  const c = await trouver(id);
  if (c.premierCoupEnvoi.getTime() <= maintenant.getTime()) {
    throw new ErreurMetier('Le premier match a commencé : le combiné ne se modifie plus.', 409, 'COMBINE_STARTED');
  }
  return prisma.combinePublie.update({ where: { id }, data: lireChamps(entree) });
}

/** POST /admin/combines/:id/retirer — avant le premier coup d'envoi ; le remettre, toujours. */
export async function retirerCombine(id: string, retire: boolean, maintenant = new Date()) {
  const c = await trouver(id);
  if (retire && c.premierCoupEnvoi.getTime() <= maintenant.getTime()) {
    throw new ErreurMetier('Le premier match a commencé : le combiné reste dans l’historique.', 409, 'COMBINE_STARTED');
  }
  return prisma.combinePublie.update({ where: { id }, data: { retire } });
}

/**
 * POST /admin/combines/:id/selections/:selectionId/resultat — l'équipe règle
 * une sélection (ou rend la main au pronostic : `null`), une fois son match
 * commencé.
 */
export async function reglerSelectionPubliee(combineId: string, selectionId: string, resultat: unknown, maintenant = new Date()) {
  if (!(resultat === null || (typeof resultat === 'string' && RESULTATS.has(resultat)))) {
    throw new ErreurMetier('Résultat invalide.', 422, 'RESULT_INVALID');
  }
  const s = await prisma.combinePublieSelection.findUnique({ where: { id: selectionId } });
  if (!s || s.combineId !== combineId) throw new ErreurMetier('Sélection introuvable.', 404, 'SELECTION_NOT_FOUND');
  if (resultat !== null && s.coupEnvoi.getTime() > maintenant.getTime()) {
    throw new ErreurMetier('Ce match n’a pas commencé : son résultat ne se fixe pas encore.', 409, 'MATCH_NOT_STARTED');
  }
  await prisma.combinePublieSelection.update({ where: { id: selectionId }, data: { resultat: resultat as string | null } });
  return lireCombineAdmin(combineId, maintenant);
}

/**
 * Un pronostic modifié ou supprimé avant son coup d'envoi ne correspond plus
 * au coupon : ses sélections publiées se détachent, l'équipe les règle à la
 * main. Dans la transaction de l'appelant.
 */
export async function detacherSelectionsPubliees(tx: Tx, pronosticId: string) {
  const { count } = await tx.combinePublieSelection.updateMany({ where: { pronosticId }, data: { pronosticId: null } });
  return count;
}

const notifSvc = new NotificationService();

/** L'annonce de la publication : le titre et le nombre de sélections, jamais une sélection. */
export function notifierCombinePublie(c: { id: string; titre: string; titreEn: string | null; selections: unknown[] }) {
  const n = c.selections.length;
  return notifSvc.sendToTopic(FCM_TOPICS.match, {
    title: 'Nouveau combiné publié',
    titleEn: 'New accumulator published',
    body: `${c.titre} : ${n} sélections, à découvrir dans l’onglet Combinés.`,
    bodyEn: `${c.titreEn ?? c.titre}: ${n} selections, in the Accumulators tab.`,
    data: { type: 'match', deep_link: '/pronostics?onglet=combines' },
  });
}

/** L'annonce d'un palier : la montante et le numéro, jamais une sélection. */
export function notifierPalierPublie(p: PalierAPublier, n: number) {
  return notifSvc.sendToTopic(FCM_TOPICS.match, {
    title: `Montante : palier ${p.palier} publié`,
    titleEn: `Ladder: step ${p.palier} published`,
    body: `${p.titreMontante} : ${n} sélection${n > 1 ? 's' : ''} à jouer, dans l’onglet Montante.`,
    bodyEn: `${p.titreMontanteEn ?? p.titreMontante}: ${n} selection${n > 1 ? 's' : ''} to play, in the Ladder tab.`,
    data: { type: 'match', deep_link: '/pronostics?onglet=montante' },
  });
}

// ─── La lecture ──────────────────────────────────────────────────────────────

export const AVEC_SELECTIONS = {
  selections: {
    orderBy: { ordre: 'asc' as const },
    include: { pronostic: { select: { id: true, result: true, isPublished: true } }, match: true },
  },
};

export type CombineLu = NonNullable<Awaited<ReturnType<typeof lireAvecSelections>>>;

function lireAvecSelections(id: string) {
  return prisma.combinePublie.findUnique({ where: { id }, include: AVEC_SELECTIONS });
}

/** Le match tel qu'il se joue : statut, score, minute. */
function direct(m: CombineLu['selections'][number]['match']) {
  if (!m) return { statut_match: null, score: null, minute: null, phase: null };
  return {
    statut_match: m.status,
    score: m.homeScore != null && m.awayScore != null ? `${m.homeScore}-${m.awayScore}` : null,
    minute: m.elapsedMinutes ?? null,
    phase: m.phase ?? null,
  };
}

/** Une sélection pour l'application ; celle d'un pronostic Premium se cache aux gratuits. */
function selectionPublique(s: CombineLu['selections'][number], premium: boolean) {
  const verrouillee = s.premium && !premium;
  return {
    id: s.id,
    ordre: s.ordre,
    rencontre: s.match ? rencontre(s.match.homeTeam, s.match.awayTeam) : s.rencontre,
    rencontre_en: s.match ? `${country(s.match.homeTeam, 'en')} – ${country(s.match.awayTeam, 'en')}` : s.rencontre,
    selection: verrouillee ? null : s.selection,
    selection_en: verrouillee ? null : (s.selectionEn ?? s.selection),
    cote: verrouillee ? null : s.cote,
    verrouillee,
    premium: s.premium,
    coup_envoi: s.coupEnvoi,
    result: resultatSelection(s),
    match_id: s.matchId,
    ...direct(s.match),
  };
}

/** Un combiné pour l'application. Le code coupon ne part qu'aux abonnés Premium. */
export function combinePublic(c: CombineLu, premium: boolean, maintenant = new Date()) {
  const selections = c.selections.map(s => selectionPublique(s, premium));
  const resultat = resultatCombine(c.selections);
  return {
    id: c.id,
    titre: c.titre,
    titre_en: c.titreEn ?? c.titre,
    analyse: c.analyse,
    analyse_en: c.analyseEn ?? c.analyse,
    // Le produit dévoilerait la cote d'une sélection cachée.
    cote_totale: selections.some(s => s.verrouillee) ? null : c.coteTotale,
    nombre_selections: selections.length,
    premier_coup_envoi: c.premierCoupEnvoi,
    publie_le: c.publieLe,
    result: resultat,
    etat: etatDuCombine(resultat, c.premierCoupEnvoi, maintenant),
    code_coupon: premium ? c.codeCoupon : null,
    code_reserve_premium: !premium,
    selections,
  };
}

/** GET /combines — les combinés ouverts d'abord, puis l'historique récent. */
export async function listerCombinesPublics(userId: string | undefined, maintenant = new Date()) {
  const user = userId
    ? await prisma.user.findUnique({ where: { id: userId }, select: { subscriptionPlan: true, subscriptionExpiresAt: true } })
    : null;
  const premium = !!user && premiumEnCours(user, maintenant);
  const lus = await prisma.combinePublie.findMany({
    // Les paliers de montante vivent dans leur montante.
    where: { retire: false, montanteId: null, premierCoupEnvoi: { gte: new Date(maintenant.getTime() - FENETRE_HISTORIQUE_JOURS * 86_400_000) } },
    orderBy: { premierCoupEnvoi: 'desc' },
    take: 40,
    include: AVEC_SELECTIONS,
  });
  const combines = lus.map(c => combinePublic(c, premium, maintenant));
  const ouverts = combines.filter(c => c.result === null)
    .sort((a, b) => a.premier_coup_envoi.getTime() - b.premier_coup_envoi.getTime());
  const regles = combines.filter(c => c.result !== null);
  return { premium, combines: [...ouverts, ...regles] };
}

/** Un combiné pour le panneau : tout, code compris. */
export function combineAdmin(c: CombineLu, maintenant: Date) {
  const resultat = resultatCombine(c.selections);
  return {
    id: c.id, titre: c.titre, titreEn: c.titreEn, analyse: c.analyse, analyseEn: c.analyseEn,
    codeCoupon: c.codeCoupon, coteTotale: c.coteTotale, premierCoupEnvoi: c.premierCoupEnvoi,
    retire: c.retire, auteur: c.auteur, publieLe: c.publieLe, modifieLe: c.modifieLe,
    montanteId: c.montanteId, palier: c.palier,
    resultat, etat: etatDuCombine(resultat, c.premierCoupEnvoi, maintenant),
    modifiable: c.premierCoupEnvoi.getTime() > maintenant.getTime(),
    selections: c.selections.map(s => ({
      id: s.id, ordre: s.ordre, rencontre: s.match ? rencontre(s.match.homeTeam, s.match.awayTeam) : s.rencontre,
      selection: s.selection, selectionEn: s.selectionEn, cote: s.cote, coupEnvoi: s.coupEnvoi, premium: s.premium,
      // pronostic : réglée avec lui ; detachee : pronostic modifié ou supprimé ; libre : saisie.
      source: s.pronosticId ? 'pronostic' : s.matchId ? 'detachee' : 'libre',
      pronosticId: s.pronosticId, matchId: s.matchId,
      resultatPronostic: s.pronostic?.result ?? null,
      resultatFixe: s.resultat,
      resultat: resultatSelection(s),
      commence: s.coupEnvoi.getTime() <= maintenant.getTime(),
      ...direct(s.match),
    })),
  };
}

export async function lireCombineAdmin(id: string, maintenant = new Date()) {
  const c = await lireAvecSelections(id);
  if (!c) throw new ErreurMetier('Combiné introuvable.', 404, 'COMBINE_NOT_FOUND');
  return combineAdmin(c, maintenant);
}

export const PAR_PAGE_ADMIN = 30;

/** GET /admin/combines — du plus récent au plus ancien, retirés compris. */
export async function listerCombinesAdmin(page = 1, maintenant = new Date()) {
  const p = Math.max(1, Math.floor(page) || 1);
  const [total, lus] = await Promise.all([
    prisma.combinePublie.count({ where: { montanteId: null } }),
    prisma.combinePublie.findMany({
      where: { montanteId: null },
      orderBy: { publieLe: 'desc' }, skip: (p - 1) * PAR_PAGE_ADMIN, take: PAR_PAGE_ADMIN, include: AVEC_SELECTIONS,
    }),
  ]);
  return { total, page: p, parPage: PAR_PAGE_ADMIN, combines: lus.map(c => combineAdmin(c, maintenant)) };
}

/**
 * GET /admin/combines/eligibles — les pronostics publiés qu'on peut encore
 * combiner : match à venir dans les 30 jours, résultat inconnu, gratuit ou Premium.
 */
export async function pronosticsEligibles(maintenant = new Date()) {
  const lus = await prisma.pronostic.findMany({
    where: {
      isPublished: true, publicationRecordedAt: { not: null }, result: null,
      match: { matchDate: { gt: maintenant, lte: new Date(maintenant.getTime() + FENETRE_ELIGIBLES_JOURS * 86_400_000) } },
    },
    include: { match: true },
    orderBy: { match: { matchDate: 'asc' } },
    take: 300,
  });
  return lus
    .filter(p => !refusDePari({ resultat: p.result, statutMatch: p.match.status, dateMatch: p.match.matchDate, maintenant }))
    .map(p => ({
      id: p.id,
      matchId: p.matchId,
      rencontre: rencontre(p.match.homeTeam, p.match.awayTeam),
      ligue: p.match.league,
      coupEnvoi: p.match.matchDate,
      selection: traduireEquipes(p.predictionLabel, [p.match.homeTeam, p.match.awayTeam]),
      cote: p.oddsRecommended,
      premium: p.isPremium,
    }));
}
