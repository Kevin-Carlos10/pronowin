import { prisma } from '../lib/prisma';
import { country } from '../i18n/football';
import { Groupeur } from '../utils/groupeur';
import { journal } from '../utils/logger';
import { enumerer, nomEquipe, rencontre } from '../utils/noms_equipes';
import { messageFinDeMatch, regroupementFinDeMatch, type Issue } from './fin_de_match';
import { FCM_TOPICS, NotificationService } from './notification.service';

/**
 * Moins de notifications, mieux remplies (25 décembre 2026).
 *
 * Chaque pronostic prévenait tous les membres trois fois : à la publication,
 * une heure avant le match, au résultat. Le 3 décembre, dix-huit pronostics
 * ont pu faire sonner chaque téléphone cinquante-quatre fois. Et qui suivait
 * douze ligues a reçu 1 332 alertes en quatorze jours, deux par match.
 *
 * Ce qui arrive en rafale part maintenant en un seul message. Un élément seul
 * garde le message d'avant, mot pour mot. Restent immédiats : un pronostic
 * publié pendant le match, et tout ce qu'un membre suit de près — un match,
 * une équipe, un pari en cours.
 */
const MINUTE = 60_000;

/** Les pronostics se publient à la suite : 7 sur 10 à moins de 2 minutes du précédent. */
export const ATTENTE_PUBLICATIONS = { attente: 3 * MINUTE, maximum: 12 * MINUTE };
/** Trop près du coup d'envoi pour attendre : le message arriverait match commencé. */
export const DERNIERES_MINUTES = 20 * MINUTE;
/** Les matchs d'une même heure finissent à quelques minutes d'écart. */
export const ATTENTE_RESULTATS = { attente: 6 * MINUTE, maximum: 18 * MINUTE };
export const ATTENTE_DEBUTS_LIGUE = { attente: 4 * MINUTE, maximum: 12 * MINUTE };
export const ATTENTE_FINS_LIGUE = { attente: 12 * MINUTE, maximum: 40 * MINUTE };

const notifSvc = () => new NotificationService();
const surErreur = (e: Error) => journal.error('[Annonces groupées]', e.message);

const affiche = (m: { homeTeam: string; awayTeam: string }, langue: 'fr' | 'en') => langue === 'fr'
  ? rencontre(m.homeTeam, m.awayTeam)
  : `${country(m.homeTeam, 'en')} vs ${country(m.awayTeam, 'en')}`;

type Score = { homeTeam: string; awayTeam: string; homeScore: number; awayScore: number };
const score = (m: Score, langue: 'fr' | 'en') => langue === 'fr'
  ? `${nomEquipe(m.homeTeam)} ${m.homeScore}-${m.awayScore} ${nomEquipe(m.awayTeam)}`
  : `${country(m.homeTeam, 'en')} ${m.homeScore}-${m.awayScore} ${country(m.awayTeam, 'en')}`;

// ── Les pronostics publiés ───────────────────────────────────────────────────

export type Publication = Parameters<NotificationService['notifyPronosticPublished']>[0];

/** Le message d'un lot : combien, dont combien de VIP, et les matchs — jamais la sélection. */
export function messagePublications(lot: Publication[]) {
  const n = lot.length;
  const vip = lot.filter((p) => p.isPremium).length;
  const matchs = [...new Map(lot.map((p) => [`${p.homeTeam}|${p.awayTeam}`, p])).values()];
  return {
    title:   vip === n ? `${n} nouveaux pronostics VIP` : `${n} nouveaux pronostics${vip ? `, dont ${vip} VIP` : ''}`,
    titleEn: vip === n ? `${n} new VIP predictions` : `${n} new predictions${vip ? `, ${vip} VIP` : ''}`,
    body:    enumerer(matchs.map((m) => affiche(m, 'fr')), 'fr'),
    bodyEn:  enumerer(matchs.map((m) => affiche(m, 'en')), 'en'),
    data:    { type: 'match', deep_link: matchs.length === 1 ? `/pronostics/${lot[0].pronosticId}` : '/pronostics' },
  };
}

const publications = new Groupeur<Publication>({
  ...ATTENTE_PUBLICATIONS, surErreur, identite: (p) => p.pronosticId,
  envoyer: async (_cle, lot) => {
    // Relu au moment de l'envoi : un pronostic retiré pendant l'attente n'est
    // plus annoncé, et un pronostic passé VIP ne montre pas sa sélection.
    const enLigne = new Map((await prisma.pronostic.findMany({
      where:  { id: { in: lot.map((p) => p.pronosticId) }, isPublished: true },
      select: { id: true, isPremium: true, match: { select: { status: true } } },
    })).map((p) => [p.id, p]));
    const aAnnoncer = lot
      .filter((p) => enLigne.has(p.pronosticId) && enLigne.get(p.pronosticId)!.match.status !== 'FINISHED')
      .map((p) => ({ ...p, isPremium: enLigne.get(p.pronosticId)!.isPremium,
        matchStatus: enLigne.get(p.pronosticId)!.match.status }));
    if (aAnnoncer.length === 0) return;
    if (aAnnoncer.length === 1) { await notifSvc().notifyPronosticPublished(aAnnoncer[0]); return; }
    await notifSvc().sendToTopic(FCM_TOPICS.match, messagePublications(aAnnoncer));
  },
});

/** Annonce un pronostic publié, avec ceux publiés à la suite. */
export function annoncerPublication(p: Publication, coupEnvoi: Date): void {
  if (p.matchStatus === 'LIVE' || coupEnvoi.getTime() - Date.now() < DERNIERES_MINUTES) {
    // Pendant le match, ou juste avant, chaque minute compte.
    notifSvc().notifyPronosticPublished(p).catch(surErreur);
    return;
  }
  publications.ajouter('tous', p);
}

// ── Les résultats ────────────────────────────────────────────────────────────

export type Resultat = Parameters<NotificationService['notifyMatchResult']>[0];

export function messageResultats(lot: Resultat[]) {
  const n = (r: Issue) => lot.filter((x) => x.result === r).length;
  const pl = (k: number) => (k > 1 ? 's' : '');
  const fr = [n('WIN') && `${n('WIN')} gagné${pl(n('WIN'))}`, n('LOSS') && `${n('LOSS')} perdu${pl(n('LOSS'))}`,
    n('PUSH') && `${n('PUSH')} remboursé${pl(n('PUSH'))}`].filter(Boolean).join(', ');
  const en = [n('WIN') && `${n('WIN')} won`, n('LOSS') && `${n('LOSS')} lost`,
    n('PUSH') && `${n('PUSH')} refunded`].filter(Boolean).join(', ');
  return {
    title:   `Pronostics : ${fr}`,
    titleEn: `Predictions: ${en}`,
    body:    enumerer(lot.map((m) => score(m, 'fr')), 'fr'),
    bodyEn:  enumerer(lot.map((m) => score(m, 'en')), 'en'),
    data:    { type: 'match', deep_link: '/pronostics' },
  };
}

const resultats = new Groupeur<Resultat>({
  ...ATTENTE_RESULTATS, surErreur, identite: (r) => r.matchId,
  envoyer: async (_cle, lot) => {
    if (lot.length === 1) await notifSvc().notifyMatchResult(lot[0]);
    else await notifSvc().sendToTopic(FCM_TOPICS.match, messageResultats(lot));
  },
});

/** Annonce à tous le résultat du pronostic principal d'un match. */
export function annoncerResultat(r: Resultat): void {
  resultats.ajouter('tous', r);
}

// ── Les matchs d'une ligue suivie ────────────────────────────────────────────

/** Un match qui commence, pour qui ne le suit que par sa ligue. */
export type Debut = { matchId: string; homeTeam: string; awayTeam: string; lien: string };

export function messageDebuts(lot: Debut[]) {
  return {
    title:   `${lot.length} matchs ont commencé`,
    titleEn: `${lot.length} matches have kicked off`,
    body:    enumerer(lot.map((m) => affiche(m, 'fr')), 'fr'),
    bodyEn:  enumerer(lot.map((m) => affiche(m, 'en')), 'en'),
    data:    { type: 'match_live', deep_link: '/pronostics' },
  };
}

const debuts = new Groupeur<Debut>({
  ...ATTENTE_DEBUTS_LIGUE, surErreur, identite: (m) => m.matchId,
  envoyer: async (userId, lot) => {
    if (lot.length === 1) { await notifSvc().sendToUser(userId, messageCoupEnvoi(lot[0]), 'match'); return; }
    // Le nouveau message remplace le précédent sur le téléphone.
    await notifSvc().sendToUser(userId, { ...messageDebuts(lot), regroupement: 'ligues-debuts' }, 'match');
  },
});

/** Le coup d'envoi d'un match, seul. */
export const messageCoupEnvoi = (m: Debut) => ({
  title: 'Match en direct !',
  body:  `${rencontre(m.homeTeam, m.awayTeam)} vient de commencer.`,
  data:  { type: 'match_live', deep_link: m.lien, match_id: m.matchId },
});

export function annoncerDebutLigue(userId: string, m: Debut): void {
  debuts.ajouter(userId, m);
}

export type Fin = Parameters<typeof messageFinDeMatch>[0];

export function messageFins(lot: Fin[]) {
  return {
    title:   `${lot.length} matchs terminés`,
    titleEn: `${lot.length} matches finished`,
    body:    enumerer(lot.map((m) => score(m, 'fr')), 'fr'),
    bodyEn:  enumerer(lot.map((m) => score(m, 'en')), 'en'),
    data:    { type: 'match_finished', deep_link: '/pronostics' },
  };
}

const fins = new Groupeur<Fin>({
  ...ATTENTE_FINS_LIGUE, surErreur, identite: (m) => m.matchId,
  envoyer: async (userId, lot) => {
    if (lot.length === 1) {
      await notifSvc().sendToUser(userId, {
        ...messageFinDeMatch(lot[0]), regroupement: regroupementFinDeMatch(lot[0].matchId) }, 'match');
      return;
    }
    await notifSvc().sendToUser(userId, { ...messageFins(lot), regroupement: 'ligues-fins' }, 'match');
  },
});

/** Le score final, pour qui ne suit le match que par sa ligue. */
export function annoncerFinLigue(userId: string, m: Fin): void {
  fins.ajouter(userId, m);
}

/** À l'arrêt du serveur : ce qui attend part maintenant, plutôt que jamais. */
export async function viderAnnonces(): Promise<void> {
  await Promise.all([publications.vider(), resultats.vider(), debuts.vider(), fins.vider()]);
}
