/**
 * Le fournisseur des données football refuse nos requêtes (7 décembre 2026).
 *
 * Dans la nuit du 6 au 7 décembre, l'abonnement API-Football a expiré à
 * minuit : pendant dix heures, plus de 3 500 requêtes ont été refusées. Il
 * n'y avait plus de scores, plus de direct, plus de règlement. Le tableau de
 * bord n'en disait rien : la synchronisation « réussissait » sans relever
 * aucun match, et chaque refus ne laissait qu'une ligne parmi d'autres dans
 * le journal.
 *
 * Une requête mal formée est refusée seule, entre des réponses valides. Une
 * série de refus sans aucune réponse valide, c'est le compte : abonnement
 * expiré, quota épuisé, clé révoquée, ou fournisseur injoignable. Au bout de
 * DELAI_ALERTE_MS, une alerte part, une seule fois par série ; à la première
 * réponse valide, un second message dit que c'est rétabli.
 */
import { envoyerAlerteAdmin } from './email.service';
import { noterAlerteFournisseur, noterRefusFournisseur, noterReussiteFournisseur, type EtatFournisseur } from './etat_taches';
import { journal } from '../utils/logger';

/** Dix minutes : le direct est relu toutes les 30 s, une série si longue n'est pas un hasard. */
export const DELAI_ALERTE_MS = 10 * 60_000;

/** Le motif donné par le fournisseur : `errors` est un objet ou une liste. */
export function motifDuRefus(errors: unknown): string {
  if (!errors || typeof errors !== 'object') return 'refus sans motif';
  const parties = Array.isArray(errors)
    ? errors.map((v) => (typeof v === 'string' ? v : JSON.stringify(v)))
    : Object.entries(errors as Record<string, unknown>)
        .map(([k, v]) => `${k} : ${typeof v === 'string' ? v : JSON.stringify(v)}`);
  return parties.join(' · ').slice(0, 200) || 'refus sans motif';
}

/**
 * Le motif d'une erreur réseau ou HTTP qui vise le compte ou le fournisseur
 * entier, ou null : une erreur levée chez nous (réserve de quota, annulation)
 * ou une 404 ne dit rien de l'état du fournisseur.
 */
export function refusReseau(e: any): string | null {
  if (!e?.isAxiosError || e.code === 'ERR_CANCELED') return null;
  const statut = e.response?.status;
  if (statut === undefined) return `fournisseur injoignable (${e.code ?? e.message ?? 'réseau'})`;
  if (statut >= 500 || statut === 401 || statut === 403 || statut === 429) return `HTTP ${statut}`;
  return null;
}

const heure = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;

export function corpsAlerte(e: EtatFournisseur): string {
  return [
    `Le fournisseur des données football (API-Football) refuse toutes nos requêtes depuis ${heure(e.refusDepuis!)}.`,
    `${e.refus} requêtes refusées. Motif donné : ${e.motif ?? 'aucun'}.`,
    '',
    'Pendant ce temps : plus de scores, plus de direct, plus de règlement des pronostics.',
    'Causes possibles : abonnement expiré, quota du jour épuisé, clé révoquée.',
    'Compte : https://dashboard.api-football.com',
    'Santé du système : https://pronowin.space/admin',
  ].join('\n');
}

/** Un refus : noté, et l'alerte part quand la série dure. */
export function refusDuFournisseur(motif: string, maintenant = new Date()): void {
  const e = noterRefusFournisseur(motif, maintenant);
  if (e.alerteLe || !e.refusDepuis) return;
  if (maintenant.getTime() - Date.parse(e.refusDepuis) < DELAI_ALERTE_MS) return;
  noterAlerteFournisseur(maintenant);
  journal.error(`[Fournisseur football] refus continus depuis ${e.refusDepuis} (${e.refus}) : ${e.motif}`);
  void envoyerAlerteAdmin('PronoWin — données football refusées', corpsAlerte(e)).catch(() => false);
}

/** Une réponse valide : la série est close ; si elle avait alerté, on le dit. */
export function reussiteDuFournisseur(maintenant = new Date()): void {
  const avant = noterReussiteFournisseur(maintenant);
  if (!avant.refusDepuis || !avant.alerteLe) return;
  journal.info(`[Fournisseur football] rétabli après une série de refus depuis ${avant.refusDepuis}`);
  void envoyerAlerteAdmin('PronoWin — données football rétablies', [
    `Le fournisseur des données football répond de nouveau depuis ${heure(maintenant.toISOString())}.`,
    `Il refusait nos requêtes depuis ${heure(avant.refusDepuis)} (${avant.refus} refus).`,
    'La synchronisation des scores reprend d\'elle-même.',
  ].join('\n')).catch(() => false);
}
