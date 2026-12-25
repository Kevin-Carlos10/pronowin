import { optionalText } from '../i18n/editorial';
import { filtrePremiumEnCours } from '../utils/premium';
﻿import { Prisma, MatchSource, Match } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { ApiFootballService, apiFootballService, mapAFStatus, matchStatusPriority, type AFFixture } from './api_football.service';
import { NotificationService } from './notification.service';
import {
  annulerParisSelectionModifiee, notifierPronosticRetire, notifierSelectionModifiee, settleBets, type PariAnnule,
} from './bankroll.service';
import { refusDePari } from './verrou_pari';
// Moteur de règlement — extrait dans son propre module pour être testable
// sans base de données (cf. settlement.ts).
import { _resolvePronosticResult, type ScoreLine } from './settlement';
import { resoudrePronostic } from './donnees_reglement';
import { reglerPendantLeDirect } from './reglement_direct';
import { estVerrouille } from './verrou_pronostic';
import { construireRecherche } from './recherche_matchs';
import { ErreurMetier } from '../utils/erreurs';
import { journal } from '../utils/logger';
import {
  messageCartonRouge, messageDeBut, messageMiTemps, messagePenaltyManque, messageVarPenalty,
  releverEvenements, releverScores,
  _oublierEtatsDuDirect, _oublierScoresDuDirect, type EvenementsDirect, type Score,
} from './alertes_direct';
import { suiveursDuMatch, suiveursParLien, type CategorieAlerte } from './suiveurs_match';
import { annoncerDebutLigue, annoncerFinLigue, annoncerResultat, messageCoupEnvoi } from './annonces_groupees';
import { messageFinDeMatch, regroupementFinDeMatch, type Issue } from './fin_de_match';
import { pourcentageConfiance, pourcentageDepuisNiveau } from '../utils/confiance';

const notifSvc  = new NotificationService();

// Filet de sécurité anti-blocage (syncMatchScores) : throttle par match pour
// éviter de re-questionner à chaque cycle de sync (jusqu'à toutes les 30s
// désormais, 24h/24) des matchs dont l'API ne renverra jamais de statut
// final (amicaux/jeunes/féminines mal alimentés). Sans ça, mesuré en
// conditions réelles : ~27 requêtes/min en continu rien que pour ~30 matchs
// jamais résolus, de quoi épuiser le quota Pro (7 500/j) en 3-4h.
// 45 min (et non 30) pour garder de la marge maintenant que le scan
// principal tourne 24h/24 au lieu de 18h/24 avec blackout.
/** Matchs vus dans le direct du fournisseur au cycle de synchronisation précédent. */
let directPrecedent = new Set<number>();
/** Le direct a été relevé au moins une fois depuis le démarrage du serveur. */
let directReleve = false;
/**
 * Coups d'envoi déjà annoncés (id du match en base → instant). Deux chemins
 * peuvent annoncer le même : le passage « en direct » en base, et l'entrée
 * dans le direct du fournisseur.
 */
const coupsEnvoiAnnonces = new Map<string, number>();
/** Pour les tests. */
export function _oublierDirectPrecedent(): void {
  directPrecedent = new Set();
  directReleve = false;
  coupsEnvoiAnnonces.clear();
  _oublierScoresDuDirect();
  _oublierEtatsDuDirect();
}


const staleRetryBackoff = new Map<number, number>(); // externalId → dernier essai (ms)
const STALE_RETRY_INTERVAL = 45 * 60 * 1000; // 45 min entre deux tentatives sur le même match

/**
 * Intervalle entre deux relectures d'un match bloqué, selon son ancienneté.
 *
 * Un match resté « à venir » un mois après sa date (report sans nouvelle
 * date, donnée jamais mise à jour par la source) était relu toutes les 45
 * minutes, sans fin : 25 matchs de plus d'un mois le 18 octobre. Plus il est
 * ancien, moins la source a de chances d'avoir changé d'avis.
 */
export function intervalleNouvelEssai(dateMatch: Date, maintenant = Date.now()): number {
  const age = maintenant - dateMatch.getTime();
  const jour = 24 * 60 * 60 * 1000;
  if (age > 7 * jour) return 24 * 60 * 60 * 1000;
  if (age > 3 * jour) return 6 * 60 * 60 * 1000;
  return STALE_RETRY_INTERVAL;
}

/**
 * La cote en dessous de laquelle un pronostic ne peut pas être publié.
 *
 * ── Pourquoi 1,20 ─────────────────────────────────────────────────────────
 *
 * Le seuil de rentabilité d'un pari vaut `1 / cote`. À 1,20 il faut déjà
 * gagner 83 % des fois pour seulement rentrer dans ses frais ; à 1,13, 88,5 %.
 * En dessous, l'espérance ne dépend plus de la qualité de l'analyse mais d'un
 * taux de réussite que presque personne ne tient.
 *
 * Mesuré sur les 136 premiers pronostics réglés : la tranche 1,00–1,25 a rendu
 * −4,3 %, toutes les tranches au-dessus étaient positives. Ce n'est pas un
 * chiffre à recopier dans un message — il vieillira —, c'est ce qui a fixé le
 * seuil.
 *
 * ── Ce que la règle bloque, et ce qu'elle laisse passer ───────────────────
 *
 * Elle bloque la **publication** : c'est elle qui rend le pronostic visible et
 * qui déclenche la notification. Un brouillon à 1,15 reste permis — une cote
 * bouge, et un pronostic préparé tôt peut devenir publiable plus tard.
 *
 * Elle ne touche ni la dépublication, ni la saisie d'un résultat. Des
 * pronostics sous 1,20 existent déjà en base, publiés avant la règle : il faut
 * pouvoir les retirer et les régler.
 */
export const COTE_MINIMALE_PUBLICATION = 1.2;

/**
 * Refuse la publication d'un pronostic dont la cote est trop basse.
 *
 * Écrit `!(cote >= seuil)` et non `cote < seuil` : `NaN < 1.2` vaut `false`, et
 * un champ vide — `parseFloat('')` — serait passé sans un mot. Une cote
 * absente n'est pas une cote suffisante.
 */
export function verifierCotePublication(cote: number): void {
  if (!Number.isFinite(cote)) {
    throw new Error('Cote recommandée manquante ou invalide : impossible de publier.');
  }
  if (!(cote >= COTE_MINIMALE_PUBLICATION)) {
    const affichee = cote.toFixed(2).replace('.', ',');
    const minimum  = COTE_MINIMALE_PUBLICATION.toFixed(2).replace('.', ',');
    const equilibre = Math.round(100 / cote);
    throw new Error(
      `Cote de ${affichee} trop basse pour être publiée : le minimum est ${minimum}. ` +
      `À cette cote, il faut gagner ${equilibre} % des fois rien que pour ne pas perdre d'argent. ` +
      `Vous pouvez l'enregistrer en brouillon si la cote peut encore monter.`,
    );
  }
}

/**
 * `Match.hasPublishedPronostic`, recalculé : vrai dès qu'un des pronostics du
 * match est publié (plusieurs par match, 23 novembre 2026).
 *
 * Et le principal — celui que la liste et la fiche du match montrent en tête —
 * est un pronostic publié dès qu'il en existe un. Sinon un principal resté
 * brouillon, ou dépublié, masquait les autres : la liste annonçait « +1
 * prono » sur un match « sans pronostic », et la fiche ne le montrait pas.
 * Le plus ancien des publiés prend alors sa place.
 */
async function majPronosticPublie(tx: Prisma.TransactionClient, matchId: string) {
  const publies = await tx.pronostic.count({ where: { matchId, isPublished: true } });
  await tx.match.update({ where: { id: matchId }, data: { hasPublishedPronostic: publies > 0 } });
  if (publies === 0) return;

  const principal = await tx.pronostic.findUnique({
    where: { principalMatchId: matchId }, select: { id: true, isPublished: true } });
  if (principal?.isPublished) return;
  const promu = await tx.pronostic.findFirst({
    where: { matchId, isPublished: true }, orderBy: { createdAt: 'asc' }, select: { id: true } });
  if (!promu) return;
  // L'index unique : l'ancien principal cède sa place avant.
  if (principal) await tx.pronostic.update({ where: { id: principal.id }, data: { principalMatchId: null } });
  await tx.pronostic.update({ where: { id: promu.id }, data: { principalMatchId: matchId } });
}

export class PronosticsService {

  // Set en mémoire pour éviter les doublons de notif "match bientôt"
  // (réinitialisé au redémarrage du serveur — acceptable car les matchs changent chaque jour)

  // ─── CRON — Notifier "match dans 1h" ─────────────────────────────────────────
  /**
   * À appeler toutes les 15 minutes depuis index.ts.
   * Cherche les matchs programmés dans 45-75 min avec un pronostic publié
   * et envoie une notification push à tous les abonnés au topic "match_alerts".
   */
  async checkMatchesSoon(): Promise<{ notified: number }> {
    const now  = new Date();
    const from = new Date(now.getTime() + 45 * 60_000); // +45 min
    const to   = new Date(now.getTime() + 75 * 60_000); // +75 min

    const matches = await prisma.match.findMany({
      where: {
        matchDate: { gte: from, lte: to },
        status:    'SCHEDULED',
        alertSent: false,
        pronostic: { isPublished: true },
      },
      include: { pronostic: true },
    });

    if (!matches.length) return { notified: 0 };
    // Un message pour tous les matchs de l'heure qui vient ; un par match ne
    // part plus qu'à ceux qui le suivent (25 décembre 2026).
    try {
      await notifSvc.notifyMatchesSoon(matches.map(m => ({
        homeTeam: m.homeTeam, awayTeam: m.awayTeam, pronosticId: m.pronostic!.id, matchId: m.id })));
      await prisma.match.updateMany({ where: { id: { in: matches.map(m => m.id) } }, data: { alertSent: true } });
      return { notified: matches.length };
    } catch (err: any) {
      journal.error('[MatchSoon] Erreur notif :', err.message);
      return { notified: 0 };
    }
  }


  // ─── ADMIN — Récupérer les matchs depuis Football-Data.org ──────────────────
  /**
   * Filtre de compétition du panneau admin.
   *
   * La valeur vide signifiait « grandes ligues + amicaux » et il fallait
   * choisir « ALL » pour tout voir — alors que l'appel API ramène de toute
   * façon l'intégralité des matchs (7 requêtes par jour, quel que soit le
   * filtre) et que le tri se fait ensuite en mémoire. Le défaut jetait donc
   * 90 % de ce qui était déjà payé.
   *
   * Désormais : vide (ou 'ALL', conservé pour les liens existants) = tout,
   * 'MAJORS' = les grandes ligues et les amicaux, sinon la ligue demandée.
   */
  private static readonly MAJORS = 'MAJORS';

  /** Nombre maximum de matchs rendus par la liste admin. */
  private static readonly PLAFOND_LISTE = 400;

  /**
   * Ordre d'importance des compétitions dans la vue « Tout ».
   *
   * Triée par date seule, la liste ouvrait sur l'AFC Women's Champions League
   * et la 3. Division norvégienne — ce sont simplement les premiers coups
   * d'envoi de la journée. Les rencontres qu'on pronostique se trouvaient
   * plusieurs centaines de lignes plus bas, hors du plafond d'affichage.
   *
   * Quatre rangs, aucun palmarès inventé dans le code :
   *   1. les compétitions cartographiées (LEAGUE_MAP), dans l'ordre ci-dessous ;
   *   2. celles que l'administrateur a activées dans /admin/leagues — sa
   *      propre déclaration de ce qui compte, qu'il peut changer sans toucher
   *      au code ;
   *   3. les amicaux : ils ont leur place dans le catalogue mais aucun enjeu
   *      sportif, donc derrière tout ce qui a été explicitement retenu ;
   *   4. le reste.
   *
   * À rang égal, l'ordre chronologique reprend la main.
   */
  private static readonly ORDRE_MAJEURES = [
    'WC',        // Coupe du monde
    'CL',        // Ligue des champions
    'PL', 'PD', 'SA', 'BL1', 'FL1',   // les cinq grands championnats
  ];

  private static readonly RANG_ACTIVEE = 100;
  private static readonly RANG_AMICAL  = 150;
  private static readonly RANG_AUTRE   = 200;

  /** Codes des compétitions activées pour le flux public. */
  private async _codesActives(): Promise<Set<string>> {
    try {
      const rows = await prisma.leagueVisibility.findMany({
        where:  { isVisible: true },
        select: { leagueCode: true },
      });
      return new Set(rows.map(r => r.leagueCode));
    } catch {
      return new Set();
    }
  }

  private static _rangLigue(code: string, actives: Set<string>): number {
    const i = PronosticsService.ORDRE_MAJEURES.indexOf(code);
    if (i >= 0) return i;
    if (actives.has(code))    return PronosticsService.RANG_ACTIVEE;
    if (code === 'FRIENDLY')  return PronosticsService.RANG_AMICAL;
    return PronosticsService.RANG_AUTRE;
  }

  /** Clause Prisma correspondant au filtre — pour les vues lues en base. */
  private static _clauseLigue(code?: string): Prisma.MatchWhereInput {
    if (code === PronosticsService.MAJORS) {
      return { leagueCode: { in: ApiFootballService.majorLeagueCodes() } };
    }
    if (code && code !== 'ALL') return { leagueCode: code };
    return {};
  }

  /** Même filtre, en prédicat — pour les fixtures encore en mémoire. */
  private static _gardeLigue(code?: string): (leagueCode: string) => boolean {
    if (code === PronosticsService.MAJORS) {
      const majors = ApiFootballService.majorLeagueCodes();
      return c => majors.includes(c);
    }
    if (code && code !== 'ALL') return c => c === code;
    return () => true;
  }

  async fetchUpcomingMatchesForAdmin(
    competitionCode?: string, search?: string, date?: string,
    mine?: boolean, live?: boolean, limite?: number,
  ) {
    // "Match en direct" → uniquement les matchs actuellement en cours,
    // lecture DB pure (statut tenu à jour par le cron de sync).
    if (live) return this._liveMatches(competitionCode, search, limite);

    // "Mes pronostics" → tous les matchs déjà pronostiqués, toutes dates et
    // tous statuts confondus (y compris terminés). Sans ça, un match qui se
    // termine sort de toutes les vues (l'API ne renvoie que les matchs à
    // venir) et devient introuvable sans deviner sa date exacte.
    if (mine) return this._myPronostics(competitionCode, search, limite);

    // Une date précise → on regarde ce qu'on a déjà en base (passé, en cours
    // ou à venir, terminé y compris) plutôt que d'interroger l'API, qui ne
    // renvoie que les matchs pas-encore-commencés des 7 prochains jours.
    // Couvre le besoin "revoir les pronostics déjà publiés avec leur résultat".
    if (date) return this._matchesForDate(date, competitionCode, search, limite);

    // Source unique : API-Football couvre à la fois les grandes ligues, les
    // amicaux et tout le reste — un seul fetch, filtré ensuite selon le mode
    // demandé (vue par défaut restreinte / une ligue précise / absolument tout).
    const fixtures = await apiFootballService.getAllUpcomingFixtures();

    interface NormalizedMatch {
      external_id:     number;
      source:          MatchSource;
      league:          string;
      league_code:     string;
      league_country:  string | null;
      league_logo:     string | null;
      home_team:       string;
      home_team_full:  string | null;
      home_team_logo:  string | null;
      away_team:       string;
      away_team_full:  string | null;
      away_team_logo:  string | null;
      match_date:      string;
      status:          string;
      home_score:      number | null;
      away_score:      number | null;
    }

    const garde = PronosticsService._gardeLigue(competitionCode);
    const normalized: NormalizedMatch[] = fixtures
      .map(f => ({ ...apiFootballService.formatFixtureForPronostic(f), source: MatchSource.API_FOOTBALL }))
      .filter(data => garde(data.league_code));

    const validMatches = normalized.filter(data => data.home_team && data.away_team);

    // Écriture groupée.
    //
    // Un `upsert` par match, c'était un aller-retour par ligne : acceptable
    // sur la cinquantaine de matchs de la vue restreinte, intenable dès qu'on
    // affiche tout (plusieurs milliers de rencontres à venir). On lit l'existant
    // en une requête, on insère les nouveaux en une seule, et on ne met à jour
    // que les lignes dont le score ou le statut a réellement changé — en
    // pratique une poignée.
    const idsExternes = validMatches.map(d => d.external_id);
    const dejaEnBase  = await prisma.match.findMany({
      where: { externalId: { in: idsExternes }, source: MatchSource.API_FOOTBALL },
    });
    const parId = new Map(dejaEnBase.map(m => [m.externalId, m]));

    const aCreer = validMatches
      .filter(d => !parId.has(d.external_id))
      .map(d => {
        const st = mapAFStatus(d.status);
        return {
          externalId:     d.external_id,
          source:         d.source,
          league:         d.league,
          leagueCode:     d.league_code,
          leagueCountry:  d.league_country ?? null,
          leagueLogo:     d.league_logo ?? null,
          homeTeam:       d.home_team,
          homeTeamFull:   d.home_team_full ?? d.home_team,
          homeTeamLogo:   d.home_team_logo ?? null,
          awayTeam:       d.away_team,
          awayTeamFull:   d.away_team_full ?? d.away_team,
          awayTeamLogo:   d.away_team_logo ?? null,
          matchDate:      new Date(d.match_date),
          status:         st,
          statusPriority: matchStatusPriority(st),
          homeScore:      d.home_score,
          awayScore:      d.away_score,
        };
      });

    if (aCreer.length) {
      // `skipDuplicates` : deux onglets ouverts simultanément insèrent le même
      // match sans que l'un fasse échouer l'autre.
      await prisma.match.createMany({ data: aCreer, skipDuplicates: true });
    }

    // Un match commencé appartient à la synchronisation des scores. Ce
    // relevé, vieux de 25 s au plus, réécrivait par-dessus le sien un score
    // plus ancien, ou « à venir » sur un match en cours : le coup d'envoi
    // était alors annoncé deux fois (18 octobre 2026).
    const commence = (statut: string) => statut === 'LIVE' || statut === 'FINISHED';
    const aMettreAJour = validMatches.filter(d => {
      const actuel = parId.get(d.external_id);
      if (!actuel) return false;
      const st = mapAFStatus(d.status);
      return (!commence(actuel.status) && (
                actuel.status    !== st
             || actuel.homeScore !== d.home_score
             || actuel.awayScore !== d.away_score))
          || (actuel.leagueCountry == null && d.league_country != null);
    });

    await Promise.all(aMettreAJour.map(d => {
      const st = mapAFStatus(d.status);
      return prisma.match.update({
        where: { externalId_source: { externalId: d.external_id, source: d.source } },
        data: {
          ...(commence(parId.get(d.external_id)!.status) ? {} : {
            status:         st,
            statusPriority: matchStatusPriority(st),
            homeScore:      d.home_score,
            awayScore:      d.away_score,
          }),
          ...(d.league_country ? { leagueCountry: d.league_country } : {}),
        },
      });
    }));

    // Relecture en une requête : les créations n'ont pas rendu leurs lignes.
    const saved = await prisma.match.findMany({
      where: { externalId: { in: idsExternes }, source: MatchSource.API_FOOTBALL },
    });

    // Inclure aussi les matchs LIVE déjà en DB (synchronisés par le cron) —
    // en respectant le même filtre de ligue que la liste principale, sinon
    // un match LIVE d'une ligue exotique fuiterait dans la vue par défaut.
    const savedIds = new Set(saved.map(m => m.id));
    const liveFromDb = await prisma.match.findMany({
      where: {
        status: 'LIVE',
        ...PronosticsService._clauseLigue(competitionCode),
      },
    });
    const liveOnly = liveFromDb.filter(m => !savedIds.has(m.id));

    const allMatches = [...saved, ...liveOnly];
    return this._attachPronosticsAndFilter(allMatches, search, 'asc', limite, true);
  }

  /** Matchs d'une date précise déjà en base (tous statuts confondus) — pour revoir les pronostics passés/terminés. */
  private async _matchesForDate(date: string, competitionCode?: string, search?: string, limite?: number) {
    const dayStart = new Date(`${date}T00:00:00.000Z`);
    const dayEnd   = new Date(`${date}T23:59:59.999Z`);

    const matches = await prisma.match.findMany({
      where: {
        matchDate: { gte: dayStart, lte: dayEnd },
        ...PronosticsService._clauseLigue(competitionCode),
      },
    });

    return this._attachPronosticsAndFilter(matches, search, 'asc', limite);
  }

  /**
   * Uniquement les matchs actuellement en cours — requête DB pure (le statut
   * LIVE est tenu à jour par le cron syncMatchScores, y compris via le filet
   * de sécurité anti-blocage). Même respect du filtre de ligue que les
   * autres vues admin.
   */
  private async _liveMatches(competitionCode?: string, search?: string, limite?: number) {
    const matches = await prisma.match.findMany({
      where: {
        status: 'LIVE',
        ...PronosticsService._clauseLigue(competitionCode),
      },
    });

    return this._attachPronosticsAndFilter(matches, search, 'asc', limite);
  }

  /**
   * Tous les matchs déjà pronostiqués (publiés ou brouillons), toutes dates et
   * tous statuts confondus — requête DB pure, aucun appel API. C'est ici qu'un
   * admin retrouve un match qu'il a pronostiqué même une fois celui-ci terminé
   * et sorti de la fenêtre "7 prochains jours" de l'API.
   */
  private async _myPronostics(competitionCode?: string, search?: string, limite?: number) {
    const matches = await prisma.match.findMany({
      where: {
        pronostic: { isNot: null },
        ...PronosticsService._clauseLigue(competitionCode),
      },
      orderBy: { matchDate: 'desc' },
      take: 200,
    });

    // desc : review des pronostics passés — le plus récent (souvent déjà
    // joué) en premier, plutôt que trié par ancienneté croissante.
    return this._attachPronosticsAndFilter(matches, search, 'desc', limite);
  }

  /** Attache à chaque match les infos du pronostic associé (résultat, cote, confiance...) + filtre texte. */
  private async _attachPronosticsAndFilter(
    matches: Match[], search?: string, sortOrder: 'asc' | 'desc' = 'asc',
    limite?: number, classerParLigue = false,
  ) {
    const matchIds = matches.map(m => m.id);
    const existing = await prisma.pronostic.findMany({
      where:  { matchId: { in: matchIds } },
      select: {
        id: true, matchId: true, isPublished: true, isPremium: true,
        predictionLabel: true, predictionLabelEn: true, confidenceScore: true, confidencePct: true, oddsRecommended: true,
        result: true, createdAt: true,
        // Le pronostic « gratuit du jour » : l'administrateur doit voir lequel
        // est en vitrine, sinon il ne peut pas le choisir en connaissance de
        // cause. La colonne existait, elle n'était exposée nulle part.
        isDailyFree: true,
        principalMatchId: true,
      },
    });
    // Plusieurs pronostics par match (23 novembre 2026) : la ligne montre le
    // principal, et combien le match en compte.
    const pronoMap = new Map(existing.filter(p => p.principalMatchId).map(p => [p.matchId, p]));
    const nbPronos = new Map<string, number>();
    for (const p of existing) nbPronos.set(p.matchId, (nbPronos.get(p.matchId) ?? 0) + 1);

    // Le classement par compétition doit précéder le plafond : trier après
    // aurait seulement réordonné les 400 premiers matchs par date, c'est-à-dire
    // exactement ceux qu'on cherche à ne plus voir en tête.
    const actives = classerParLigue ? await this._codesActives() : new Set<string>();

    const result = matches
      .sort((a, b) => {
        if (classerParLigue) {
          const ra = PronosticsService._rangLigue(a.leagueCode, actives);
          const rb = PronosticsService._rangLigue(b.leagueCode, actives);
          if (ra !== rb) return ra - rb;
        }
        return sortOrder === 'desc'
          ? b.matchDate.getTime() - a.matchDate.getTime()
          : a.matchDate.getTime() - b.matchDate.getTime();
      })
      .map(m => {
        const prono = pronoMap.get(m.id);
        return {
          ...m,
          has_pronostic: !!prono,
          is_published:  prono?.isPublished ?? false,
          nb_pronostics: nbPronos.get(m.id) ?? 0,
          pronostic: prono ? {
            id:                prono.id,
            tip:               prono.predictionLabel,
            prediction_label:  prono.predictionLabel,
            prediction_label_en: prono.predictionLabelEn,
            confidence_score:  prono.confidenceScore,
            confidence_pct:  pourcentageConfiance(prono),
            odds:              prono.oddsRecommended,
            is_premium:        prono.isPremium,
            published:         prono.isPublished,
            result:            prono.result,
            createdAt:         prono.createdAt,
            is_daily_free:     prono.isDailyFree,
          } : null,
        };
      });

    const filtres = !search?.trim() ? result : (() => {
      const q = search.trim().toLowerCase();
      return result.filter(m =>
        m.homeTeam.toLowerCase().includes(q) ||
        m.awayTeam.toLowerCase().includes(q) ||
        m.league.toLowerCase().includes(q)
      );
    })();

    // Plafond d'affichage, appliqué seulement si l'appelant en demande un.
    //
    // Avec « Tout » par défaut, la fenêtre de 7 jours dépasse le millier de
    // rencontres : la page de liste en demande 400. L'export CSV et la
    // recherche globale, eux, n'en passent aucun — les plafonner aurait
    // tronqué un export en silence, exactement ce qu'on veut éviter.
    //
    // Le total réel voyage à part : posé sur un tableau, il disparaîtrait à la
    // sérialisation JSON.
    return {
      items: limite && filtres.length > limite ? filtres.slice(0, limite) : filtres,
      total: filtres.length,
    };
  }

  // ─── SYNC AUTOMATIQUE DES SCORES ─────────────────────────────────────────────
  /**
   * Récupère les matchs live/terminés depuis football-data.org,
   * met à jour les scores en base et calcule le résultat (WIN/LOSS) des pronostics.
   * Appelé toutes les 5 minutes par le setInterval dans index.ts.
   */
  /**
   * Coup d'envoi, buts, mi-temps et cartons rouges, à ceux qui suivent le
   * match (`suiveursDuMatch`). Un coup d'envoi n'est annoncé qu'une fois,
   * quel que soit le chemin qui le détecte.
   */
  private async _alertesDuDirect(
    match: { id: string; homeTeam: string; awayTeam: string; homeTeamLogo?: string | null; awayTeamLogo?: string | null;
      league?: string | null },
    coupEnvoi: boolean,
    but: { avant: Score; fixture: AFFixture } | undefined,
    evenements?: EvenementsDirect,
  ): Promise<void> {
    const annoncerCoupEnvoi = coupEnvoi && !coupsEnvoiAnnonces.has(match.id);
    if (annoncerCoupEnvoi) coupsEnvoiAnnonces.set(match.id, Date.now());
    const equipes = { dom: match.homeTeam, ext: match.awayTeam };
    // Dans l'ordre où ils se sont produits au cours du relevé : un but, puis
    // la pause, ou l'inverse ne change rien à l'utilisateur.
    // Chaque message porte sa catégorie : ne le reçoivent que ceux qui l'ont
    // gardée pour ce match (alertes au choix, 27 octobre 2026).
    const messages: Array<{ categorie: CategorieAlerte; fr: { title: string; body: string }; en: { title: string; body: string };
      image?: string | null }> = [];
    // Le logo de l'équipe concernée, comme les alertes de Sofascore
    // (10 novembre 2026) : celle qui marque, qui prend le carton, qui tire.
    const logoDe = (domicile: boolean | null) =>
      domicile === null ? null : (domicile ? match.homeTeamLogo : match.awayTeamLogo) ?? null;
    const frBut = but ? messageDeBut(but.fixture, but.avant, equipes, 'fr') : null;
    const enBut = but ? messageDeBut(but.fixture, but.avant, equipes, 'en') : null;
    if (frBut && enBut && but) {
      const dDom = (but.fixture.goals.home ?? 0) - but.avant.dom;
      const dExt = (but.fixture.goals.away ?? 0) - but.avant.ext;
      // Un seul camp qui marque : son logo ; sinon (correction des deux
      // côtés, but annulé) aucun.
      const cote = dDom > 0 && dExt === 0 ? true : dExt > 0 && dDom === 0 ? false : null;
      messages.push({ categorie: 'buts', fr: frBut, en: enBut, image: logoDe(cote) });
    }
    const coteEvenement = (f: AFFixture, e: { team?: { id?: number } }) =>
      e.team?.id === undefined ? null : e.team.id === f.teams.home.id;
    // Penalties manqués et décisions de la VAR sur un penalty : rangés avec
    // les buts, ce qu'ils annoncent ou empêchent (8 novembre 2026).
    for (const e of evenements?.varPenalties ?? []) {
      messages.push({
        categorie: 'buts',
        fr: messageVarPenalty(evenements!.fixture, e, equipes, 'fr'),
        en: messageVarPenalty(evenements!.fixture, e, equipes, 'en'),
        image: logoDe(coteEvenement(evenements!.fixture, e)),
      });
    }
    for (const e of evenements?.penaltiesManques ?? []) {
      messages.push({
        categorie: 'buts',
        fr: messagePenaltyManque(evenements!.fixture, e, equipes, 'fr'),
        en: messagePenaltyManque(evenements!.fixture, e, equipes, 'en'),
        image: logoDe(coteEvenement(evenements!.fixture, e)),
      });
    }
    for (const e of evenements?.rouges ?? []) {
      messages.push({
        categorie: 'cartons',
        fr: messageCartonRouge(evenements!.fixture, e, equipes, 'fr'),
        en: messageCartonRouge(evenements!.fixture, e, equipes, 'en'),
        image: logoDe(coteEvenement(evenements!.fixture, e)),
      });
    }
    if (evenements?.miTemps) {
      messages.push({
        categorie: 'mi_temps',
        fr: messageMiTemps(evenements.fixture, equipes, 'fr'),
        en: messageMiTemps(evenements.fixture, equipes, 'en'),
      });
    }
    if (!annoncerCoupEnvoi && !messages.length) return;

    const prono = await prisma.pronostic.findUnique({ where: { principalMatchId: match.id }, select: { id: true } });
    const categories = [...new Set<CategorieAlerte>([
      ...(annoncerCoupEnvoi ? ['coup_envoi' as const] : []), ...messages.map(m => m.categorie)])];
    const parCategorie = new Map<CategorieAlerte, Set<string>>();
    // Avec ceux qui suivent l'une des équipes ou la ligue (15 novembre 2026).
    for (const c of categories) parCategorie.set(c, new Set(await suiveursDuMatch(match.id, prono?.id ?? null, c, match)));
    // Qui n'a que la ligue en commun avec ce match reçoit les coups d'envoi
    // d'une même heure en un seul message (annonces_groupees.ts).
    const parLigueSeule = new Set<string>();
    if (annoncerCoupEnvoi) {
      const { parLigue } = await suiveursParLien(match, 'coup_envoi');
      if (parLigue.length) {
        const dePlusPres = new Set(await suiveursDuMatch(match.id, prono?.id ?? null));
        for (const u of parLigue) if (!dePlusPres.has(u)) parLigueSeule.add(u);
      }
    }
    // Chacun reçoit ses alertes dans l'ordre où elles se sont produites.
    const destinataires = [...new Set([...parCategorie.values()].flatMap(s => [...s]))];
    const veut = (userId: string, c: CategorieAlerte) => parCategorie.get(c)?.has(userId) ?? false;
    // Un match sans pronostic s'ouvre aussi : l'écran accepte son id.
    const data = { deep_link: `/pronostics/${prono?.id ?? match.id}`, match_id: match.id };
    for (const userId of destinataires) {
      if (annoncerCoupEnvoi && veut(userId, 'coup_envoi')) {
        const debut = { matchId: match.id, homeTeam: match.homeTeam, awayTeam: match.awayTeam, lien: data.deep_link };
        if (parLigueSeule.has(userId)) annoncerDebutLigue(userId, debut);
        else notifSvc.sendToUser(userId, messageCoupEnvoi(debut), 'match')
          .catch((err: any) => journal.error('[PronoSvc]', err.message));
      }
      for (const { fr, en, categorie, image } of messages) {
        if (!veut(userId, categorie)) continue;
        notifSvc.sendToUser(userId, {
          title: fr.title, body: fr.body, titleEn: en.title, bodyEn: en.body,
          data:  { type: 'match', ...data },
          ...(image ? { imageUrl: image } : {}),
        }, 'match').catch((err: any) => journal.error('[PronoSvc]', err.message));
      }
    }
  }

  async syncMatchScores(): Promise<{ updated: number; resolved: number }> {
    let updated  = 0;
    let resolved = 0;

    // 1. Récupérer depuis l'API les matchs en cours / terminés (source unique).
    //
    // Le direct en un appel ; le relevé complet (hier + aujourd'hui) toutes
    // les 5 minutes, ou tout de suite quand un match qui était dans le direct
    // au cycle précédent n'y figure plus — il vient de finir, ou d'être
    // reporté.
    //
    // « Au cycle précédent », et non « en direct en base » : des matchs
    // restent « en direct » en base sans jamais paraître dans le direct du
    // fournisseur (vu le 18 octobre, sans minute de jeu). Ils déclenchaient
    // un relevé complet chaque minute ; le relevé de 5 minutes et le filet
    // de sécurité ci-dessous s'en chargent.
    const enDirect = await apiFootballService.getLiveFixtures();
    const vusEnDirect = new Set((enDirect ?? []).map(f => f.fixture.id));
    const quitteLeDirect = enDirect !== null &&
      [...directPrecedent].some(id => !vusEnDirect.has(id));
    // Coup d'envoi : un match qui entre dans le direct dans ses premières
    // minutes. La liste des matchs peut l'avoir déjà passé « en direct » en
    // base : le passage de statut, plus bas, ne le verrait alors pas. Pas au
    // premier relevé après un démarrage : tout le direct y « entrerait ».
    const entresDansLeDirect = new Set(directReleve && enDirect
      ? enDirect
          .filter(f => !directPrecedent.has(f.fixture.id) && (f.fixture.status.elapsed ?? 0) <= 10)
          .map(f => f.fixture.id)
      : []);
    // Buts : le score du direct comparé au relevé précédent (alertes_direct.ts).
    const butsDuDirect = enDirect ? releverScores(enDirect) : new Map<number, { avant: Score; fixture: AFFixture }>();
    // Mi-temps et cartons rouges, sur le même principe (alertes_direct.ts).
    const evenementsDuDirect = enDirect ? releverEvenements(enDirect) : new Map<number, EvenementsDirect>();
    if (enDirect !== null) { directPrecedent = vusEnDirect; directReleve = true; }
    for (const [id, ts] of coupsEnvoiAnnonces) {
      if (Date.now() - ts > 24 * 3600_000) coupsEnvoiAnnonces.delete(id);
    }
    const afAll = await apiFootballService.getAllLiveAndRecentFixtures({ anticiper: quitteLeDirect });

    const unified = afAll.map(f => ({
      externalId:  f.fixture.id,
      source:      MatchSource.API_FOOTBALL,
      status:      mapAFStatus(f.fixture.status.short),
      matchDate:   new Date(f.fixture.date),
      homeScore:   f.goals.home ?? null,
      awayScore:   f.goals.away ?? null,
      homeScoreHT: f.score?.halftime.home ?? null,
      awayScoreHT: f.score?.halftime.away ?? null,
      elapsed:     f.fixture.status.elapsed ?? null,
      phase:       f.fixture.status.short ?? null,
    }));

    // 1bis. Filet de sécurité : tout match encore LIVE (ou SCHEDULED depuis
    // trop longtemps) en base, mais absent du scan ci-dessus (hors de la
    // fenêtre des 2 derniers jours — décalage de fuseau horaire, panne
    // ponctuelle...), est revérifié individuellement pour ne jamais rester
    // bloqué "EN DIRECT" indéfiniment.
    // Plafonné et priorisé sur les plus récemment en retard — évite qu'un
    // grand nombre d'amicaux jamais résolus (report indéfini, mauvaise
    // donnée source...) ne consomme le quota API à chaque cycle de sync.
    const staleThreshold = new Date(Date.now() - 3 * 60 * 60 * 1000); // 3h après le coup d'envoi théorique
    const coveredIds = new Set(unified.map(u => u.externalId));
    const stuckMatches = await prisma.match.findMany({
      where: {
        source:    MatchSource.API_FOOTBALL,
        status:    { in: ['LIVE', 'SCHEDULED'] },
        matchDate: { lt: staleThreshold },
      },
      // Les plus anciens en retard d'abord : un tri décroissant laissait le flux
      // continu de matchs tout juste en retard (petites ligues) remplir le
      // plafond à chaque cycle, ce qui empêchait à vie certains matchs bloqués
      // depuis longtemps (ex. un match CL replanifié) d'être jamais retentés.
      orderBy: { matchDate: 'asc' },
      // Un match en attente de son prochain essai ne coûte rien : la limite
      // peut couvrir toute la file sans dépenser d'appel.
      take: 120,
    });
    // Purge les entrées plus vieilles que le plus long intervalle d'essai.
    for (const [extId, ts] of staleRetryBackoff) {
      if (Date.now() - ts > 25 * 60 * 60 * 1000) staleRetryBackoff.delete(extId);
    }
    // Hier et aujourd'hui (UTC) : déjà dans le relevé par date, toutes les
    // 5 minutes. Les relire un par un doublait l'appel pour rien — 110 des
    // 156 matchs « bloqués » du 18 octobre, relus toutes les 45 minutes.
    const debutReleveParDate = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z');
    debutReleveParDate.setUTCDate(debutReleveParDate.getUTCDate() - 1);

    for (const m of stuckMatches) {
      if (coveredIds.has(m.externalId)) continue;
      if (m.matchDate >= debutReleveParDate) continue;
      const lastAttempt = staleRetryBackoff.get(m.externalId);
      if (lastAttempt && Date.now() - lastAttempt < intervalleNouvelEssai(m.matchDate)) continue;
      staleRetryBackoff.set(m.externalId, Date.now());

      const fixture = await apiFootballService.getFixtureById(m.externalId);
      if (!fixture) continue;
      unified.push({
        externalId:  fixture.fixture.id,
        source:      MatchSource.API_FOOTBALL,
        status:      mapAFStatus(fixture.fixture.status.short),
        matchDate:   new Date(fixture.fixture.date),
        homeScore:   fixture.goals.home ?? null,
        awayScore:   fixture.goals.away ?? null,
        homeScoreHT: fixture.score?.halftime.home ?? null,
        awayScoreHT: fixture.score?.halftime.away ?? null,
        elapsed:     fixture.fixture.status.elapsed ?? null,
        phase:       fixture.fixture.status.short ?? null,
      });
      coveredIds.add(m.externalId);
    }

    if (unified.length === 0) return { updated, resolved };

    // 2. Mettre à jour chaque match en base
    for (const m of unified) {
      const mappedStatus = m.status;
      const homeScore    = m.homeScore;
      const awayScore    = m.awayScore;
      // Ne jamais écraser un score mi-temps déjà connu par un null (l'API ne
      // renvoie plus la mi-temps une fois le match terminé sur certains scans).
      const homeScoreHT  = m.homeScoreHT;
      const awayScoreHT  = m.awayScoreHT;
      // La minute n'a de sens que pendant le match : on la remet à null dès
      // qu'il est terminé, sinon un match fini resterait figé « 90' ».
      const elapsed      = mappedStatus === 'LIVE' ? m.elapsed : null;
      // La phase aussi (28 novembre 2026) : « MT » à la mi-temps, au lieu
      // d'un « 45' » figé sur les cartes.
      const phase        = mappedStatus === 'LIVE' ? (m.phase ?? null) : null;
      const externalKey  = { externalId: m.externalId, source: m.source };

      const match = await prisma.match.findUnique({ where: { externalId_source: externalKey } });
      if (!match) continue;

      const nextHomeScoreHT = homeScoreHT ?? match.homeScoreHT;
      const nextAwayScoreHT = awayScoreHT ?? match.awayScoreHT;
      // La source peut replanifier un match après notre dernier scan (report,
      // correction d'horaire) — on aligne notre date sur la sienne pour ne pas
      // rester bloqué sur une date périmée (ex. recherche de cotes par date).
      const dateChanged = m.matchDate.getTime() !== match.matchDate.getTime();

      const unchanged =
        match.status === mappedStatus &&
        match.homeScore === homeScore &&
        match.awayScore === awayScore &&
        match.homeScoreHT === nextHomeScoreHT &&
        match.awayScoreHT === nextAwayScoreHT &&
        // La minute change à chaque cycle sur un direct : sans elle dans la
        // comparaison, le raccourci « rien n'a changé » aurait gelé le
        // chronomètre tant que le score restait identique.
        match.elapsedMinutes === elapsed &&
        (match.phase ?? null) === phase &&
        !dateChanged;

      const previousStatus = match.status;
      // Avant le raccourci « rien n'a changé » : la liste des matchs a pu
      // écrire en base le statut ou le score que le direct annonce.
      const coupEnvoi = mappedStatus === 'LIVE' &&
        (previousStatus !== 'LIVE' || entresDansLeDirect.has(m.externalId));
      const but = butsDuDirect.get(m.externalId);
      const evenements = evenementsDuDirect.get(m.externalId);
      if (coupEnvoi || but || evenements) {
        await this._alertesDuDirect(match, coupEnvoi, but, evenements)
          .catch((err: any) => journal.error('[PronoSvc]', err.message));
      }

      if (unchanged) continue;

      await prisma.match.update({
        where: { externalId_source: externalKey },
        data:  {
          status:         mappedStatus,
          statusPriority: matchStatusPriority(mappedStatus),
          homeScore, awayScore,
          homeScoreHT: nextHomeScoreHT, awayScoreHT: nextAwayScoreHT,
          elapsedMinutes: elapsed,
          phase,
          matchDate:   m.matchDate,
        },
      });
      updated++;

      // Ceux qui suivent ce match et ont gardé l'alerte de fin de match
      // (score final, résultat du pronostic).
      const favorites = await prisma.userFavoriteMatch.findMany({
        where:  { matchId: match.id, alertes: { has: 'fin_de_match' } },
        select: { userId: true },
      });
      // Et ceux qui suivent l'une des équipes ou la ligue (15 novembre 2026) :
      // le score final seulement, sans le détail du pronostic — sauf s'ils
      // suivent aussi le match, dont le choix d'alertes prime.
      const suivisDuMatch = mappedStatus === 'FINISHED'
        ? new Set((await prisma.userFavoriteMatch.findMany({ where: { matchId: match.id }, select: { userId: true } }))
            .map(f => f.userId))
        : new Set<string>();
      const lies = mappedStatus === 'FINISHED'
        ? await suiveursParLien(match, 'fin_de_match') : { parEquipe: [], parLigue: [] };
      const parSuivi = lies.parEquipe.filter(u => !suivisDuMatch.has(u));
      const parLigueSeule = lies.parLigue.filter(u => !suivisDuMatch.has(u));

      // 3. Si le match est TERMINÉ → calculer le résultat du pronostic
      if (mappedStatus === 'FINISHED' && homeScore !== null && awayScore !== null) {
        // Tous les pronostics du match (plusieurs par match, 23 novembre
        // 2026) ; le principal porte les liens des notifications.
        const pronos = await prisma.pronostic.findMany({
          where: { matchId: match.id }, orderBy: { createdAt: 'asc' },
        });
        const prono = pronos.find(p => p.principalMatchId === match.id) ?? pronos[0] ?? null;

        // Tous les pronostics réglables du match d'abord ; les messages ensuite,
        // un par personne (fin_de_match.ts, 28 novembre 2026).
        const regles: { prono: (typeof pronos)[number]; result: Issue }[] = [];
        for (const p of pronos) {
          if (!p.publicationRecordedAt || p.result) continue;
          const result = _resolvePronosticResult(
            p,
            { home: homeScore, away: awayScore },
            nextHomeScoreHT !== null && nextAwayScoreHT !== null
              ? { home: nextHomeScoreHT, away: nextAwayScoreHT } : null,
          );
          if (result) {
            await prisma.pronostic.update({
              where: { id: p.id },
              data:  { result },
            });
            resolved++;
            settleBets(p.id, result).catch((err: any) => journal.error("[PronoSvc]", err.message));
            journal.info(`[ScoreSync] Pronostic ${p.id} → ${result} (${homeScore}-${awayScore})`);
            regles.push({ prono: p, result });
          }
        }

        // Le pronostic principal, réglé maintenant ou déjà.
        const reglePrincipal = regles.find(r => r.prono.id === prono?.id) ?? null;
        const issuePrincipal: Issue | null = reglePrincipal?.result
          ?? (prono?.publicationRecordedAt && prono.result ? prono.result as Issue : null);

        // L'annonce à tous : une par match, celle du pronostic principal.
        if (reglePrincipal) {
          annoncerResultat({
            homeTeam:    match.homeTeam,
            awayTeam:    match.awayTeam,
            homeScore,
            awayScore,
            result:      reglePrincipal.result,
            pronosticId: reglePrincipal.prono.id,
            matchId:     match.id,
          });
        }

        // Puis un message par personne : qui suit le match lit le pronostic et
        // les autres pronostics ; qui suit l'une des équipes, le résultat et le
        // score ; qui ne suit que la ligue, les scores de la même heure ensemble.
        if (favorites.length > 0 || parSuivi.length > 0 || parLigueSeule.length > 0) {
          const base = {
            matchId: match.id, homeTeam: match.homeTeam, awayTeam: match.awayTeam, homeScore, awayScore,
            principal: prono && issuePrincipal ? {
              id: prono.id, predictionLabel: prono.predictionLabel, predictionLabelEn: prono.predictionLabelEn,
              result: issuePrincipal,
            } : null,
            autres: regles.filter(r => r !== reglePrincipal).map(r => r.result),
          };
          const envoyer = (userId: string, avecPronostic: boolean) => notifSvc.sendToUser(userId, {
            ...messageFinDeMatch({ ...base, avecPronostic }),
            regroupement: regroupementFinDeMatch(match.id),
          }, 'match').catch((err: any) => journal.error("[PronoSvc]", err.message));
          for (const fav of favorites) envoyer(fav.userId, true);
          for (const userId of parSuivi) envoyer(userId, false);
          for (const userId of parLigueSeule) annoncerFinLigue(userId, { ...base, avecPronostic: false });
        }
      }
    }

    // 3bis. Les pronostics déjà gagnés pendant le match : le 2Up, dès deux
    //      buts d'avance (reglement_direct.ts, 8 décembre 2026).
    if (enDirect?.length) {
      resolved += await reglerPendantLeDirect(enDirect)
        .catch((err: any) => { journal.error('[PronoSvc]', err.message); return 0; });
    }

    // 4. Résoudre les pronostics publiés dont le match est déjà FINISHED en base
    //    (cas : pronostic publié après la fin du match, ou serveur redémarré après la fin)
    const unresolvedPronos = await prisma.pronostic.findMany({
      where: {
        publicationRecordedAt: { not: null },
        result:      null,
        match:       { status: 'FINISHED', homeScore: { not: null }, awayScore: { not: null } },
      },
      include: { match: { select: {
        id: true, homeTeam: true, awayTeam: true, homeScore: true, awayScore: true,
        homeScoreHT: true, awayScoreHT: true,
        // Pour trouver qui suit ses équipes ou sa ligue (fin_de_match.ts).
        homeTeamLogo: true, awayTeamLogo: true, league: true,
        // Les marchés 1xBet de la phase 2 relisent les événements et les
        // statistiques du match auprès du fournisseur (donnees_reglement.ts).
        source: true, externalId: true, matchDate: true,
      } } },
    });
    for (const prono of unresolvedPronos) {
      const { homeScore, awayScore, homeScoreHT, awayScoreHT } = prono.match;
      const result = await resoudrePronostic(
        prono,
        prono.match,
        { home: homeScore!, away: awayScore! },
        homeScoreHT !== null && awayScoreHT !== null ? { home: homeScoreHT, away: awayScoreHT } : null,
      ).catch((err: any) => { journal.error('[PronoSvc]', err.message); return null; });
      if (result) {
        await prisma.pronostic.update({ where: { id: prono.id }, data: { result } });
        resolved++;
        settleBets(prono.id, result).catch((err: any) => journal.error("[PronoSvc]", err.message));
        journal.info(`[ScoreSync] Pronostic ${prono.id} → ${result} (backfill ${homeScore}-${awayScore})`);
        // L'annonce partait pour chaque pronostic réglé ici : un match à trois
        // pronostics l'envoyait trois fois. Seul le principal l'envoie, avec
        // le message personnel de ceux qui suivent le match, ses équipes ou
        // sa ligue — même regroupement : il remplace leur « Fin de match ».
        if (prono.principalMatchId === prono.match.id) {
          annoncerResultat({
            homeTeam:    prono.match.homeTeam,
            awayTeam:    prono.match.awayTeam,
            homeScore:   homeScore!,
            awayScore:   awayScore!,
            result,
            pronosticId: prono.id,
            matchId:     prono.match.id,
          });
          const [suiveurs, fans] = await Promise.all([
            prisma.userFavoriteMatch.findMany({
              where: { matchId: prono.match.id, alertes: { has: 'fin_de_match' } }, select: { userId: true } }),
            prisma.userFavoriteMatch.findMany({ where: { matchId: prono.match.id }, select: { userId: true } })
              .then(async (tous) => {
                const suivent = new Set(tous.map(f => f.userId));
                const { parEquipe, parLigue } = await suiveursParLien(prono.match, 'fin_de_match');
                return { equipe: parEquipe.filter(u => !suivent.has(u)), ligue: parLigue.filter(u => !suivent.has(u)) };
              }),
          ]);
          const base = {
            matchId: prono.match.id, homeTeam: prono.match.homeTeam, awayTeam: prono.match.awayTeam,
            homeScore: homeScore!, awayScore: awayScore!,
            principal: { id: prono.id, predictionLabel: prono.predictionLabel, predictionLabelEn: prono.predictionLabelEn, result },
          };
          const envoyer = (userId: string, avecPronostic: boolean) => notifSvc.sendToUser(userId, {
            ...messageFinDeMatch({ ...base, avecPronostic }),
            regroupement: regroupementFinDeMatch(prono.match.id),
          }, 'match').catch((err: any) => journal.error("[PronoSvc]", err.message));
          for (const f of suiveurs) envoyer(f.userId, true);
          for (const u of fans.equipe) envoyer(u, false);
          for (const u of fans.ligue) annoncerFinLigue(u, { ...base, avecPronostic: false });
        }
      }
    }

    journal.info(`[ScoreSync] ✅ ${updated} matchs mis à jour, ${resolved} résultats calculés`);
    return { updated, resolved };
  }

  // ─── ADMIN — Créer / Mettre à jour un pronostic ─────────────────────────────
  async upsertPronostic(params: {
    /** Le pronostic à modifier (plusieurs par match, 23 novembre 2026). */
    pronosticId?:    string;
    /** Un pronostic de plus pour ce match. */
    nouveau?:        boolean;
    matchId:         string;
    analystId:       string;
    predictionType:  string;
    predictionLabel: string;
    predictionLabelEn?: string; analystNoteEn?: string;
    marketName?:     string;
    marketValue?:    string;
    oddsHome:        number;
    oddsDraw:        number;
    oddsAway:        number;
    oddsRecommended: number;
    confidenceScore: number;
    /** Absent : le milieu du palier du niveau (appels antérieurs). */
    confidencePct?:  number;
    analystNote?:    string;
    isPremium:       boolean;
    publish:         boolean;
  }) {
    // Avant toute lecture : une demande qui ne peut pas aboutir n'a pas à
    // toucher la base.
    if (params.publish) verifierCotePublication(params.oddsRecommended);

    const match = await prisma.match.findUnique({ where: { id: params.matchId } });
    if (!match) throw new Error('Match introuvable.');
    if (match.status === 'FINISHED') throw new Error('Impossible de créer un pronostic pour un match terminé.');

    const data: Prisma.PronosticUncheckedCreateInput = {
      matchId:         params.matchId,
      analystId:       params.analystId,
      predictionType:  params.predictionType as any,
      predictionLabel: params.predictionLabel,
      predictionLabelEn: optionalText(params.predictionLabelEn, 500), analystNoteEn: optionalText(params.analystNoteEn),
      // Uniquement renseigné quand predictionType === 'other' (marché hors des 8 connus)
      marketName:      params.predictionType === 'other' ? (params.marketName  ?? null) : null,
      marketValue:     params.predictionType === 'other' ? (params.marketValue ?? null) : null,
      oddsHome:        params.oddsHome,
      oddsDraw:        params.oddsDraw,
      oddsAway:        params.oddsAway,
      oddsRecommended: params.oddsRecommended,
      confidenceScore: params.confidenceScore,
      confidencePct:   params.confidencePct ?? pourcentageDepuisNiveau(params.confidenceScore),
      analystNote:     params.analystNote ?? null,
      isPremium:       params.isPremium,
      isPublished:     params.publish,
      publishedAt:     params.publish ? new Date() : null,
    };

    const { pronostic, annules } = await prisma.$transaction(async (tx) => {
      // Même verrou pour les deux chemins de première publication.
      await tx.$queryRaw`SELECT id FROM matches WHERE id = ${params.matchId} FOR UPDATE`;
      await tx.$queryRaw`SELECT set_config('pronowin.actor', ${params.analystId}, true)`;
      // Le pronostic visé, aucun pour un nouveau, sinon le principal.
      const existant = params.pronosticId
        ? await tx.pronostic.findUnique({ where: { id: params.pronosticId } })
        : params.nouveau ? null
        : await tx.pronostic.findUnique({ where: { principalMatchId: params.matchId } });
      if (params.pronosticId && !existant) throw new ErreurMetier('Pronostic introuvable.', 404);
      if (existant && existant.matchId !== params.matchId) {
        throw new ErreurMetier('Ce pronostic appartient à un autre match.', 409);
      }
      const inclure = { match: true, analyst: { select: { name: true } } } as const;
      let annules: PariAnnule[] = [];
      let pronostic;
      if (existant?.publicationRecordedAt) {
        // Publié : modifiable jusqu'au coup d'envoi (12 octobre 2026), puis
        // figé. Même règle que les mises de bankroll ; la base la vérifie
        // aussi (match_pas_commence) et journalise chaque modification.
        const m = await tx.match.findUniqueOrThrow({ where: { id: params.matchId } });
        if (refusDePari({ resultat: existant.result, statutMatch: m.status, dateMatch: m.matchDate })) {
          throw new ErreurMetier('Le match a commencé : ce pronostic publié est figé. Vous pouvez encore le retirer de la liste, son résultat reste dans le bilan.', 409);
        }
        const selectionChangee = existant.predictionType !== data.predictionType
          || (existant.marketName ?? null) !== (data.marketName ?? null)
          || (existant.marketValue ?? null) !== (data.marketValue ?? null);
        if (selectionChangee) annules = await annulerParisSelectionModifiee(tx, existant.id);
        // Le match, l'analyste d'origine et la date de première publication
        // restent ceux de la publication.
        const { matchId: _m, analystId: _a, publishedAt: _p, ...modifiable } = data;
        pronostic = await tx.pronostic.update({
          where: { id: existant.id }, data: { ...modifiable, updatedAt: new Date() }, include: inclure,
        });
      } else if (existant) {
        pronostic = await tx.pronostic.update({
          where: { id: existant.id }, data: { ...data, updatedAt: new Date() }, include: inclure,
        });
      } else {
        // Le premier pronostic d'un match en devient le principal ; les
        // suivants s'y ajoutent.
        const principal = await tx.pronostic.findUnique({
          where: { principalMatchId: params.matchId }, select: { id: true } });
        pronostic = await tx.pronostic.create({
          data: { ...data, principalMatchId: principal ? null : params.matchId }, include: inclure,
        });
      }
      // Garder la colonne dénormalisée du match synchronisée (utilisée pour
      // trier "prono d'abord" dans getAllMatches) : vraie dès qu'un de ses
      // pronostics est publié.
      await majPronosticPublie(tx, params.matchId);
      return { pronostic, annules };
    });
    if (annules.length > 0) notifierSelectionModifiee(annules, pronostic.id, pronostic.match);
    return pronostic;
  }

  // ─── ADMIN — Publier / Dépublier ─────────────────────────────────────────────
  async togglePublish(pronosticId: string, publish: boolean, actor?: string) {
    return prisma.$transaction(async (tx) => {
      const premiereLecture = await tx.pronostic.findUnique({ where: { id: pronosticId } });
      if (!premiereLecture) throw new ErreurMetier('Pronostic introuvable.', 404);
      await tx.$queryRaw`SELECT id FROM matches WHERE id = ${premiereLecture.matchId} FOR UPDATE`;
      if (actor) await tx.$queryRaw`SELECT set_config('pronowin.actor', ${actor}, true)`;
      const existant = await tx.pronostic.findUniqueOrThrow({ where: { id: pronosticId } });
      if (publish && !existant.publicationRecordedAt) {
        verifierCotePublication(existant.oddsRecommended);
        const match = await tx.match.findUniqueOrThrow({ where: { id: existant.matchId } });
        if (['FINISHED', 'CANCELLED'].includes(match.status)) {
          throw new ErreurMetier('Impossible de publier après la fin ou l’annulation du match.', 409);
        }
      }
      const pronostic = await tx.pronostic.update({
        where: { id: pronosticId },
        // La date de première publication est conservée, même après un retrait.
        data: { isPublished: publish },
      });
      await majPronosticPublie(tx, pronostic.matchId);
      return pronostic;
    });
  }

  // ─── ADMIN — Retirer un pronostic avant le coup d'envoi ──────────────────────
  /**
   * Retirer un pronostic (23 novembre 2026), réservé à l'administrateur
   * principal : publié par erreur, sur le mauvais match. Seulement **avant le
   * coup d'envoi** : personne ne l'a vu se jouer. Les mises de bankroll sont
   * rendues, la suppression est journalisée par la base (« suppression »).
   *
   * Après le coup d'envoi, non — et la base le refuse aussi : un pronostic
   * joué reste dans l'historique, et son résultat dans le bilan. Un brouillon
   * jamais publié, lui, se retire quand on veut.
   */
  async supprimerPronostic(pronosticId: string, actor: string) {
    const { annules, match } = await prisma.$transaction(async (tx) => {
      const p = await tx.pronostic.findUnique({ where: { id: pronosticId }, include: { match: true } });
      if (!p) throw new ErreurMetier('Pronostic introuvable.', 404);
      await tx.$queryRaw`SELECT id FROM matches WHERE id = ${p.matchId} FOR UPDATE`;
      await tx.$queryRaw`SELECT set_config('pronowin.actor', ${actor}, true)`;
      if (p.publicationRecordedAt
          && refusDePari({ resultat: p.result, statutMatch: p.match.status, dateMatch: p.match.matchDate })) {
        throw new ErreurMetier('Le match a commencé : ce pronostic reste dans l’historique, et son résultat dans le bilan. Vous pouvez le retirer de la liste (Dépublier).', 409);
      }
      const annules = await annulerParisSelectionModifiee(tx, p.id);
      await tx.pronostic.delete({ where: { id: p.id } });
      // Le principal parti, le plus ancien des autres prend sa place.
      if (p.principalMatchId) {
        const suivant = await tx.pronostic.findFirst({
          where: { matchId: p.matchId }, orderBy: { createdAt: 'asc' }, select: { id: true } });
        if (suivant) {
          await tx.pronostic.update({ where: { id: suivant.id }, data: { principalMatchId: p.matchId } });
        }
      }
      await majPronosticPublie(tx, p.matchId);
      return { annules, match: p.match };
    });
    if (annules.length > 0) notifierPronosticRetire(annules, match);
    return { supprime: pronosticId, mises_rendues: annules.length };
  }

  /** Les pronostics d'un match, le principal d'abord (panneau). */
  async pronosticsDuMatch(matchId: string) {
    const pronos = await prisma.pronostic.findMany({
      where: { matchId }, orderBy: { createdAt: 'asc' },
      include: { analyst: { select: { name: true } } },
    });
    return pronos.sort((a, b) => Number(!!b.principalMatchId) - Number(!!a.principalMatchId));
  }

  // ─── Helper : filtre de date ──────────────────────────────────────────────────
  /**
   * Fenêtre de dates d'une requête.
   *
   * `tzOffsetMin` est le décalage du **client**, tel que le renvoie
   * `DateTime.now().timeZoneOffset.inMinutes` côté Flutter (60 pour UTC+1).
   * Sans lui, le serveur découpait les journées dans *son* fuseau et le mobile
   * dans celui de l'appareil : un match à 00h30 heure locale se retrouvait
   * compté la veille par le serveur et le jour même par l'application. C'est
   * ce qui faisait diverger le compteur du bandeau et le nombre de cartes
   * réellement affichées dans la section « En direct ».
   *
   * Absent, on retombe sur l'ancien comportement — le fuseau du serveur — pour
   * ne pas casser les appels qui ne le transmettent pas encore.
   */
  private buildDateWhere(dateFilter?: string, tzOffsetMin?: number): Prisma.MatchWhereInput {
    const decalage = Number.isFinite(tzOffsetMin as number)
      ? (tzOffsetMin as number) * 60000
      : null;

    /** Minuit du jour de l'utilisateur contenant `instant`, exprimé en UTC. */
    const minuitLocal = (instant: Date): Date => {
      if (decalage === null) {
        return new Date(instant.getFullYear(), instant.getMonth(), instant.getDate());
      }
      const local = new Date(instant.getTime() + decalage);
      const jour  = Date.UTC(
        local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
      return new Date(jour - decalage);
    };

    const now      = new Date();
    const today    = minuitLocal(now);
    const tomorrow = new Date(today.getTime() + 86400000);
    const week     = new Date(today.getTime() + 7 * 86400000);
    const past30   = new Date(today.getTime() - 30 * 86400000);

    const yesterday = new Date(today.getTime() - 86400000);

    if (dateFilter === 'yesterday') return { matchDate: { gte: yesterday, lt: today } };
    if (dateFilter === 'today')    return { matchDate: { gte: today,    lt: tomorrow } };
    if (dateFilter === 'tomorrow') return { matchDate: { gte: tomorrow, lt: new Date(tomorrow.getTime() + 86400000) } };
    if (dateFilter === 'past30')   return { matchDate: { gte: past30,   lt: tomorrow } };
    if (dateFilter === 'week')     return { matchDate: { gte: today,    lt: week } };

    // Format YYYY-MM-DD — jour spécifique, lui aussi dans le fuseau du client.
    if (dateFilter && /^\d{4}-\d{2}-\d{2}$/.test(dateFilter)) {
      const d = decalage === null
        ? new Date(dateFilter + 'T00:00:00')
        : new Date(new Date(dateFilter + 'T00:00:00.000Z').getTime() - decalage);
      const end = new Date(d.getTime() + 86400000);
      return { matchDate: { gte: d, lt: end } };
    }

    // Par défaut : semaine à venir + 30 jours passés
    return { matchDate: { gte: past30, lt: week } };
  }

  // ─── PUBLIC — Liste pronostics publiés ────────────────────────────────────────
  async getPublishedPronostics(params: {
    userId?:     string;
    dateFilter?: string;
    /** Décalage UTC du client en minutes — voir buildDateWhere(). */
    tzOffsetMin?: number;
    sport?:      string;
    leagueCode?: string;
    /**
     * Terme de recherche, appliqué par la base.
     *
     * La recherche filtrait la liste **déjà chargée** dans le provider mobile
     * — vingt matchs, ceux de la page courante et des filtres courants. Une
     * équipe qui existe mais dont la page n'avait pas été téléchargée était
     * annoncée absente. Chercher revient à interroger l'ensemble, pas ce
     * qu'on a sous la main.
     */
    recherche?:  string;
    cursor?:     string;
    limit:       number;
  }) {
    const user = params.userId
      ? await prisma.user.findUnique({ where: { id: params.userId } })
      : null;
    const isPremium = user?.subscriptionPlan === 'premium' &&
      (user.subscriptionExpiresAt ? user.subscriptionExpiresAt > new Date() : false);

    const dateWhere = this.buildDateWhere(params.dateFilter, params.tzOffsetMin);

    const pronostics = await prisma.pronostic.findMany({
      where: {
        isPublished: true,
        // Une carte par match (plusieurs pronostics par match, 23 novembre
        // 2026) : le principal, qui est publié dès qu'un pronostic du match
        // l'est (`majPronosticPublie`) ; les autres sont annoncés par
        // `autres_pronostics` et montrés dans la fiche.
        principalMatchId: { not: null },
        match: {
          ...dateWhere,
          ...(params.leagueCode ? { leagueCode: params.leagueCode } : {}),
          ...construireRecherche(params.recherche),
        },
      },
      include: {
        match:   { include: { _count: { select: { pronostics: { where: { isPublished: true } } } } } },
        analyst: { select: { name: true } },
      },
      // LIVE d'abord — Pronostic→ Match est une relation obligatoire (pas de
      // NULL possible ici, contrairement à Match→ Pronostic ailleurs dans ce
      // fichier), donc un orderBy relationnel classique suffit.
      orderBy: [
        { match: { statusPriority: 'asc' } },
        { match: { matchDate: 'asc' } },
      ],
      take:    params.limit,
      ...(params.cursor ? { cursor: { id: params.cursor }, skip: 1 } : {}),
    });

    const nextCursor = pronostics.length === params.limit
      ? pronostics[pronostics.length - 1].id
      : null;
    const data = pronostics.map(p => {
      // Règle unique, partagée avec le détail d'un match : un pronostic
      // premium se masque aux non-abonnés, avant comme après le match.
      const locked = estVerrouille(p.isPremium, isPremium);
      return {
      id:               p.id,
      // Le mobile (Accueil) s'appuie sur match_id pour le bouton favori —
      // sans ce champ, le bouton ne s'affichait jamais sur les cartes de
      // "Pronostics du jour" (matchId.isNotEmpty toujours faux côté client).
      match_id:         p.matchId,
      league:           p.match.league,
      league_country:   p.match.leagueCode,
      home_team:        p.match.homeTeam,
      away_team:        p.match.awayTeam,
      home_team_logo:   p.match.homeTeamLogo,
      away_team_logo:   p.match.awayTeamLogo,
      match_date:       p.match.matchDate,
      locked,
      status:           p.match.status.toLowerCase() === 'live'     ? 'live'
                      : p.match.status.toLowerCase() === 'finished' ? 'finished'
                      : 'upcoming',
      home_score:       p.match.homeScore,
      away_score:       p.match.awayScore,
      // Minute de jeu, null hors direct.
      elapsed:          p.match.elapsedMinutes,
      phase:            p.match.status === 'LIVE' ? p.match.phase ?? null : null,
      // Le pronostic premium était servi en clair à tout le monde : seule
      // `analyst_note` était masquée. Le mobile floutait la carte côté client,
      // mais un simple appel à /pronostics sans jeton rendait tous les picks
      // payants lisibles. Le masquage doit être fait par le serveur.
      prediction_type:  locked ? null : p.predictionType,
      prediction_label: locked ? null : p.predictionLabel,
      prediction_label_en: locked ? null : p.predictionLabelEn ?? null,
      odds_home:        p.oddsHome,
      odds_draw:        p.oddsDraw,
      odds_away:        p.oddsAway,
      odds_recommended: locked ? null : p.oddsRecommended,
      confidence_score: locked ? null : p.confidenceScore,
      confidence_pct: locked ? null : pourcentageConfiance(p),
      is_premium:       p.isPremium,
      analyst_note:     locked ? null : p.analystNote,
      analyst_note_en:     locked ? null : p.analystNoteEn ?? null,
      analyst_name:     p.analyst.name,
      result:           p.result,
      home_form_points: p.match.homeFormPoints,
      away_form_points: p.match.awayFormPoints,
      // Les autres pronostics publiés du match, en plus de celui-ci.
      autres_pronostics: Math.max(0, (p.match._count?.pronostics ?? 1) - 1),
      };
    });
    return { data, nextCursor, hasMore: nextCursor !== null };
  }

  // ─── Prono gratuit du jour ────────────────────────────────────────────────────
  async getDailyFreePronostic() {
    const today = new Date();
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0);
    const end   = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 23, 59, 59);

    const prono = await prisma.pronostic.findFirst({
      where: {
        isPublished:  true,
        isDailyFree:  true,
        match: { matchDate: { gte: start, lte: end } },
      },
      include: { match: true, analyst: { select: { name: true } } },
    });

    if (!prono) {
      const fallback = await prisma.pronostic.findFirst({
        where: {
          isPublished: true,
          isPremium:   false,
          match: { matchDate: { gte: start, lte: end } },
        },
        orderBy: { match: { matchDate: 'asc' } },
        include: { match: true, analyst: { select: { name: true } } },
      });
      if (!fallback) return null;
      return this._formatDailyProno(fallback);
    }

    return this._formatDailyProno(prono);
  }

  async setDailyFreePronostic(pronosticId: string) {
    await prisma.pronostic.updateMany({
      where: { isDailyFree: true },
      data:  { isDailyFree: false },
    });
    return prisma.pronostic.update({
      where: { id: pronosticId },
      data:  { isDailyFree: true, isPremium: false },
    });
  }

  private _formatDailyProno(p: any) {
    return {
      id:               p.id,
      league:           p.match.league,
      league_country:   p.match.leagueCode,
      home_team:        p.match.homeTeam,
      away_team:        p.match.awayTeam,
      home_team_logo:   p.match.homeTeamLogo,
      away_team_logo:   p.match.awayTeamLogo,
      match_date:       p.match.matchDate,
      status:           p.match.status.toLowerCase() === 'finished' ? 'finished'
                      : p.match.status.toLowerCase() === 'live'     ? 'live'
                      : 'upcoming',
      home_score:       p.match.homeScore,
      away_score:       p.match.awayScore,
      // Minute de jeu, null hors direct.
      elapsed:          p.match.elapsedMinutes,
      phase:            p.match.status === 'LIVE' ? p.match.phase ?? null : null,
      prediction_type:  p.predictionType,
      prediction_label: p.predictionLabel,
      prediction_label_en: p.predictionLabelEn ?? null,
      odds_recommended: p.oddsRecommended,
      odds_home:        p.oddsHome,
      odds_draw:        p.oddsDraw,
      odds_away:        p.oddsAway,
      confidence_score: p.confidenceScore,
      confidence_pct: pourcentageConfiance(p),
      is_premium:       false,
      is_daily_free:    true,
      analyst_note:     p.analystNote,
      analyst_note_en:     p.analystNoteEn ?? null,
      analyst_name:     p.analyst.name,
      result:           p.result,
      home_form_points: p.match.homeFormPoints,
      away_form_points: p.match.awayFormPoints,
    };
  }

  // --- Liste blanche de ligues (visibilité publique) --------------------------
  /**
   * Filtre à combiner (AND) avec le where existant des endpoints publics
   * (getAllMatches/getDaySummary/getMatchCountsByDay) : un match reste inclus
   * si sa ligue est dans la liste blanche, OU s'il a lui-même un pronostic
   * publié (décision éditoriale déjà prise par l'admin en le publiant).
   * N'affecte jamais la découverte admin.
   */
  private async _visibleLeaguesFilter(): Promise<Prisma.MatchWhereInput> {
    const rows = await prisma.leagueVisibility.findMany({
      where:  { isVisible: true },
      select: { leagueCode: true },
    });
    return {
      OR: [
        { leagueCode: { in: rows.map(r => r.leagueCode) } },
        { hasPublishedPronostic: true },
      ],
    };
  }

  /**
   * ADMIN — Compétitions vues récemment (60j), fusionnées avec l'état de
   * visibilité configuré.
   *
   * Le panneau admin liste plusieurs centaines de compétitions ; le nom seul
   * ne permet pas de décider laquelle mérite d'être publiée. On joint donc le
   * volume de matchs sur la fenêtre et le nombre de rencontres encore à venir
   * — une ligue à fort historique mais sans match futur est hors saison, et
   * l'activer n'apporterait rien au flux.
   */
  async listLeagueVisibility() {
    const now    = new Date();
    const cutoff = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);

    const [recent, configured, totals, upcoming] = await Promise.all([
      prisma.match.findMany({
        distinct: ['leagueCode'],
        where:    { matchDate: { gte: cutoff } },
        // Trié du plus récent au plus ancien : `distinct` conserve la première
        // ligne rencontrée, donc le logo et le libellé les plus à jour.
        select:   { leagueCode: true, league: true, leagueLogo: true, leagueCountry: true },
        orderBy:  { matchDate: 'desc' },
      }),
      prisma.leagueVisibility.findMany(),
      prisma.match.groupBy({
        by:     ['leagueCode'],
        where:  { matchDate: { gte: cutoff } },
        _count: { _all: true },
      }),
      prisma.match.groupBy({
        by:     ['leagueCode'],
        where:  { matchDate: { gte: now } },
        _count: { _all: true },
      }),
    ]);

    const visMap   = new Map(configured.map(c => [c.leagueCode, c]));
    const totalMap = new Map(totals.map(t   => [t.leagueCode, t._count._all]));
    const nextMap  = new Map(upcoming.map(u => [u.leagueCode, u._count._all]));

    type Row = {
      leagueCode: string; league: string; leagueLogo: string | null;
      leagueCountry: string | null;
      isVisible: boolean; matchCount: number; upcomingCount: number;
    };

    // Fusionne : une ligue déjà configurée mais sans match dans la fenêtre de
    // 60j (ex. hors saison) ne doit pas disparaître du panneau admin.
    const merged = new Map<string, Row>();
    for (const m of recent) {
      merged.set(m.leagueCode, {
        leagueCode:    m.leagueCode,
        league:        m.league,
        leagueCountry: m.leagueCountry ?? null,
        leagueLogo:    m.leagueLogo ?? null,
        isVisible:     visMap.get(m.leagueCode)?.isVisible ?? false,
        matchCount:    totalMap.get(m.leagueCode) ?? 0,
        upcomingCount: nextMap.get(m.leagueCode)  ?? 0,
      });
    }
    for (const c of configured) {
      if (!merged.has(c.leagueCode)) {
        merged.set(c.leagueCode, {
          leagueCode:    c.leagueCode,
          league:        c.league,
          leagueCountry: null,
          leagueLogo:    null,
          isVisible:     c.isVisible,
          matchCount:    totalMap.get(c.leagueCode) ?? 0,
          upcomingCount: nextMap.get(c.leagueCode)  ?? 0,
        });
      }
    }
    return [...merged.values()].sort((a, b) => a.league.localeCompare(b.league));
  }

  /** ADMIN — Active/désactive une ligue dans le flux public. */
  async setLeagueVisibility(leagueCode: string, league: string, isVisible: boolean) {
    return prisma.leagueVisibility.upsert({
      where:  { leagueCode },
      update: { isVisible, league },
      create: { leagueCode, league, isVisible },
    });
  }

  /**
   * ADMIN — Même bascule, appliquée à un lot de compétitions.
   *
   * Ouvrir le flux à une vingtaine de ligues se faisait bascule par bascule,
   * soit autant d'allers-retours HTTP. La transaction garantit en plus qu'on
   * ne se retrouve pas avec une sélection à moitié appliquée.
   */
  async setLeagueVisibilityBulk(
    items: { leagueCode: string; league: string }[],
    isVisible: boolean,
  ) {
    // Dédoublonne : deux entrées sur le même code feraient échouer la
    // transaction (deux écritures concurrentes sur la même clé primaire).
    const uniq = new Map(items
      .filter(i => typeof i?.leagueCode === 'string' && i.leagueCode.trim())
      .map(i => [i.leagueCode, { leagueCode: i.leagueCode, league: String(i.league ?? i.leagueCode) }]));

    if (uniq.size === 0) throw new Error('Aucune compétition valide fournie.');

    await prisma.$transaction([...uniq.values()].map(({ leagueCode, league }) =>
      prisma.leagueVisibility.upsert({
        where:  { leagueCode },
        update: { isVisible, league },
        create: { leagueCode, league, isVisible },
      })));

    return { updated: uniq.size, isVisible };
  }

  // ─── Tous les matchs (avec ou sans pronostic publié) ─────────────────────────
  async getAllMatches(params: {
    userId?:       string;
    dateFilter?:   string;
    /** Décalage UTC du client en minutes — voir buildDateWhere(). */
    tzOffsetMin?:  number;
    sport?:        string;
    leagueCode?:   string;
    status?:       string; // 'upcoming' | 'live' | 'finished' — filtre serveur, cohérent avec la pagination
    hasPronostic?: boolean; // true = uniquement les matchs avec un pronostic publié par l'admin
    /**
     * Terme de recherche. Voir `recherche_matchs.ts`.
     *
     * Le mobile appelle **toujours** cette fonction-ci : il passe
     * `include_all=true`, et le contrôleur aiguille alors vers `getAllMatches`
     * plutôt que vers `getPublishedPronostics`. Oublier le paramètre ici
     * revenait à n'avoir rien fait — vérifié en production, où un terme
     * inexistant rendait quand même cinquante matchs.
     */
    recherche?:    string;
    cursor?:       string;
    limit:         number;
  }) {
    const user = params.userId
      ? await prisma.user.findUnique({ where: { id: params.userId } })
      : null;
    const isPremium = user?.subscriptionPlan === 'premium' &&
      (user.subscriptionExpiresAt ? user.subscriptionExpiresAt > new Date() : false);

    const dateWhere = this.buildDateWhere(params.dateFilter, params.tzOffsetMin);
    const statusWhere = params.status === 'upcoming' ? 'SCHEDULED'
                       : params.status === 'live'     ? 'LIVE'
                       : params.status === 'finished' ? 'FINISHED'
                       : undefined;

    const visibleLeaguesFilter = await this._visibleLeaguesFilter();

    const matches = await prisma.match.findMany({
      where: {
        ...dateWhere,
        ...visibleLeaguesFilter,
        // Exclure les matchs annulés / reportés indéfiniment
        status: statusWhere ?? { notIn: ['POSTPONED', 'SUSPENDED'] },
        ...(params.leagueCode ? { leagueCode: params.leagueCode } : {}),
        ...(params.hasPronostic ? { pronostic: { isPublished: true } } : {}),
        ...construireRecherche(params.recherche),
      },
      include: {
        pronostic: {
          include: { analyst: { select: { name: true } } },
        },
        // Plusieurs pronostics par match (23 novembre 2026) : la carte
        // affiche le principal et « +N prono ».
        _count: { select: { pronostics: { where: { isPublished: true } } } },
      },
      // Priorité aux matchs avec un pronostic publié par l'admin (avant ceux
      // encore "en cours d'analyse"), puis par heure de coup d'envoi — pour
      // que ce critère tienne dès la pagination, pas seulement au sein d'une
      // page déjà chargée côté mobile.
      orderBy: [
        { statusPriority: 'asc' },
        { hasPublishedPronostic: 'desc' },
        { matchDate: 'asc' },
      ],
      take:    params.limit,
      ...(params.cursor ? { cursor: { id: params.cursor }, skip: 1 } : {}),
    });

    const nextCursor = matches.length === params.limit
      ? matches[matches.length - 1].id
      : null;
    const data = matches.map(m => {
      const p           = m.pronostic;
      const hasPronostic = !!p && p.isPublished;
      // Troisième point d'application de la même règle — celui-ci alimente la
      // liste « tous les matchs », c'est-à-dire l'écran principal. Il avait
      // échappé aux deux premiers changements ; seul un contrôle l'a trouvé.
      const mLocked      = hasPronostic
          && estVerrouille(p!.isPremium, isPremium);

      return {
        id:               m.id,
        league:           m.league,
        league_country:   m.leagueCode,
        home_team:        m.homeTeam,
        away_team:        m.awayTeam,
        home_team_logo:   m.homeTeamLogo,
        away_team_logo:   m.awayTeamLogo,
        match_date:       m.matchDate,
        status:           m.status.toLowerCase() === 'live' ? 'live'
                        : m.status.toLowerCase() === 'finished' ? 'finished'
                        : 'upcoming',
        home_score:       m.homeScore,
        away_score:       m.awayScore,
        // Minute de jeu, null hors direct. La liste n'affichait que « En
        // direct » là où Sofascore donne « 67' » (vidéos du 8 novembre 2026).
        elapsed:          m.status === 'LIVE' ? m.elapsedMinutes : null,
        phase:            m.status === 'LIVE' ? m.phase ?? null : null,
        has_pronostic:    hasPronostic,
        // Les autres pronostics publiés du match, en plus du principal.
        autres_pronostics: Math.max(0, (m._count?.pronostics ?? 0) - (hasPronostic ? 1 : 0)),
        // Idem : le pick payant ne doit jamais quitter le serveur pour qui n'y
        // a pas droit.
        locked:           mLocked,
        prediction_type:  hasPronostic && !mLocked ? p!.predictionType.toLowerCase() : null,
        prediction_label: hasPronostic && !mLocked ? p!.predictionLabel              : null,
        odds_home:        hasPronostic ? p!.oddsHome                      : null,
        odds_draw:        hasPronostic ? p!.oddsDraw                      : null,
        odds_away:        hasPronostic ? p!.oddsAway                      : null,
        odds_recommended: hasPronostic && !mLocked ? p!.oddsRecommended   : null,
        confidence_score: hasPronostic && !mLocked ? p!.confidenceScore   : null,
        confidence_pct: hasPronostic && !mLocked ? pourcentageConfiance(p!)   : null,
        is_premium:       hasPronostic ? p!.isPremium                     : false,
        analyst_note:     hasPronostic && !mLocked ? p!.analystNote       : null,
        analyst_note_en: hasPronostic && !mLocked ? p!.analystNoteEn : null,
        prediction_label_en: hasPronostic && !mLocked ? p!.predictionLabelEn : null,
        analyst_name:     hasPronostic ? p!.analyst.name                  : null,
        result:           hasPronostic ? p!.result                        : null,
        home_form_points: m.homeFormPoints,
        away_form_points: m.awayFormPoints,
      };
    });
    return { data, nextCursor, hasMore: nextCursor !== null };
  }

  /**
   * Totaux réels pour un jour donné (tous matchs confondus, indépendamment de
   * la pagination) — la barre de stats du jour affichait un compte de
   * pronostics faux car basé sur les seuls matchs déjà chargés (souvent 0 si
   * les premiers matchs du jour, triés par heure, n'ont pas encore de prono).
   */
  async getDaySummary(
    dateFilter?: string,
    tzOffsetMin?: number,
  ): Promise<{ total: number; withPronostic: number; live: number }> {
    const dateWhere = this.buildDateWhere(dateFilter, tzOffsetMin);
    const visibleLeaguesFilter = await this._visibleLeaguesFilter();
    const baseWhere: Prisma.MatchWhereInput = {
      ...dateWhere, ...visibleLeaguesFilter,
      status: { notIn: ['POSTPONED', 'SUSPENDED'] },
    };

    const [total, withPronostic, live] = await Promise.all([
      prisma.match.count({ where: baseWhere }),
      prisma.match.count({ where: { ...baseWhere, pronostic: { isPublished: true } } }),
      prisma.match.count({ where: { ...dateWhere, ...visibleLeaguesFilter, status: 'LIVE' } }),
    ]);

    return { total, withPronostic, live };
  }

  /**
   * Nombre de matchs par jour sur la fenêtre visible du sélecteur de dates
   * mobile (30 jours passés + 7 à venir) — indépendant de la pagination par
   * jour sélectionné, qui ne renvoie jamais que le jour en cours. Sans ça,
   * les badges du sélecteur de dates ne peuvent afficher un compte correct
   * que pour le jour actuellement sélectionné.
   */
  async getMatchCountsByDay(): Promise<Record<string, number>> {
    const dateWhere = this.buildDateWhere(undefined); // past30 → week (fenêtre par défaut)
    const visibleLeaguesFilter = await this._visibleLeaguesFilter();
    const matches = await prisma.match.findMany({
      where: { ...dateWhere, ...visibleLeaguesFilter, status: { notIn: ['POSTPONED', 'SUSPENDED'] } },
      select: { matchDate: true },
    });

    // Clé YYYY-MM-DD en heure locale serveur — cohérent avec buildDateWhere()
    // ci-dessus, qui construit ses bornes "aujourd'hui"/"jour précis" de la
    // même façon (composants locaux, pas UTC).
    const counts: Record<string, number> = {};
    for (const m of matches) {
      const d   = m.matchDate;
      const key = `${d.getFullYear()}-${(d.getMonth() + 1).toString().padStart(2, '0')}-${d.getDate().toString().padStart(2, '0')}`;
      counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
  }

  // ─── Stats publiques (accueil mobile) ────────────────────────────────────────
  async getPublicStats() {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // Tous les pronostics terminés (résultat connu)
    const finished = await prisma.pronostic.findMany({
      where: { publicationRecordedAt: { not: null }, result: { in: ['WIN', 'LOSS'] } },
      select: { result: true, publishedAt: true },
      orderBy: { publishedAt: 'desc' },
    });

    const totalFinished = finished.length;
    const wins          = finished.filter(p => p.result === 'WIN').length;
    const winRate       = totalFinished > 0
      ? Math.round((wins / totalFinished) * 100)
      : 0;

    // Série actuelle (consécutive depuis le plus récent)
    let streak = 0;
    for (const p of finished) {
      if (p.result === 'WIN') streak++;
      else break;
    }

    // Pronostics publiés aujourd'hui
    const publishedToday = await prisma.pronostic.count({
      where: {
        isPublished: true,
        publishedAt: { gte: today },
      },
    });

    // Pronostics à venir (status SCHEDULED, publiés)
    const upcoming = await prisma.pronostic.count({
      where: {
        isPublished: true,
        match: { status: 'SCHEDULED' },
      },
    });

    return { winRate, streak, totalFinished, wins, publishedToday, upcoming };
  }

  // ─── Stats admin ──────────────────────────────────────────────────────────────
  async getAdminStats() {
    const [totalUsers, premiumUsers, pendingTx, totalPronostics, publishedToday] =
      await Promise.all([
        prisma.user.count({ where: { isActive: true } }),
        prisma.user.count({ where: filtrePremiumEnCours() }),
        prisma.transaction.count({ where: { status: 'pending' } }),
        prisma.pronostic.count(),
        prisma.pronostic.count({
          where: {
            isPublished: true,
            publishedAt: { gte: new Date(new Date().setHours(0, 0, 0, 0)) },
          },
        }),
      ]);

    // activeUsers calculé à part (non caché) via /admin/stats/online
    // Vitrine gratuite du jour : le tableau de bord doit pouvoir signaler
    // qu'aucune n'est designee — l'application retombe alors sur un tri, et
    // c'est lui qui decide de ce que voient les visiteurs non abonnes.
    const debutJour = new Date(new Date().setHours(0, 0, 0, 0));
    const finJour   = new Date(new Date().setHours(23, 59, 59, 999));
    const vitrineDuJour = await prisma.pronostic.count({
      where: {
        isPublished: true, isDailyFree: true,
        match: { matchDate: { gte: debutJour, lte: finJour } },
      },
    });
    const publiablesAujourdhui = await prisma.pronostic.count({
      where: { isPublished: true, match: { matchDate: { gte: debutJour, lte: finJour } } },
    });

    // Combien de pronostics publiés aujourd'hui sont réellement gratuits.
    //
    // Sans ce compte, on ne distingue pas deux situations opposées. Le repli de
    // `getDailyFreePronostic` exige `isPremium: false` : si tous les pronostics
    // publiés du jour sont premium, il ne trouve rien, `/daily-free` répond 404
    // et **le visiteur non abonné ne voit aucun pronostic**. L'alerte
    // rassurait pourtant en annonçant que « l'application choisit alors le
    // premier par ordre d'heure » — vrai dans un cas, faux dans l'autre, et
    // faux précisément quand la vitrine est vide.
    const gratuitsAujourdhui = await prisma.pronostic.count({
      where: {
        isPublished: true, isPremium: false,
        match: { matchDate: { gte: debutJour, lte: finJour } },
      },
    });

    return { totalUsers, premiumUsers, pendingTx, totalPronostics, publishedToday,
             vitrineDuJour, publiablesAujourdhui, gratuitsAujourdhui };
  }
}
