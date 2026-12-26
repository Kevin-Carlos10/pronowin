/**
 * La fin d'un match, une fois par personne (28 novembre 2026).
 *
 * Un abonné qui suivait un match recevait, au coup de sifflet final :
 *   - « Fin de match : … » ;
 *   - « Pronostic gagnant ! … » pour chaque pronostic du match ;
 *   - l'annonce générale « Pronostic gagnant ! », envoyée à tous ceux qui ont
 *     gardé les alertes de match.
 * Celui qui suivait une équipe recevait « Fin de match » et l'annonce
 * générale. Le même résultat arrivait donc deux ou trois fois.
 *
 * Désormais, chacun reçoit un seul message personnel : le résultat du
 * pronostic principal et le score — avec le pronostic et les autres
 * pronostics du match pour qui suit le match —, ou « Fin de match » sans
 * pronostic réglé. L'annonce générale part une fois par match, et porte le
 * même regroupement : sur un téléphone qui reçoit les deux, la seconde
 * remplace la première.
 */
import { country, prediction } from '../i18n/football';
import { nomEquipe, traduireEquipes } from '../utils/noms_equipes';

export type Issue = 'WIN' | 'LOSS' | 'PUSH';

/** L'étiquette commune aux messages de fin d'un match. */
export const regroupementFinDeMatch = (matchId: string) => `fin-${matchId}`;

const TITRES: Record<Issue, { fr: string; en: string }> = {
  WIN:  { fr: 'Pronostic gagnant !', en: 'Winning prediction!' },
  LOSS: { fr: 'Pronostic perdant',   en: 'Losing prediction' },
  PUSH: { fr: 'Pronostic remboursé', en: 'Prediction refunded' },
};

export const titreResultat = (r: Issue, langue: 'fr' | 'en') => TITRES[r][langue];

/** « · Autres pronostics : 1 gagné, 1 perdu » ; vide sans autre pronostic. */
function resumeAutres(autres: Issue[], langue: 'fr' | 'en'): string {
  if (!autres.length) return '';
  const n = (r: Issue) => autres.filter(x => x === r).length;
  const pl = (k: number) => (k > 1 ? 's' : '');
  const morceaux = langue === 'fr'
    ? [n('WIN') && `${n('WIN')} gagné${pl(n('WIN'))}`, n('LOSS') && `${n('LOSS')} perdu${pl(n('LOSS'))}`,
       n('PUSH') && `${n('PUSH')} remboursé${pl(n('PUSH'))}`]
    : [n('WIN') && `${n('WIN')} won`, n('LOSS') && `${n('LOSS')} lost`, n('PUSH') && `${n('PUSH')} refunded`];
  const liste = morceaux.filter(Boolean).join(', ');
  return langue === 'fr' ? ` · Autres pronostics : ${liste}` : ` · Other picks: ${liste}`;
}

export function messageFinDeMatch(p: {
  matchId: string; homeTeam: string; awayTeam: string; homeScore: number; awayScore: number;
  /** Le pronostic principal réglé ; null : pas de pronostic, ou pas encore réglé. */
  principal: { id: string; predictionLabel: string; predictionLabelEn?: string | null; result: Issue } | null;
  /** Les issues des autres pronostics du match, réglés en même temps. */
  autres?: Issue[];
  /**
   * Pour qui suit le match : le pronostic et les autres pronostics. Qui suit
   * une équipe ou une ligue lit le résultat et le score.
   */
  avecPronostic: boolean;
}) {
  const dom = nomEquipe(p.homeTeam);
  const ext = nomEquipe(p.awayTeam);
  const domEn = country(p.homeTeam, 'en');
  const extEn = country(p.awayTeam, 'en');
  const lien = `/pronostics/${p.principal?.id ?? p.matchId}`;

  if (!p.principal) {
    return {
      title:   `Fin de match : ${dom} ${p.homeScore} - ${p.awayScore} ${ext}`,
      titleEn: `Full time: ${domEn} ${p.homeScore} - ${p.awayScore} ${extEn}`,
      body:    'Le match est terminé.',
      bodyEn:  'The match is over.',
      data:    { type: 'match_finished', deep_link: lien, match_id: p.matchId },
    };
  }

  const score = `${p.homeScore}-${p.awayScore}`;
  // « Domicile » et « Extérieur » prennent le nom des équipes, comme dans
  // l'application.
  const avecEquipes = p.principal.predictionLabel
    .replace(/\bDomicile\b/g, p.homeTeam).replace(/\bExtérieur\b/g, p.awayTeam);
  const libelleFr = traduireEquipes(avecEquipes, [p.homeTeam, p.awayTeam]);
  const libelleEn = p.principal.predictionLabelEn
    || prediction(p.principal.predictionLabel, 'en', p.homeTeam, p.awayTeam).text;
  const autres = p.avecPronostic ? p.autres ?? [] : [];
  return {
    title:   titreResultat(p.principal.result, 'fr'),
    titleEn: titreResultat(p.principal.result, 'en'),
    body:    `${dom} ${score} ${ext}` + (p.avecPronostic ? ` · Prono : ${libelleFr}` : '') + resumeAutres(autres, 'fr'),
    bodyEn:  `${domEn} ${score} ${extEn}` + (p.avecPronostic ? ` · Pick: ${libelleEn}` : '') + resumeAutres(autres, 'en'),
    data:    { type: 'prono_result', deep_link: lien, match_id: p.matchId },
  };
}
