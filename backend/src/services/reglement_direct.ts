/**
 * Les pronostics gagnés pendant le match (8 décembre 2026).
 *
 * Le 2Up se gagne dès que l'équipe compte deux buts d'avance, même si elle
 * se fait rejoindre ensuite. Comme chez 1xBet, il est réglé à ce moment-là :
 * la mise revient dans la bankroll, les combinés qui le contiennent avancent,
 * et l'annonce part pendant le match, sans attendre le coup de sifflet final
 * (puis les 2 h 15 des marchés à événements, donnees_reglement.ts).
 *
 * Le direct est relu toutes les 30 s (syncMatchScores). Deux précautions :
 *  - les buts du flux doivent retomber sur le score affiché
 *    (reglerEnDirect, marches/complementaires.js) ;
 *  - le gain doit se lire sans interruption pendant MAINTIEN_MS : un but
 *    que la VAR annule dans la minute, ou un score corrigé par le
 *    fournisseur, ne règle rien. Au redémarrage du serveur, le décompte
 *    repart de zéro : le règlement est retardé, jamais faux.
 *
 * Un pronostic qui ne devient pas gagnant pendant le match est réglé à la
 * fin, comme avant.
 */
import { prisma } from '../lib/prisma';
import type { AFFixture } from './api_football.service';
import { settleBets } from './bankroll.service';
import { FCM_TOPICS, NotificationService } from './notification.service';
import { regroupementFinDeMatch, titreResultat } from './fin_de_match';
import { country } from '../i18n/football';
import { rencontre } from '../utils/noms_equipes';
import { journal } from '../utils/logger';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const marches = require('../marches/complementaires') as {
  reglerEnDirect(nom: string, valeur: string, direct: DirectMatch): 'WIN' | null;
  marchesAnticipes(): string[];
};

export interface DirectMatch {
  statut: string;
  score: { home: number | null; away: number | null };
  evenements: Array<{ minute: number; extra: number | null; equipe: 'Home' | 'Away'; type: string; detail: string }>;
}

/** Trois minutes : le temps d'une vérification de la VAR et d'une correction du fournisseur. */
export const MAINTIEN_MS = 3 * 60_000;

const notifSvc = new NotificationService();

/** Le direct du fournisseur, ramené à ce que lit reglerEnDirect. */
export function directDe(f: AFFixture): DirectMatch {
  const home = f.teams.home.id, away = f.teams.away.id;
  const evenements: DirectMatch['evenements'] = [];
  for (const e of f.events ?? []) {
    const equipe = e.team?.id === home ? 'Home' : e.team?.id === away ? 'Away' : null;
    if (!equipe || typeof e.time?.elapsed !== 'number') continue;
    evenements.push({ minute: e.time.elapsed, extra: e.time.extra ?? null, equipe, type: e.type ?? '', detail: e.detail ?? '' });
  }
  return { statut: f.fixture.status.short, score: { home: f.goals.home, away: f.goals.away }, evenements };
}

/** Pronostic → depuis quand son gain se lit sans interruption. */
const gagnantsDepuis = new Map<string, number>();

export function _oublierReglementDirect(): void { gagnantsDepuis.clear(); }

/**
 * Règle les pronostics déjà gagnés des matchs en cours ; renvoie leur nombre.
 * Une seule requête par relevé, et seulement s'il y a un match en cours.
 */
export async function reglerPendantLeDirect(direct: AFFixture[], maintenant = Date.now()): Promise<number> {
  const parId = new Map(direct.filter(f => ['1H', 'HT', '2H'].includes(f.fixture.status.short))
    .map(f => [f.fixture.id, f]));
  const noms = marches.marchesAnticipes();
  if (parId.size === 0 || noms.length === 0) {
    gagnantsDepuis.clear();
    return 0;
  }

  const pronos = await prisma.pronostic.findMany({
    where: {
      publicationRecordedAt: { not: null },
      result: null,
      predictionType: 'other',
      marketName: { in: noms },
      match: { source: 'API_FOOTBALL', status: 'LIVE', externalId: { in: [...parId.keys()] } },
    },
    select: {
      id: true, marketName: true, marketValue: true, principalMatchId: true,
      match: { select: { id: true, externalId: true, homeTeam: true, awayTeam: true } },
    },
  });

  const vus = new Set<string>();
  let regles = 0;
  for (const p of pronos) {
    const f = parId.get(p.match.externalId);
    if (!f || !p.marketName || !p.marketValue) continue;
    if (marches.reglerEnDirect(p.marketName, p.marketValue, directDe(f)) !== 'WIN') continue;
    vus.add(p.id);
    const depuis = gagnantsDepuis.get(p.id) ?? maintenant;
    gagnantsDepuis.set(p.id, depuis);
    if (maintenant - depuis < MAINTIEN_MS) continue;

    // Conditionnel : la fin du match, ou un règlement à la main, a pu passer avant.
    const { count } = await prisma.pronostic.updateMany({ where: { id: p.id, result: null }, data: { result: 'WIN' } });
    gagnantsDepuis.delete(p.id);
    vus.delete(p.id);
    if (count === 0) continue;
    regles++;
    const score = `${f.goals.home}-${f.goals.away}`;
    const minute = f.fixture.status.elapsed ?? null;
    journal.info(`[Règlement direct] Pronostic ${p.id} → WIN (${p.marketName} « ${p.marketValue} », ${score}, ${minute ?? '?'}')`);
    settleBets(p.id, 'WIN').catch((err: any) => journal.error('[Règlement direct]', err.message));
    // L'annonce générale, comme à la fin du match : celle du pronostic
    // principal seulement. Même regroupement que la fin du match : le message
    // de fin la remplacera sur le téléphone.
    if (p.principalMatchId === p.match.id) {
      notifSvc.sendToTopic(FCM_TOPICS.match, messageGainEnDirect({
        homeTeam: p.match.homeTeam, awayTeam: p.match.awayTeam,
        homeScore: f.goals.home ?? 0, awayScore: f.goals.away ?? 0, minute, pronosticId: p.id,
      }), regroupementFinDeMatch(p.match.id)).catch((err: any) => journal.error('[Règlement direct]', err.message));
    }
  }
  // Un gain qui ne se lit plus (but annulé, score corrigé) repart de zéro.
  for (const id of [...gagnantsDepuis.keys()]) if (!vus.has(id)) gagnantsDepuis.delete(id);
  return regles;
}

export function messageGainEnDirect(p: {
  homeTeam: string; awayTeam: string; homeScore: number; awayScore: number; minute: number | null; pronosticId: string;
}) {
  const score = `${p.homeScore}-${p.awayScore}`;
  const aLaMinute = p.minute ? ` (${p.minute}')` : '';
  return {
    title:   titreResultat('WIN', 'fr'),
    titleEn: titreResultat('WIN', 'en'),
    body:    `${rencontre(p.homeTeam, p.awayTeam)} — ${score}${aLaMinute} : gagné avant la fin du match`,
    bodyEn:  `${country(p.homeTeam, 'en')} vs ${country(p.awayTeam, 'en')} — ${score}${aLaMinute}: won before full time`,
    data:    { deep_link: `/pronostics/${p.pronosticId}`, type: 'match' },
  };
}
