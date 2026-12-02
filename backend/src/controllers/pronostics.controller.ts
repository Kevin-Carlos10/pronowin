import { Request, Response }  from 'express';
import { prisma } from '../lib/prisma';
import { AuthRequest }  from '../middleware/auth.middleware';
import { estVerrouille } from '../services/verrou_pronostic';
import { AdminRequest } from '../middleware/admin.middleware';
import { PronosticsService } from '../services/pronostics.service';
import { FootballDataService } from '../services/football_data.service';
import { NotificationService } from '../services/notification.service';
import { cache, CACHE_KEYS, CACHE_TTL } from '../services/cache.service';
import { analyzePronostic, explicationSansCotes } from '../services/ai_prediction.service';
import { buildUserProfile, getPersonalizedPronostics } from '../services/personalized_ai.service';
import { settleBets }      from '../services/bankroll.service';
import { apiFootballService, apiFootballInsights, fichesJoueurs, fichesEquipes } from '../services/api_football.service';
import { rechercherEquipes, rechercherJoueurs, rechercherCompetitions } from '../services/recherche_equipes_joueurs.service';
import { CLASSEMENTS_JOUEURS, type ClassementJoueurs } from '../services/api_football_insights.service';
import { LEAGUE_INFO, saisonCourante } from '../services/api_football.service';
import { probabilitesDepuisCotes } from '../services/probabilites_cotes';
import { repondreErreur, ErreurMetier } from '../utils/erreurs';
import { articlesDuMatch } from '../services/resumes_match.service';
import { bilanReserve, calculerBilanPremium } from '../services/bilan_premium';
import { statsSansTaux, voitLeTaux } from '../services/taux_reserve';
import { calculerChiffresVip } from '../services/chiffres_vip';
import { cotesDuDirectPourPanneau, enCoursPourPanneau } from '../services/cotes_direct_panneau';
import { resumeVotes, voter } from '../services/votes_match.service';
import { resumeJoueurDuMatch, voterJoueur } from '../services/joueur_du_match.service';
import {
  niveauDepuisPourcentage, pourcentageConfiance, pourcentageDepuisNiveau, POURCENTAGE_MAX, POURCENTAGE_MIN,
} from '../utils/confiance';

const svc      = new PronosticsService();
const fdSvc    = new FootballDataService();
const notifSvc = new NotificationService();

/**
 * Statut premium effectif d'un utilisateur.
 *
 * Extrait ici parce que la clé de cache des listes en dépend : la réponse
 * n'est plus la même selon les droits de l'appelant.
 */
async function isUserPremium(userId: string): Promise<boolean> {
  const u = await prisma.user.findUnique({
    where: { id: userId }, select: { subscriptionPlan: true, subscriptionExpiresAt: true },
  });
  return u?.subscriptionPlan === 'premium'
    && (u.subscriptionExpiresAt ? u.subscriptionExpiresAt > new Date() : false);
}

// ── PUBLIC / UTILISATEUR ──────────────────────────────────────────────────────
/**
 * Décalage UTC du client, en minutes (`tz_offset`), tel que l'envoie le mobile.
 *
 * Le serveur découpait les journées dans son propre fuseau, le mobile dans
 * celui de l'appareil : un match de fin de soirée tombait alors d'un côté pour
 * l'un et de l'autre pour l'autre, ce qui faisait diverger le compteur du
 * bandeau et le nombre de cartes affichées.
 *
 * Borné à ±14 h, l'amplitude réelle des fuseaux : au-delà, la valeur est
 * ignorée plutôt que d'ouvrir une fenêtre de dates arbitraire depuis l'URL.
 */
const lireDecalage = (req: AuthRequest): number | undefined => {
  const brut = parseInt(req.query.tz_offset as string, 10);
  if (!Number.isFinite(brut) || Math.abs(brut) > 14 * 60) return undefined;
  return brut;
};

export const getPronostics = async (req: AuthRequest, res: Response) => {
  try {
    const includeAll = req.query.include_all === 'true';
    const cursor     = req.query.cursor as string | undefined;
    const limit      = Math.min(parseInt((req.query.limit as string) ?? '20') || 20, 50);

    const params = {
      userId:        req.userId,
      dateFilter:    req.query.date_filter as string,
      tzOffsetMin:   lireDecalage(req),
      sport:         req.query.sport as string,
      leagueCode:    req.query.league_code as string,
      status:        req.query.status as string,
      hasPronostic:  req.query.has_pronostic === 'true' ? true : undefined,
      recherche:     req.query.q as string | undefined,
      cursor,
      limit,
    };

    // Le palier fait partie de la clé de cache : depuis que le serveur masque
    // le pronostic premium, la réponse dépend des droits de l'appelant. Sans
    // cette dimension, la première réponse mise en cache était resservie à
    // tout le monde — un invité pouvait recevoir la version complète d'un
    // abonné, et inversement un abonné voyait son propre pronostic verrouillé.
    const tier = !req.userId ? 'guest' : (await isUserPremium(req.userId) ? 'premium' : 'free');

    // Pas de cache sur les requêtes avec cursor (résultats dépendent du curseur)
    const cacheKey = cursor ? null : CACHE_KEYS.pronostics(
      `${tier}:${includeAll}:${params.dateFilter ?? ''}:${params.sport ?? ''}:${params.leagueCode ?? ''}:${params.status ?? ''}:${params.hasPronostic ?? ''}:${params.recherche ?? ''}:${limit}`
    );
    if (cacheKey) {
      const cached = cache.get<any>(cacheKey);
      if (cached) { res.json(cached); return; }
    }

    const result = includeAll
      ? await svc.getAllMatches(params)
      : await svc.getPublishedPronostics(params);

    if (cacheKey) cache.set(cacheKey, result, CACHE_TTL.pronostics);
    res.json(result);
  } catch (e: any) { repondreErreur(res, e); }
};

// GET /pronostics/counts-by-day — comptage par jour pour le sélecteur de dates mobile
export const getCountsByDay = async (_req: AuthRequest, res: Response) => {
  try {
    const cacheKey = CACHE_KEYS.dayCounts;
    const cached = cache.get<Record<string, number>>(cacheKey);
    if (cached) { res.json(cached); return; }

    const counts = await svc.getMatchCountsByDay();
    cache.set(cacheKey, counts, CACHE_TTL.dayCounts);
    res.json(counts);
  } catch (e: any) { repondreErreur(res, e); }
};

// GET /pronostics/day-summary — totaux réels (matchs / avec prono / live) pour un jour,
// indépendants de la pagination de la liste (qui ne couvre jamais tout le jour)
export const getDaySummary = async (req: AuthRequest, res: Response) => {
  try {
    const dateFilter = (req.query.date_filter as string) ?? '';
    const decalage   = lireDecalage(req);
    // Le décalage entre dans la clé : deux utilisateurs de fuseaux différents
    // n'ont pas le même « aujourd'hui », et se serviraient l'un à l'autre une
    // réponse fausse.
    const cacheKey = CACHE_KEYS.daySummary(`${dateFilter}:${decalage ?? ''}`);
    const cached = cache.get<any>(cacheKey);
    if (cached) { res.json(cached); return; }

    const summary = await svc.getDaySummary(dateFilter, decalage);
    cache.set(cacheKey, summary, CACHE_TTL.daySummary);
    res.json(summary);
  } catch (e: any) { repondreErreur(res, e); }
};

/**
 * GET /pronostics/bilan-premium — taux de réussite réel des pronostics VIP.
 *
 * Le mur Premium affichait « Nos pronostics Premium affichent +68 % de
 * réussite sur les 30 derniers jours ». Ce nombre était **écrit en dur** : il
 * ne dépendait d'aucune donnée et ne pouvait donc être exact que par accident,
 * sur l'écran qui demande de payer — et alors même que l'article 6 des CGU
 * exclut toute garantie de résultat.
 *
 * `getPerformance` ne pouvait pas servir ici : il mesure *tous* les pronostics
 * publiés, sans distinguer `isPremium`. Afficher son chiffre sous le mot
 * « Premium » aurait remplacé une affirmation fausse par une autre.
 *
 * Ce qui est annonçable (échantillon suffisant, taux d'au moins 80 %) est
 * décidé par `calculerBilanPremium` : hors de ces cas, `taux_reussite` est
 * nul et l'appelant se tait.
 */
export const getBilanPremium = async (req: AuthRequest, res: Response) => {
  try {
    const jours = Math.min(parseInt((req.query.days as string) ?? '30') || 30, 90);

    // Réservé aux abonnés Premium (23 novembre 2026) : un invité, la
    // vitrine, un compte gratuit ne reçoivent ni le taux, ni les comptes.
    if (!(await voitLeTaux(req.userId))) { res.json(bilanReserve(jours)); return; }

    const cacheKey = CACHE_KEYS.bilanPremium(jours);
    const cached = cache.get<any>(cacheKey);
    if (cached) { res.json(cached); return; }

    const depuis = new Date(Date.now() - jours * 24 * 60 * 60 * 1000);

    const [gagnes, perdus] = await Promise.all([
      prisma.pronostic.count({
        where: {
          isPremium: true, publicationRecordedAt: { not: null }, result: 'WIN',
          match: { status: 'FINISHED', matchDate: { gte: depuis } },
        },
      }),
      prisma.pronostic.count({
        where: {
          isPremium: true, publicationRecordedAt: { not: null }, result: 'LOSS',
          match: { status: 'FINISHED', matchDate: { gte: depuis } },
        },
      }),
    ]);

    const reponse = calculerBilanPremium(gagnes, perdus, jours);

    cache.set(cacheKey, reponse, CACHE_TTL.stats);
    res.json(reponse);
  } catch (e: any) { repondreErreur(res, e); }
};

/**
 * GET /pronostics/performance — le bilan des pronostics publiés : réussite,
 * rendement, séries, ligues.
 *
 * Réservé aux abonnés Premium depuis le 23 novembre 2026 (`taux_reserve.ts`) :
 * la page entière n'est faite que de taux. Un refus plutôt qu'une réponse
 * vidée : des zéros s'afficheraient « 0 % » dans les versions installées ;
 * un refus, elles le traitent déjà (la bande de l'accueil se tait, la page
 * propose de réessayer).
 */
/**
 * GET /pronostics/chiffres-vip — les chiffres du mur Premium et de la
 * vitrine : pronostics VIP publiés sur trente jours, compétitions couvertes,
 * pronostics VIP du jour (`chiffres_vip.ts`). Les mêmes pour tous.
 */
export const getChiffresVip = async (_req: Request, res: Response) => {
  try {
    const cached = cache.get<any>(CACHE_KEYS.chiffresVip);
    if (cached) { res.json(cached); return; }
    const chiffres = await calculerChiffresVip();
    cache.set(CACHE_KEYS.chiffresVip, chiffres, CACHE_TTL.stats);
    res.json(chiffres);
  } catch (e: any) { repondreErreur(res, e); }
};

export const getPerformance = async (req: AuthRequest, res: Response) => {
  try {
    if (!(await voitLeTaux(req.userId))) {
      res.status(403).json({ message: 'Le bilan des pronostics est réservé aux membres Premium.', code: 'PREMIUM_REQUIRED' });
      return;
    }
    const days   = Math.min(parseInt((req.query.days as string) ?? '30') || 30, 90);
    const since  = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const STAKE  = 1000; // mise fictive en FCFA

    const pronostics = await prisma.pronostic.findMany({
      where: {
        publicationRecordedAt: { not: null },
        result:      { not: null },
        match:       { status: 'FINISHED', matchDate: { gte: since } },
      },
      include: { match: { select: { league: true, matchDate: true } } },
      orderBy: { match: { matchDate: 'asc' } },
    });

    // Net simulé d'un pronostic pour la mise fictive STAKE — 0 pour un PUSH
    // (marché remboursé : ni gain ni perte), symétrique à settleBets().
    const _net = (p: (typeof pronostics)[number]): number =>
      p.result === 'WIN'  ? STAKE * p.oddsRecommended - STAKE
      : p.result === 'PUSH' ? 0
      : -STAKE;

    const total    = pronostics.length;
    const decisive = pronostics.filter(p => p.result !== 'PUSH');
    const wins     = decisive.filter(p => p.result === 'WIN').length;
    const losses   = decisive.filter(p => p.result === 'LOSS').length;
    // Le taux de réussite et le ROI excluent les remboursés — ni victoire ni
    // défaite, la mise fictive n'a jamais été réellement "à risque".
    const winRate  = decisive.length > 0 ? Math.round((wins / decisive.length) * 100) : 0;

    const netGain      = pronostics.reduce((sum, p) => sum + _net(p), 0);
    const totalStaked  = decisive.length * STAKE;
    const roi = totalStaked > 0 ? Math.round((netGain / totalStaked) * 100 * 10) / 10 : 0;

    // Meilleure série (un PUSH n'interrompt pas une série de victoires, il est ignoré)
    let bestStreak = 0, currentStreak = 0;
    for (const p of pronostics) {
      if (p.result === 'WIN') { currentStreak++; bestStreak = Math.max(bestStreak, currentStreak); }
      else if (p.result === 'LOSS') currentStreak = 0;
    }

    // Ligue la plus rentable
    const byLeague: Record<string, { wins: number; total: number; net: number }> = {};
    for (const p of pronostics) {
      const l = p.match.league;
      if (!byLeague[l]) byLeague[l] = { wins: 0, total: 0, net: 0 };
      byLeague[l].total++;
      if (p.result === 'WIN') byLeague[l].wins++;
      byLeague[l].net += _net(p);
    }
    const bestLeague = Object.entries(byLeague)
      .sort((a, b) => b[1].net - a[1].net)
      .map(([league, s]) => ({
        league,
        wins:     s.wins,
        total:    s.total,
        win_rate: s.total > 0 ? Math.round(s.wins / s.total * 100) : 0,
        net_gain: Math.round(s.net),
      }));

    // Évolution du solde simulé jour par jour
    let runningBalance = 0;
    const balanceHistory = pronostics.map(p => {
      runningBalance += _net(p);
      return {
        date:    p.match.matchDate,
        balance: Math.round(runningBalance),
        result:  p.result,
      };
    });

    // Stats par semaine (7 derniers jours vs 7 précédents)
    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const thisWeek = pronostics.filter(p => p.match.matchDate >= weekAgo);
    const thisWeekDecisive = thisWeek.filter(p => p.result !== 'PUSH');
    const weekWins = thisWeekDecisive.filter(p => p.result === 'WIN').length;

    res.json({
      period_days:      days,
      stake_reference:  STAKE,
      total_pronostics: total,
      wins,
      losses,
      pushes:           total - decisive.length,
      win_rate:         winRate,
      roi,
      simulated_net:    Math.round(netGain),
      best_streak:      bestStreak,
      best_leagues:     bestLeague.slice(0, 5),
      balance_history:  balanceHistory,
      this_week: {
        total:    thisWeek.length,
        wins:     weekWins,
        win_rate: thisWeekDecisive.length > 0 ? Math.round(weekWins / thisWeekDecisive.length * 100) : 0,
      },
    });
  } catch (e: any) { repondreErreur(res, e); }
};

export const getDailyFree = async (_req: Request, res: Response) => {
  try {
    const prono = await svc.getDailyFreePronostic();
    if (!prono) { res.status(404).json({ message: 'Aucun prono du jour disponible.' }); return; }
    res.json(prono);
  } catch (e: any) { repondreErreur(res, e); }
};

export const setDailyFree = async (req: AdminRequest, res: Response) => {
  try {
    const result = await svc.setDailyFreePronostic(req.params.id);
    res.json(result);
  } catch (e: any) { repondreErreur(res, e); }
};

// GET /pronostics/for-you — recommandations IA personnalisées
export const getForYou = async (req: AuthRequest, res: Response) => {
  try {
    const userId  = req.userId!;
    const limit   = Math.min(parseInt((req.query.limit as string) ?? '10') || 10, 20);

    const profile = await buildUserProfile(userId);
    const recs    = await getPersonalizedPronostics(userId, profile, limit);

    res.json({
      profile: {
        total_bets:     profile.totalBets,
        win_rate:       profile.winRate,
        top_leagues:    profile.topLeagues,
        top_bet_types:  profile.topBetTypes,
        odds_sweet_min: profile.oddsSweetMin,
        odds_sweet_max: profile.oddsSweetMax,
        is_new_user:    profile.isEmpty,
      },
      recommendations: recs,
    });
  } catch (e: any) { repondreErreur(res, e); }
};

export const getLeagues = async (_req: AuthRequest, res: Response) => {
  try { res.json(await apiFootballService.getCompetitions()); }
  catch (e: any) { repondreErreur(res, e); }
};

export const getPronosticDetail = async (req: AuthRequest, res: Response) => {
  try {
    // Accepte un id de pronostic OU de match — même raison que les autres
    // endpoints du détail match (cf. findPronoByIdOrMatchId).
    const [prono, user] = await Promise.all([
      // Un id de match : son pronostic principal (plusieurs par match,
      // 23 novembre 2026).
      prisma.pronostic.findFirst({
        where:   { OR: [{ id: req.params.id }, { principalMatchId: req.params.id }] },
        include: { match: true, analyst: { select: { name: true } } },
      }),
      // Invité : pas d'userId. `findUnique` avec un id undefined lève une
      // erreur Prisma, d'où la garde.
      req.userId
        ? prisma.user.findUnique({
            where:  { id: req.userId },
            select: { subscriptionPlan: true, subscriptionExpiresAt: true },
          })
        : Promise.resolve(null),
    ]);
    if (!prono || (!prono.isPublished && !(prono.publicationRecordedAt && prono.match.status === 'FINISHED'))) {
      const match = prono?.match ?? await prisma.match.findUnique({ where: { id: req.params.id } });
      if (!match) { res.status(404).json({ message: 'Match introuvable.' }); return; }
      res.json({ id: match.id, league: match.league, league_country: match.leagueCode,
        home_team: match.homeTeam, away_team: match.awayTeam,
        home_team_logo: match.homeTeamLogo, away_team_logo: match.awayTeamLogo,
        match_date: match.matchDate, status: match.status.toLowerCase(),
        home_score: match.homeScore, away_score: match.awayScore,
        home_form_points: match.homeFormPoints, away_form_points: match.awayFormPoints,
        has_pronostic: false, is_premium: false, locked: false });
      return;
    }

    const userIsPremium = user?.subscriptionPlan === 'premium' &&
      (!user.subscriptionExpiresAt || user.subscriptionExpiresAt > new Date());

    // Le pronostic premium est FILTRÉ, plus bloqué.
    //
    // Un 403 renvoyait une page d'erreur : ni compositions, ni classement, ni
    // face-à-face — alors que rien de tout cela n'est payant. L'utilisateur
    // gratuit voyait un mur au lieu d'une raison de s'abonner, et l'invité
    // n'entrait même pas. On sert désormais toute la donnée du match, et on
    // retire les seuls champs qui constituent l'offre payante.
    // Règle unique, partagée avec la liste (`verrou_pronostic.ts`) : un
    // pronostic premium reste masqué aux non-abonnés après le match ; son
    // résultat, lui, reste visible.
    const locked = estVerrouille(prono.isPremium, userIsPremium);

    // Les autres pronostics du match (23 novembre 2026), visibles aux mêmes
    // conditions que celui-ci, chacun avec son propre verrou VIP.
    const autres = await prisma.pronostic.findMany({
      where: {
        matchId: prono.matchId, id: { not: prono.id },
        OR: [{ isPublished: true },
             ...(prono.match.status === 'FINISHED' ? [{ publicationRecordedAt: { not: null } }] : [])],
      },
      orderBy: { createdAt: 'asc' },
    });

    res.json({
      // `locked` dit au client d'afficher la carte pronostic verrouillée
      // plutôt que de croire à une absence de données.
      locked,
      requires_auth: !req.userId,
      id:               prono.id,
      league:           prono.match.league,
      league_country:   prono.match.leagueCode,
      home_team:        prono.match.homeTeam,
      away_team:        prono.match.awayTeam,
      home_team_logo:   prono.match.homeTeamLogo,
      away_team_logo:   prono.match.awayTeamLogo,
      match_date:       prono.match.matchDate,
      status:           prono.match.status.toLowerCase(),
      home_score:       prono.match.homeScore,
      away_score:       prono.match.awayScore,
      is_premium:       prono.isPremium,
      // Données du match — jamais payantes, elles viennent d'API-Football.
      home_form_points: prono.match.homeFormPoints,
      away_form_points: prono.match.awayFormPoints,
      odds_home:        prono.oddsHome,
      odds_draw:        prono.oddsDraw,
      odds_away:        prono.oddsAway,
      // Le pronostic lui-même : c'est ce qui se vend.
      prediction_type:  locked ? null : prono.predictionType,
      prediction_label: locked ? null : prono.predictionLabel,
      prediction_label_en: locked ? null : prono.predictionLabelEn ?? null,
      odds_recommended: locked ? null : prono.oddsRecommended,
      confidence_score: locked ? null : prono.confidenceScore,
      confidence_pct: locked ? null : pourcentageConfiance(prono),
      analyst_note:     locked ? null : prono.analystNote,
      analyst_note_en:     locked ? null : prono.analystNoteEn ?? null,
      analyst_name:     locked ? null : prono.analyst.name,
      ai_probability:   locked ? null : prono.aiProbability,
      ai_explanation:   locked ? null : prono.aiExplanation,
      // Le résultat reste visible : il prouve la fiabilité passée et c'est
      // précisément l'argument de vente.
      result:           prono.result,
      autres_pronostics: autres.map(a => {
        const lockedAutre = estVerrouille(a.isPremium, userIsPremium);
        return {
          id:                  a.id,
          is_premium:          a.isPremium,
          locked:              lockedAutre,
          prediction_type:     lockedAutre ? null : a.predictionType,
          prediction_label:    lockedAutre ? null : a.predictionLabel,
          prediction_label_en: lockedAutre ? null : a.predictionLabelEn ?? null,
          odds_recommended:    lockedAutre ? null : a.oddsRecommended,
          confidence_score:    lockedAutre ? null : a.confidenceScore,
          confidence_pct:      lockedAutre ? null : pourcentageConfiance(a),
          analyst_note:        lockedAutre ? null : a.analystNote,
          analyst_note_en:     lockedAutre ? null : a.analystNoteEn ?? null,
          result:              a.result,
        };
      }),
    });
  } catch (e: any) { repondreErreur(res, e); }
};

/** Ce qu'affiche l'historique à la place du choix d'un pronostic verrouillé. */
export const LIBELLE_PREMIUM_VERROUILLE = 'Pronostic Premium';

/** GET /pronostics/:id/score — score + statut uniquement (polling live léger) */
export const getPronosticScore = async (req: AuthRequest, res: Response) => {
  try {
    // Accepte un id de pronostic OU de match : la page détail relaie celui que
    // lui a transmis l'écran d'origine (cf. findPronoByIdOrMatchId). Sans ça,
    // le score live ne se rafraîchissait jamais depuis l'onglet Pronostics.
    const match = await findMatchByIdOrPronoId(req.params.id);
    if (!match) { res.status(404).json({ message: 'Introuvable.' }); return; }
    res.json({
      homeScore: match.homeScore,
      awayScore: match.awayScore,
      status:    match.status,
      // Minute de jeu — l'écran de direct affichait un score sans jamais dire
      // où on en était dans le match.
      elapsed:   match.elapsedMinutes,
      phase:     match.status === 'LIVE' ? match.phase ?? null : null,
    });
  } catch (e: any) { repondreErreur(res, e); }
};

// ── ADMIN ─────────────────────────────────────────────────────────────────────
export const fetchUpcoming = async (req: AdminRequest, res: Response) => {
  try {
    const competition = req.query.competition as string | undefined;
    const search      = req.query.search as string | undefined;
    const date        = req.query.date as string | undefined;
    const mine        = req.query.mine === '1';
    const live        = req.query.live === '1';

    // "Mes pronostics", une date précise et "Match en direct" se lisent
    // directement en base — pas besoin de la clé API.
    if (!date && !mine && !live && !process.env.API_FOOTBALL_KEY) {
      res.status(400).json({
        message: 'API_FOOTBALL_KEY manquante dans .env',
        help: 'Inscrivez-vous sur https://www.api-football.com',
      });
      return;
    }

    // La page de liste demande un plafond, l'export CSV et la recherche
    // globale n'en passent aucun : les plafonner tronquerait un export sans
    // rien dire. Le total avant troncature part en en-tête, le corps reste un
    // tableau — trois appelants s'appuient sur cette forme.
    const brut   = req.query.limit as string | undefined;
    const limite = brut && /^\d+$/.test(brut) ? Math.min(parseInt(brut, 10), 2000) : undefined;
    const { items, total } = await svc.fetchUpcomingMatchesForAdmin(
      competition, search, date, mine, live, limite);
    res.setHeader('X-Total-Count', String(total));
    const data = items;
    res.json(data);

  } catch (e: any) {
    // Erreur explicite Football-Data (403, email non vérifié, etc.)
    res.status(500).json({
      message: e.message,
      help: e.message.includes('email non vérifié')
        ? 'Vérifiez votre email sur football-data.org puis réessayez.'
        : 'Vérifiez votre clé API dans backend/.env',
    });
  }
};

export const upsertPronostic = async (req: AdminRequest, res: Response) => {
  try {
    const b = req.body;
    // Le pourcentage fait foi ; le niveau 1–5 en est déduit. Un appel qui
    // n'envoie qu'un niveau reçoit le milieu de son palier.
    const pctSaisi = b.confidence_pct === undefined || b.confidence_pct === null || b.confidence_pct === ''
      ? null : Number(b.confidence_pct);
    if (pctSaisi !== null &&
        (!Number.isInteger(pctSaisi) || pctSaisi < POURCENTAGE_MIN || pctSaisi > POURCENTAGE_MAX)) {
      res.status(400).json({message:`L'indice de confiance doit être un pourcentage entier de ${POURCENTAGE_MIN} à ${POURCENTAGE_MAX}.`}); return;
    }
    const confidence = pctSaisi !== null ? niveauDepuisPourcentage(pctSaisi) : Number(b.confidence_score);
    if (!Number.isInteger(confidence) || confidence < 1 || confidence > 5) {
      res.status(400).json({message:'La confiance doit être une note entière de 1 à 5.'}); return;
    }
    const confidencePct = pctSaisi ?? pourcentageDepuisNiveau(confidence);
    const publish = b.publish === true || b.publish === 'true';
    // Un pronostic publié se modifie jusqu'au coup d'envoi : seule la première
    // publication annonce un nouveau pronostic, pas chaque correction.
    //
    // Plusieurs pronostics par match (23 novembre 2026) : le pronostic visé
    // par son id, un nouveau, ou à défaut le principal du match.
    const pronosticId = typeof b.pronostic_id === 'string' && b.pronostic_id ? b.pronostic_id : undefined;
    const nouveau = b.nouveau === true || b.nouveau === 'true';
    const dejaPublie = !nouveau && !!(await prisma.pronostic.findUnique({
      where: pronosticId ? { id: pronosticId } : { principalMatchId: String(b.match_id ?? '') },
      select: { publicationRecordedAt: true },
    }))?.publicationRecordedAt;
    const p = await svc.upsertPronostic({
      pronosticId, nouveau,
      matchId:         b.match_id,
      analystId:       req.adminId!,
      predictionType:  b.prediction_type,
      predictionLabel: b.prediction_label,
      marketName:      b.market_name,
      marketValue:     b.market_value,
      oddsHome:        parseFloat(b.odds_home),
      oddsDraw:        parseFloat(b.odds_draw),
      oddsAway:        parseFloat(b.odds_away),
      oddsRecommended: parseFloat(b.odds_recommended),
      confidenceScore: confidence,
      confidencePct,
      analystNote:     b.analyst_note,
      analystNoteEn: b.analyst_note_en, predictionLabelEn: b.prediction_label_en,
      isPremium:       b.is_premium === true || b.is_premium === 'true',
      publish,
    });
    // Notifier dès la création si déjà publié
    if (publish && !dejaPublie) {
      const match = await prisma.match.findUnique({ where: { id: b.match_id } });
      if (match) {
        notifSvc.notifyPronosticPublished({
          homeTeam:        match.homeTeam,
          awayTeam:        match.awayTeam,
          pronosticId:     p.id,
          predictionLabel: b.prediction_label,
          predictionLabelEn: p.predictionLabelEn,
          isPremium:       b.is_premium === true || b.is_premium === 'true',
          matchStatus:     match.status,
        }).catch(() => {});
      }
    }
    cache.del('pronostics:');
    cache.del(CACHE_KEYS.publicStats);
    res.status(201).json(p);
  } catch (e: any) { repondreErreur(res, e, 400); }
};

/**
 * DELETE /pronostics/admin/pronostic/:id — retirer un pronostic avant le coup
 * d'envoi (23 novembre 2026). Réservé à l'administrateur principal
 * (permissions_admin). Après le coup d'envoi : 409.
 */
export const supprimerPronostic = async (req: AdminRequest, res: Response) => {
  try {
    const r = await svc.supprimerPronostic(req.params.id, req.adminId!);
    cache.del('pronostics:');
    cache.del(CACHE_KEYS.publicStats);
    res.json(r);
  } catch (e: any) { repondreErreur(res, e, 400); }
};

/** GET /pronostics/admin/match/:id/pronostics — tous les pronostics d'un match. */
export const getPronosticsDuMatch = async (req: AdminRequest, res: Response) => {
  try { res.json({ pronostics: await svc.pronosticsDuMatch(req.params.id) }); }
  catch (e: any) { repondreErreur(res, e, 400); }
};

export const togglePublish = async (req: AdminRequest, res: Response) => {
  try {
    const publish = req.body.publish === true || req.body.publish === 'true';
    const p = await svc.togglePublish(req.params.id, publish, req.adminId);
    // Notifier seulement à la publication (pas à la dépublication)
    if (publish) {
      const prono = await prisma.pronostic.findUnique({
        where:   { id: req.params.id },
        include: { match: true },
      });
      if (prono) {
        notifSvc.notifyPronosticPublished({
          homeTeam:        prono.match.homeTeam,
          awayTeam:        prono.match.awayTeam,
          pronosticId:     prono.id,
          predictionLabel: prono.predictionLabel,
          predictionLabelEn: prono.predictionLabelEn,
          isPremium:       prono.isPremium,
          matchStatus:     prono.match.status,
        }).catch(() => {});
      }
    }
    // Invalider le cache des pronostics après publication/dépublication
    cache.del('pronostics:');
    cache.del(CACHE_KEYS.publicStats);
    res.json(p);
  } catch (e: any) { repondreErreur(res, e, 400); }
};

/** GET /pronostics/admin/leagues — liste blanche des compétitions visibles dans le flux public */
export const getLeagueVisibility = async (_req: AdminRequest, res: Response) => {
  try {
    const leagues = await svc.listLeagueVisibility();
    res.json(leagues);
  } catch (e: any) { repondreErreur(res, e); }
};

/** POST /pronostics/admin/leagues/:code — active/désactive une compétition */
export const setLeagueVisibility = async (req: AdminRequest, res: Response) => {
  try {
    const { league, visible } = req.body;
    if (typeof league !== 'string' || !league.trim()) {
      res.status(400).json({ message: 'league requis.' }); return;
    }
    const isVisible = visible === true || visible === 'true';
    const row = await svc.setLeagueVisibility(req.params.code, league, isVisible);
    // Le flux public ("Tous les matchs") lit ce filtre à chaque requête —
    // invalider le cache (préfixe "pronostics:", couvre aussi day-counts/day-summary)
    // pour que le changement soit immédiat.
    cache.del('pronostics:');
    res.json(row);
  } catch (e: any) { repondreErreur(res, e, 400); }
};

/** POST /pronostics/admin/leagues-bulk — bascule un lot de compétitions d'un coup */
export const setLeagueVisibilityBulk = async (req: AdminRequest, res: Response) => {
  try {
    const { leagues, visible } = req.body;
    if (!Array.isArray(leagues) || leagues.length === 0) {
      res.status(400).json({ message: 'leagues doit être un tableau non vide.' }); return;
    }
    const isVisible = visible === true || visible === 'true';
    const result = await svc.setLeagueVisibilityBulk(leagues, isVisible);
    cache.del('pronostics:');
    res.json(result);
  } catch (e: any) { repondreErreur(res, e, 400); }
};

/** PATCH /pronostics/admin/pronostic/:id/result — forcer WIN/LOSS/null manuellement */
export const setPronosticResult = async (req: AdminRequest, res: Response) => {
  try {
    const { result } = req.body; // 'WIN' | 'LOSS' | 'PUSH' | null
    if (result !== 'WIN' && result !== 'LOSS' && result !== 'PUSH' && result !== null) {
      res.status(400).json({ message: 'result doit être WIN, LOSS, PUSH ou null.' }); return;
    }
    const p = await prisma.$transaction(async tx => {
      if (result === null) {
        const ancien = await tx.pronostic.findUnique({ where: { id: req.params.id } });
        if (ancien?.publicationRecordedAt && ancien.result !== null) {
          throw new ErreurMetier('Un résultat publié reste dans le bilan. Corrigez son verdict si nécessaire.', 409);
        }
      }
      await tx.$queryRaw`SELECT set_config('pronowin.actor', ${req.adminId ?? 'admin:inconnu'}, true)`;
      return tx.pronostic.update({
        where: { id: req.params.id }, data: { result },
      });
    });
    cache.del('pronostics:');
    cache.del(CACHE_KEYS.publicStats);
    cache.del(CACHE_KEYS.adminStats);
    // Reconcile linked bankroll bets, including an already settled bet whose
    // result is being corrected by an administrator.
    await settleBets(req.params.id, result);
    res.json(p);
  } catch (e: any) { repondreErreur(res, e, 400); }
};

// ── SYNC SCORES (admin ou cron interne) ───────────────────────────────────────
export const syncScores = async (_req: AdminRequest, res: Response) => {
  try {
    const result = await svc.syncMatchScores();
    // Invalider le cache après sync (scores peuvent avoir changé)
    cache.del('pronostics:');
    cache.del(CACHE_KEYS.publicStats);
    cache.del(CACHE_KEYS.adminStats);
    res.json({ message: 'Sync terminée.', ...result });
  } catch (e: any) { repondreErreur(res, e); }
};

/**
 * GET /pronostics/history?days=30 — résultats des 30 derniers jours.
 *
 * Un pronostic Premium y figure pour tout le monde, avec son match et son
 * résultat — gagné comme perdu, pour que l'historique reste complet. Mais un
 * non-abonné n'en reçoit ni le choix, ni la cote, ni la confiance
 * (`locked: true`, décision de l'utilisateur du 17 octobre 2026). Le libellé
 * « Pronostic Premium » remplace le choix : les versions de l'app sorties
 * avant ce changement l'affichent tel quel au lieu d'une pastille vide.
 */
export const getHistory = async (req: AuthRequest, res: Response) => {
  try {
    const days  = Math.min(parseInt((req.query.days as string) ?? '30') || 30, 90);
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    const user = req.userId
      ? await prisma.user.findUnique({
          where:  { id: req.userId },
          select: { subscriptionPlan: true, subscriptionExpiresAt: true },
        })
      : null;
    const userIsPremium = user?.subscriptionPlan === 'premium' &&
      (!user.subscriptionExpiresAt || user.subscriptionExpiresAt > new Date());

    const pronostics = await prisma.pronostic.findMany({
      where: {
        publicationRecordedAt: { not: null },
        result:      { not: null },
        match:       { status: 'FINISHED', matchDate: { gte: since } },
      },
      include: {
        match: {
          select: {
            id: true, league: true, leagueCode: true,
            homeTeam: true, awayTeam: true,
            homeTeamLogo: true, awayTeamLogo: true,
            homeScore: true, awayScore: true, matchDate: true,
          },
        },
      },
      orderBy: { match: { matchDate: 'desc' } },
    });

    res.json(pronostics.map(p => {
      const locked = estVerrouille(p.isPremium, userIsPremium);
      return {
        id:              p.id,
        withdrawn:       !p.isPublished,
        publication_recorded_at: p.publicationRecordedAt,
        locked,
        predictionLabel: locked ? LIBELLE_PREMIUM_VERROUILLE : p.predictionLabel,
        predictionType:  locked ? null : p.predictionType,
        oddsRecommended: locked ? null : p.oddsRecommended,
        confidenceScore: locked ? null : p.confidenceScore,
        confidencePct:   locked ? null : pourcentageConfiance(p),
        isPremium:       p.isPremium,
        result:          p.result,   // 'WIN' | 'LOSS' | 'PUSH' — toujours visible
        match:           p.match,
      };
    }));
  } catch (e: any) { repondreErreur(res, e); }
};

/**
 * GET /pronostics/stats — les chiffres de l'accueil. Le taux de réussite n'y
 * figure que pour un abonné Premium (23 novembre 2026, `taux_reserve.ts`) ;
 * le cache garde la réponse entière, retirée à la sortie.
 */
export const getPublicStats = async (req: AuthRequest, res: Response) => {
  try {
    let data = cache.get<any>(CACHE_KEYS.publicStats);
    if (!data) {
      data = await svc.getPublicStats();
      cache.set(CACHE_KEYS.publicStats, data, CACHE_TTL.stats);
    }
    res.json(await voitLeTaux(req.userId) ? data : statsSansTaux(data));
  } catch (e: any) { repondreErreur(res, e); }
};

export const getAdminStats = async (_req: AdminRequest, res: Response) => {
  try {
    const cached = cache.get<any>(CACHE_KEYS.adminStats);
    if (cached) { res.json(cached); return; }
    const data = await svc.getAdminStats();
    cache.set(CACHE_KEYS.adminStats, data, CACHE_TTL.stats);
    res.json(data);
  } catch (e: any) { repondreErreur(res, e); }
};

/**
 * GET /admin/match/:matchId/odds — les cotes du formulaire du panneau.
 *
 * Avant le coup d'envoi : `/odds` (1xBet, sinon un autre bookmaker). Match en
 * cours : `/odds/live` (27 novembre 2026). Le flux d'avant-match s'arrête au
 * coup d'envoi, et publier en direct proposait des cotes périmées depuis le
 * début du match. Sans cote en direct (marchés suspendus), on le dit plutôt
 * que de rendre ces cotes figées.
 */
export const getMatchOdds = async (req: AdminRequest, res: Response) => {
  try {
    const match = await prisma.match.findUnique({ where: { id: req.params.matchId } });
    if (!match) { res.status(404).json({ message: 'Match introuvable.' }); return; }
    const dateStr = match.matchDate.toISOString().slice(0, 10);
    const fixtureId = match.source === 'API_FOOTBALL' ? match.externalId : undefined;
    if (fixtureId && enCoursPourPanneau(match.status, match.matchDate)) {
      const live = await apiFootballInsights.getLiveOdds(fixtureId).catch(() => null);
      const direct = live ? cotesDuDirectPourPanneau(live, match.homeTeam, match.awayTeam) : null;
      if (direct && direct.markets.length) { res.json(direct); return; }
      if (match.status === 'LIVE') {
        res.status(422).json({ message: 'Cotes en direct indisponibles pour le moment (marchés suspendus, ou match absent du flux en direct). Réessaie dans un instant, ou saisis la cote à la main.' });
        return;
      }
      // Coup d'envoi passé mais statut pas encore à jour, sans flux en direct :
      // le match n'a peut-être pas commencé, l'avant-match vaut encore.
    }
    const odds = await apiFootballService.getOdds1xBet(match.homeTeam, match.awayTeam, dateStr, fixtureId);
    if (!odds) { res.status(422).json({ message: 'Cotes indisponibles pour ce match.' }); return; }
    res.json(odds);
  } catch (e: any) { repondreErreur(res, e, 422); }
};

/**
 * GET /admin/match/:matchId/joueurs — l'effectif des deux équipes, pour les
 * marchés « joueur » du formulaire (buteur, tirs, fautes…). Les fiches
 * équipes sont gardées 24 h : ouvrir dix formulaires du même match ne coûte
 * pas dix lectures.
 */
export const getMatchPlayers = async (req: AdminRequest, res: Response) => {
  try {
    const match = await prisma.match.findUnique({ where: { id: req.params.matchId } });
    if (!match) { res.status(404).json({ message: 'Match introuvable.' }); return; }
    const fixtureId = fixtureIdDe(match);
    const fixture: any = fixtureId ? await apiFootballService.getFixtureById(fixtureId) : null;
    const equipes = [fixture?.teams?.home?.id, fixture?.teams?.away?.id];
    if (!equipes[0] || !equipes[1]) {
      res.status(422).json({ message: 'Effectifs indisponibles pour ce match.' });
      return;
    }
    const fiches = await Promise.all(equipes.map((id: number) => fichesEquipes.fiche(id)));
    const effectif = (f: Awaited<ReturnType<typeof fichesEquipes.fiche>>) =>
      f && f !== 'introuvable'
        ? f.squad.filter(p => p.id && p.name).map(p => ({ id: p.id, name: p.name, number: p.number, position: p.position }))
        : [];
    const joueurs = { home: effectif(fiches[0]), away: effectif(fiches[1]) };
    if (!joueurs.home.length && !joueurs.away.length) {
      res.status(422).json({ message: 'Effectifs indisponibles pour ce match.' });
      return;
    }
    res.json(joueurs);
  } catch (e: any) { repondreErreur(res, e, 422); }
};

// H2H — historique des confrontations directes
// Cherche un pronostic par son ID OU par le matchId — car la liste renvoie des match UUIDs
async function findPronoByIdOrMatchId(id: string) {
  const byProno = await prisma.pronostic.findUnique({ where: { id }, include: { match: true } });
  if (byProno) return byProno;
  // Un id de match : son pronostic principal (plusieurs par match, 23 novembre 2026).
  return prisma.pronostic.findUnique({ where: { principalMatchId: id }, include: { match: true } });
}


/** Les données football existent même sans contenu éditorial publié. */
async function findMatchByIdOrPronoId(id: string) {
  const prono = await findPronoByIdOrMatchId(id);
  return prono?.match ?? prisma.match.findUnique({ where: { id } });
}

// ─── Enrichissements API-Football (plan Pro) ─────────────────────────────────
//
// Tous ces endpoints sont *optionnels* : ils enrichissent un match, ils ne le
// définissent pas. Une panne côté fournisseur doit se traduire par un 503 que
// le mobile masque, jamais par une page de match cassée.

/** Un match n'a d'enrichissement que s'il vient d'API-Football avec un id. */
function fixtureIdDe(match: { source: string; externalId: number | null }): number | null {
  return match.source === 'API_FOOTBALL' && match.externalId ? match.externalId : null;
}

/**
 * GET /pronostics/:id/insights — « Pourquoi ce pronostic ».
 *
 * Réunit le modèle statistique du fournisseur (probabilités 1X2, sept axes de
 * comparaison) et le profil de buts par tranche horaire des deux équipes.
 * Deux à trois requêtes API au premier appel, puis cache 6 h / 24 h.
 */
export const getMatchInsights = async (req: AuthRequest, res: Response) => {
  try {
    const prono = await findPronoByIdOrMatchId(req.params.id);
    if (!prono) { res.status(404).json({ message: 'Pronostic introuvable.' }); return; }

    const fixtureId = fixtureIdDe(prono.match);
    if (!fixtureId) { res.status(404).json({ message: 'Données détaillées indisponibles pour ce match.' }); return; }

    const prediction = await apiFootballInsights.getPrediction(fixtureId);
    if (!prediction) { res.status(503).json({ message: 'Analyse indisponible.' }); return; }

    // Les statistiques de saison n'ont de sens qu'en championnat : sur un tour
    // de coupe, la « saison » de la compétition n'a pas de tableau de buts.
    const [statsHome, statsAway] = prediction.leagueId && prediction.season
      ? await Promise.all([
          prediction.homeTeamId
            ? apiFootballInsights.getTeamSeasonStats(
                prediction.leagueId, prediction.season, prediction.homeTeamId)
            : null,
          prediction.awayTeamId
            ? apiFootballInsights.getTeamSeasonStats(
                prediction.leagueId, prediction.season, prediction.awayTeamId)
            : null,
        ])
      : [null, null];

    // Sortie inexploitable : ni probabilités, ni axes, ni recommandation.
    //
    // Vidées ici plutôt que triées par l'écran : aucun consommateur — le mobile
    // aujourd'hui, un autre client demain — ne peut afficher des butées
    // numériques sous le titre « Pourquoi ce pronostic ». Le drapeau accompagne
    // la réponse pour que l'écran se taise au lieu de montrer une section vide.
    const utilisable = prediction.modeleExploitable;

    // Probabilités du marché, déduites des cotes déjà stockées.
    //
    // Sur Lask Linz – Celtic, le modèle externe donnait Lask Linz sous 1 % et
    // les cotes le donnaient favori à 48,5 % ; Lask Linz a gagné 4–1. Les deux
    // lectures cohabitaient dans l'app, à deux onglets d'écart, sans jamais se
    // croiser. Le marché agrège bien plus d'information qu'un modèle bâti sur
    // les seuls buts marqués : quand ses cotes sont exploitables, ce sont
    // elles qui font foi pour l'affichage des probabilités.
    const marche = probabilitesDepuisCotes(
      prono.oddsHome, prono.oddsDraw, prono.oddsAway);

    res.json({
      modele_exploitable: utilisable,
      // Quelle source alimente `percent` — l'écran doit pouvoir le nommer
      // plutôt que de laisser croire à un chiffre maison.
      source_probabilites: marche ? 'marche' : (utilisable ? 'modele' : null),
      marge_bookmaker: marche?.margePct ?? null,
      advice:         utilisable ? prediction.advice : null,
      advice_en:      utilisable ? prediction.adviceEn ?? null : null,
      winner_name:    utilisable ? prediction.winnerName : null,
      winner_comment: utilisable ? prediction.winnerComment : null,
      // Le marché d'abord, le modèle en repli. Si aucun des deux ne tient, on
      // n'envoie rien : mieux vaut une section absente qu'une section fausse.
      percent: marche
        ? { home: marche.home, draw: marche.draw, away: marche.away }
        : (utilisable ? {
            home: prediction.percentHome,
            draw: prediction.percentDraw,
            away: prediction.percentAway,
          } : null),
      under_over:  utilisable ? prediction.underOver : null,
      comparisons: utilisable ? prediction.comparisons : [],
      form: { home: prediction.formHome, away: prediction.formAway },
      clean_sheet:      { home: prediction.cleanSheetHome,    away: prediction.cleanSheetAway },
      failed_to_score:  { home: prediction.failedToScoreHome, away: prediction.failedToScoreAway },
      goals_by_minute: {
        home: statsHome?.goalsForByMinute ?? null,
        away: statsAway?.goalsForByMinute ?? null,
      },
      goals_average: {
        home: statsHome?.goalsForAverage ?? null,
        away: statsAway?.goalsForAverage ?? null,
      },
      // Buts encaisses : recuperes a cote de ceux marques et jamais exposes.
      // Une attaque a 2,0 devant une defense a 0,5 ne raconte pas la meme
      // chose qu a 2,0 contre 2,0.
      goals_conceded_average: {
        home: statsHome?.goalsAgainstAverage ?? null,
        away: statsAway?.goalsAgainstAverage ?? null,
      },
      home_team: prono.match.homeTeam,
      away_team: prono.match.awayTeam,
    });
  } catch (e: any) { repondreErreur(res, e); }
};

/**
 * GET /pronostics/:id/live-odds — cotes qui suivent le match.
 *
 * Le service ne filtre jamais `/odds/live` par fixture : un seul appel couvre
 * tous les matchs en cours, et le cache de 2 minutes est partagé.
 */
export const getLiveOdds = async (req: AuthRequest, res: Response) => {
  try {
    const match = await findMatchByIdOrPronoId(req.params.id);
    if (!match) { res.status(404).json({ message: 'Match introuvable.' }); return; }
    if (match.status !== 'LIVE') {
      res.status(400).json({ message: 'Cotes en direct réservées aux matchs en cours.' });
      return;
    }

    const fixtureId = fixtureIdDe(match);
    if (!fixtureId) { res.status(404).json({ message: 'Données détaillées indisponibles pour ce match.' }); return; }

    const odds = await apiFootballInsights.getLiveOdds(fixtureId);
    if (!odds) { res.status(503).json({ message: 'Cotes en direct indisponibles.' }); return; }

    res.json({
      elapsed: odds.elapsed,
      markets: odds.markets,
      // Compatibilité anciens clients : ne pas exposer ici le choix éditorial Premium.
      opening_odd: null,
      updated_at: odds.updated_at,
      stale: odds.stale,
    });
  } catch (e: any) { repondreErreur(res, e); }
};

/**
 * GET /pronostics/:id/ratings — notes des joueurs, en direct et après le
 * match (compositions au style Sofascore, 17 octobre 2026).
 */
export const getPlayerRatings = async (req: AuthRequest, res: Response) => {
  try {
    const match = await findMatchByIdOrPronoId(req.params.id);
    if (!match) { res.status(404).json({ message: 'Match introuvable.' }); return; }
    if (match.status !== 'FINISHED' && match.status !== 'LIVE') {
      res.status(400).json({ message: 'Notes disponibles une fois le match commencé.' });
      return;
    }

    const fixtureId = fixtureIdDe(match);
    if (!fixtureId) { res.status(404).json({ message: 'Données détaillées indisponibles pour ce match.' }); return; }

    const ratings = await apiFootballInsights.getPlayerRatings(fixtureId, undefined, match.status === 'LIVE');
    if (!ratings?.length) { res.status(503).json({ message: 'Notes indisponibles.' }); return; }

    res.json({
      home_team: match.homeTeam,
      away_team: match.awayTeam,
      players:   ratings,
    });
  } catch (e: any) { repondreErreur(res, e); }
};

/**
 * GET /pronostics/top-scorers?league=PL[&type=passeurs] — un palmarès
 * individuel d'une compétition : buteurs (par défaut, ce que demandent les
 * versions de l'application antérieures au type), passeurs, cartons jaunes ou
 * rouges.
 */
export const getTopScorers = async (req: AuthRequest, res: Response) => {
  try {
    const code = (req.query.league as string) ?? '';
    const info = LEAGUE_INFO(code);
    if (!info) { res.status(400).json({ message: 'Compétition inconnue.' }); return; }
    const type = (req.query.type as string | undefined) ?? 'buteurs';
    if (!(type in CLASSEMENTS_JOUEURS)) { res.status(400).json({ message: 'Classement inconnu.' }); return; }

    // Même piège que le classement : `info.season` est un repli codé en dur,
    // pas la saison en cours. Un palmarès de buteurs figé sur l'exercice
    // précédent se lit comme une information à jour.
    const saison = (await saisonCourante(code)) ?? info.season;
    const scorers = await apiFootballInsights.getTopPlayers(type as ClassementJoueurs, info.id, saison);
    if (!scorers) { res.status(503).json({ message: 'Classement indisponible.' }); return; }
    res.json(scorers);
  } catch (e: any) { repondreErreur(res, e); }
};

/**
 * GET /pronostics/joueurs/:playerId[?saison=2026] — la fiche d'un joueur :
 * profil, statistiques de la saison par compétition, absences, transferts.
 * Ouverte aux invités, comme le reste de la donnée API-Football.
 */
export const getFicheJoueur = async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.playerId);
    if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ message: 'Joueur inconnu.' }); return; }
    const saisonDemandee = req.query.saison !== undefined ? Number(req.query.saison) : undefined;
    if (saisonDemandee !== undefined && !(Number.isInteger(saisonDemandee) && saisonDemandee >= 2010 && saisonDemandee <= 2100)) {
      res.status(400).json({ message: 'Saison invalide.' }); return;
    }
    const fiche = await fichesJoueurs.fiche(id, saisonDemandee);
    if (fiche === 'introuvable') { res.status(404).json({ message: 'Joueur introuvable.' }); return; }
    if (!fiche) { res.status(503).json({ message: 'Fiche du joueur momentanément indisponible.' }); return; }
    res.json(fiche);
  } catch (e: any) { repondreErreur(res, e); }
};

/**
 * GET /pronostics/equipes/:teamId[?league=PL] — la fiche d'une équipe : club,
 * stade, entraîneur, effectif ; et, quand la compétition est connue, le bilan
 * de la saison dans cette compétition. Ouverte aux invités.
 */
export const getFicheEquipe = async (req: AuthRequest, res: Response) => {
  try {
    const id = Number(req.params.teamId);
    if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ message: 'Équipe inconnue.' }); return; }

    const fiche = await fichesEquipes.fiche(id);
    if (fiche === 'introuvable') { res.status(404).json({ message: 'Équipe introuvable.' }); return; }
    if (!fiche) { res.status(503).json({ message: "Fiche de l'équipe momentanément indisponible." }); return; }

    // Le bilan dépend d'une compétition : sans elle (ou hors des compétitions
    // suivies), la fiche se publie sans, plutôt que de deviner.
    const code = typeof req.query.league === 'string' ? req.query.league : '';
    const info = code ? LEAGUE_INFO(code) : null;
    let saison: number | null = null;
    let stats = null;
    if (info) {
      saison = (await saisonCourante(code)) ?? info.season;
      stats = await apiFootballInsights.getTeamSeasonStats(info.id, saison, id);
    }
    res.json({ ...fiche, league: info ? code : null, season: saison, seasonStats: stats });
  } catch (e: any) { repondreErreur(res, e); }
};

/**
 * GET /pronostics/recherche?q=… — les équipes (notre base) et les joueurs
 * (API-Football, dès trois lettres) dont le nom contient le terme. Ouverte aux
 * invités, comme les fiches qu'elle ouvre.
 */
export const getRechercheEquipesJoueurs = async (req: AuthRequest, res: Response) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const [equipes, joueurs, competitions] = await Promise.all([
      rechercherEquipes(q),
      rechercherJoueurs(apiFootballService.httpClient, q),
      rechercherCompetitions(q),
    ]);
    res.json({ equipes, joueurs, competitions });
  } catch (e: any) { repondreErreur(res, e); }
};

/**
 * GET /pronostics/admin/match/:matchId/prediction — avis du modèle, côté admin.
 *
 * Sert à orienter le choix du marché dans le formulaire, à côté des cotes
 * 1xBet. C'est une aide à la décision, pas une automatisation : la publication
 * reste un geste humain.
 */
export const getAdminPrediction = async (req: AdminRequest, res: Response) => {
  try {
    const match = await prisma.match.findUnique({ where: { id: req.params.matchId } });
    if (!match) { res.status(404).json({ message: 'Match introuvable.' }); return; }

    const fixtureId = fixtureIdDe(match);
    if (!fixtureId) { res.status(404).json({ message: 'Données détaillées indisponibles pour ce match.' }); return; }

    const prediction = await apiFootballInsights.getPrediction(fixtureId);
    if (!prediction) { res.status(503).json({ message: 'Avis du modèle indisponible.' }); return; }
    res.json(prediction);
  } catch (e: any) { repondreErreur(res, e); }
};

export const getH2H = async (req: AuthRequest, res: Response) => {
  try {
    const match = await findMatchByIdOrPronoId(req.params.id);
    if (!match) { res.status(404).json({ message: 'Match introuvable.' }); return; }

    const externalId = match.externalId;
    if (!externalId) { res.status(404).json({ message: 'ID externe manquant.' }); return; }

    // Deux fournisseurs identifient les matchs différemment : football-data.org
    // par externalId direct ; API-Football retrouve les équipes via la fixture officielle.
    const h2h = match.source === 'API_FOOTBALL'
      ? await apiFootballService.getH2H(
          match.homeTeam, match.awayTeam,
          new Date(match.matchDate).toISOString().split('T')[0], 10, fixtureIdDe(match) ?? undefined,
        )
      : await fdSvc.getH2H(externalId, 10);

    if (!h2h) { res.status(503).json({ message: 'Données H2H indisponibles.' }); return; }

    // Filtrer seulement les matchs terminés + formater
    const finished = h2h.matches
      .filter(m => m.status === 'FINISHED' && m.score.fullTime.home !== null)
      .slice(0, 8)
      .map(m => ({
        date:      m.utcDate,
        home_team: m.homeTeam.shortName || m.homeTeam.name,
        away_team: m.awayTeam.shortName || m.awayTeam.name,
        home_score: m.score.fullTime.home,
        away_score: m.score.fullTime.away,
        winner:     m.score.winner, // 'HOME_TEAM' | 'AWAY_TEAM' | 'DRAW'
        league:     m.competition.name,
        // L'identifiant API-Football, pour ouvrir le détail de la rencontre
        // (GET /:id/h2h/:fixtureId, 15 novembre 2026). Les rencontres de
        // football-data.org n'en ont pas d'exploitable.
        fixture_id: match.source === 'API_FOOTBALL' ? m.id : null,
      }));

    res.json({
      aggregates:  h2h.aggregates,
      matches:     finished,
      home_team:   match.homeTeam,
      away_team:   match.awayTeam,
    });
  } catch (e: any) { repondreErreur(res, e); }
};

/**
 * GET /pronostics/:id/h2h/:fixtureId — le détail d'une confrontation passée
 * (15 novembre 2026) : score, mi-temps, faits du match, statistiques.
 *
 * Seulement une rencontre du face-à-face de ce match : l'identifiant doit
 * figurer dans la liste que sert `/:id/h2h` (en cache une heure). Une route
 * qui accepterait n'importe quel identifiant laisserait n'importe qui
 * dépenser le quota du fournisseur, rencontre après rencontre.
 *
 * Si la rencontre est dans notre base, `match_id` la désigne : l'application
 * peut ouvrir sa fiche complète.
 */
export const getConfrontation = async (req: AuthRequest, res: Response) => {
  try {
    const fixtureId = Number(req.params.fixtureId);
    if (!Number.isInteger(fixtureId) || fixtureId <= 0) { res.status(400).json({ message: 'Rencontre inconnue.' }); return; }
    const match = await findMatchByIdOrPronoId(req.params.id);
    if (!match) { res.status(404).json({ message: 'Match introuvable.' }); return; }
    if (match.source !== 'API_FOOTBALL') { res.status(404).json({ message: 'Détail indisponible pour ce match.' }); return; }

    const h2h = await apiFootballService.getH2H(
      match.homeTeam, match.awayTeam,
      new Date(match.matchDate).toISOString().split('T')[0], 10, fixtureIdDe(match) ?? undefined,
    );
    if (!h2h) { res.status(503).json({ message: 'Données H2H indisponibles.' }); return; }
    if (!h2h.matches.some(m => m.id === fixtureId && m.status === 'FINISHED')) {
      res.status(404).json({ message: 'Cette rencontre ne fait pas partie des confrontations de ce match.' }); return;
    }

    const [fixture, stats, locale] = await Promise.all([
      apiFootballService.getFixtureOfficielle(fixtureId),
      apiFootballService.getMatchStats(fixtureId, 'FINISHED'),
      prisma.match.findFirst({ where: { source: 'API_FOOTBALL', externalId: fixtureId }, select: { id: true } }),
    ]);
    if (!fixture) { res.status(503).json({ message: 'Rencontre momentanément indisponible.' }); return; }

    res.json({
      fixture_id:  fixtureId,
      match_id:    locale?.id ?? null,
      date:        fixture.fixture?.date ?? null,
      venue:       fixture.fixture?.venue?.name ?? null,
      referee:     fixture.fixture?.referee ?? null,
      league:      fixture.league?.name ?? null,
      league_logo: fixture.league?.logo ?? null,
      round:       fixture.league?.round ?? null,
      home_team:   fixture.teams?.home?.name ?? null,
      away_team:   fixture.teams?.away?.name ?? null,
      home_logo:   fixture.teams?.home?.logo ?? null,
      away_logo:   fixture.teams?.away?.logo ?? null,
      home_score:  fixture.goals?.home ?? null,
      away_score:  fixture.goals?.away ?? null,
      ht_home:     fixture.score?.halftime?.home ?? null,
      ht_away:     fixture.score?.halftime?.away ?? null,
      // Faits et statistiques, au format de `/:id/match-stats`.
      stats:       stats ?? null,
    });
  } catch (e: any) { repondreErreur(res, e); }
};

// Compositions d'équipe — uniquement disponibles côté API-Football (source unique désormais)
export const getLineups = async (req: AuthRequest, res: Response) => {
  try {
    const match = await findMatchByIdOrPronoId(req.params.id);
    if (!match) { res.status(404).json({ message: 'Match introuvable.' }); return; }

    if (match.source !== 'API_FOOTBALL') {
      res.json({ available: false, home: null, away: null });
      return;
    }

    const lineups = await apiFootballService.getLineups(
      match.homeTeam, match.awayTeam,
      new Date(match.matchDate).toISOString().split('T')[0], fixtureIdDe(match) ?? undefined,
    );

    if (!lineups) { res.status(503).json({ message: 'Compositions indisponibles.' }); return; }
    res.json(lineups);
  } catch (e: any) { repondreErreur(res, e); }
};

// Blessures / suspensions — uniquement disponibles côté API-Football
export const getInjuries = async (req: AuthRequest, res: Response) => {
  try {
    const match = await findMatchByIdOrPronoId(req.params.id);
    if (!match) { res.status(404).json({ message: 'Match introuvable.' }); return; }

    if (match.source !== 'API_FOOTBALL') { res.json([]); return; }

    const injuries = await apiFootballService.getInjuries(
      match.homeTeam, match.awayTeam,
      new Date(match.matchDate).toISOString().split('T')[0], fixtureIdDe(match) ?? undefined,
    );

    if (injuries === null) { res.status(503).json({ message: 'Blessures indisponibles.' }); return; }
    res.json(injuries);
  } catch (e: any) { repondreErreur(res, e); }
};

// Classement de la compétition et de la saison du match, tous groupes.
export const getStandings = async (req: AuthRequest, res: Response) => {
  try {
    const match = await findMatchByIdOrPronoId(req.params.id);
    if (!match) { res.status(404).json({ message: 'Match introuvable.' }); return; }

    const standings = await apiFootballService.getStandings(match.leagueCode, match.matchDate,
      match.source === 'API_FOOTBALL' ? match.externalId : undefined);
    if (standings.status === 'unavailable') { res.status(503).json({ code: 'STANDINGS_UNAVAILABLE', message: 'Classement momentanément indisponible.' }); return; }
    if (standings.status === 'unsupported') { res.status(404).json({ code: 'STANDINGS_UNSUPPORTED', message: 'Classement non couvert pour cette compétition.' }); return; }
    const rows = standings.rows;
    if (req.query?.groups === 'all') { res.json(rows); return; }
    // Older apps accept one flat table. Prefer a participating team's group;
    // new apps opt in to every group explicitly.
    const group = rows.find(r => r.isMatchTeam)?.groupId ?? rows[0]?.groupId;
    res.json(rows.filter(r => r.groupId === group));
  } catch (e: any) { repondreErreur(res, e); }
};

/**
 * GET /pronostics/classement-ligue?league=PL — le classement d'une
 * compétition, tous groupes, pour sa page dans l'application (10 novembre
 * 2026, comme les pages de ligue de Sofascore). Même service que le
 * classement d'un match, à la date du jour.
 */
export const getClassementLigue = async (req: AuthRequest, res: Response) => {
  try {
    const code = typeof req.query.league === 'string' ? req.query.league.trim() : '';
    if (!/^[A-Z0-9_]{2,12}$/.test(code)) { res.status(400).json({ message: 'Compétition inconnue.' }); return; }
    // Une compétition que le serveur suit, ou dont il a des matchs : sans
    // cette garde, une suite de codes `AF_<id>` inventés coûterait chacune
    // des appels au fournisseur.
    const connue = LEAGUE_INFO(code)
      || await prisma.match.findFirst({ where: { leagueCode: code }, select: { id: true } });
    if (!connue) { res.status(404).json({ code: 'STANDINGS_UNSUPPORTED', message: 'Classement non couvert pour cette compétition.' }); return; }
    const standings = await apiFootballService.getStandings(code, new Date());
    if (standings.status === 'unavailable') { res.status(503).json({ code: 'STANDINGS_UNAVAILABLE', message: 'Classement momentanément indisponible.' }); return; }
    if (standings.status === 'unsupported') { res.status(404).json({ code: 'STANDINGS_UNSUPPORTED', message: 'Classement non couvert pour cette compétition.' }); return; }
    res.json(standings.rows);
  } catch (e: any) { repondreErreur(res, e); }
};

/**
 * GET /pronostics/:id/forme-recente — les cinq derniers matchs terminés de
 * chaque équipe. Ouvert aux invités : c'est de la donnée football, pas le
 * produit vendu.
 */
/**
 * GET /pronostics/:id/articles — l'avant-match et le résumé du match
 * (26 octobre 2026), au format des actualités : la fiche les montre.
 */
export const getArticlesDuMatch = async (req: AuthRequest, res: Response) => {
  try {
    res.json(await articlesDuMatch(req.params.id));
  } catch (e: any) { repondreErreur(res, e); }
};

/**
 * GET /pronostics/:id/votes — « Qui va gagner ? » : la répartition des votes
 * des fans, et celui du compte s'il est connecté (votes_match.service.ts).
 */
export const getVotes = async (req: AuthRequest, res: Response) => {
  try {
    const r = await resumeVotes(req.params.id, req.userId);
    if (!r) { res.status(404).json({ message: 'Match introuvable.' }); return; }
    res.json(r);
  } catch (e: any) { repondreErreur(res, e); }
};

/** POST /pronostics/:id/vote { choix: '1' | 'N' | '2' } — jusqu'au coup d'envoi. */
export const postVote = async (req: AuthRequest, res: Response) => {
  try {
    res.json(await voter(req.params.id, req.userId!, req.body?.choix));
  } catch (e: any) { repondreErreur(res, e, 422); }
};

/** GET /pronostics/:id/joueur-du-match — le vote des fans pour le joueur du match. */
export const getJoueurDuMatch = async (req: AuthRequest, res: Response) => {
  try {
    const r = await resumeJoueurDuMatch(req.params.id, req.userId);
    if (!r) { res.status(404).json({ message: 'Match introuvable.' }); return; }
    res.json(r);
  } catch (e: any) { repondreErreur(res, e); }
};

/** POST /pronostics/:id/joueur-du-match { joueur_id } — de la 80e minute au lendemain. */
export const postJoueurDuMatch = async (req: AuthRequest, res: Response) => {
  try {
    res.json(await voterJoueur(req.params.id, req.userId!, req.body?.joueur_id));
  } catch (e: any) { repondreErreur(res, e, 422); }
};

export const getFormeRecente = async (req: AuthRequest, res: Response) => {
  try {
    const match = await findMatchByIdOrPronoId(req.params.id);
    if (!match) { res.status(404).json({ message: 'Match introuvable.' }); return; }
    const fixtureId = fixtureIdDe(match);
    if (!fixtureId) { res.status(404).json({ code: 'FORME_UNSUPPORTED', message: 'Forme récente indisponible pour ce match.' }); return; }
    const forme = await apiFootballService.getFormeRecente(fixtureId);
    if (!forme) { res.status(503).json({ code: 'FORME_UNAVAILABLE', message: 'Forme récente momentanément indisponible.' }); return; }
    res.json(forme);
  } catch (e: any) { repondreErreur(res, e); }
};

/**
 * GET /pronostics/:id/evolution-classement — les positions des deux équipes
 * après chaque journée de la saison (7 novembre 2026). 404 pour une coupe ou
 * un match hors championnat : la fiche n'affiche alors rien.
 */
export const getEvolutionClassement = async (req: AuthRequest, res: Response) => {
  try {
    const match = await findMatchByIdOrPronoId(req.params.id);
    if (!match) { res.status(404).json({ message: 'Match introuvable.' }); return; }
    const fixtureId = fixtureIdDe(match);
    const evolution = fixtureId ? await apiFootballService.getEvolutionClassement(fixtureId) : null;
    if (!evolution) { res.status(404).json({ code: 'EVOLUTION_INDISPONIBLE', message: 'Évolution du classement indisponible pour ce match.' }); return; }
    res.json(evolution);
  } catch (e: any) { repondreErreur(res, e); }
};

/**
 * GET /pronostics/:id/cotes — tous les marchés cotés du match, avant le coup
 * d'envoi : ce que Sofascore et 1xBet montrent, et que la fiche réduisait au
 * 1X2. Sans le nom du bookmaker : l'application des boutiques n'en cite
 * aucun. Les valeurs restent brutes (anglais du fournisseur) ; l'application
 * les traduit par le catalogue partagé.
 */
export const getCotes = async (req: AuthRequest, res: Response) => {
  try {
    const match = await findMatchByIdOrPronoId(req.params.id);
    if (!match) { res.status(404).json({ message: 'Match introuvable.' }); return; }
    if (match.status !== 'SCHEDULED') { res.status(404).json({ code: 'COTES_FERMEES', message: 'Cotes disponibles avant le coup d\'envoi seulement.' }); return; }
    const fixtureId = fixtureIdDe(match);
    if (!fixtureId) { res.status(404).json({ code: 'COTES_UNSUPPORTED', message: 'Cotes indisponibles pour ce match.' }); return; }
    const odds = await apiFootballService.getOdds1xBet(match.homeTeam, match.awayTeam,
      match.matchDate.toISOString().slice(0, 10), fixtureId);
    if (!odds) { res.status(503).json({ code: 'COTES_UNAVAILABLE', message: 'Cotes momentanément indisponibles.' }); return; }
    res.json({ markets: odds.markets.map(m => ({ name: m.name, values: m.values.map(v => ({ value: v.value, odd: v.odd })) })) });
  } catch (e: any) { repondreErreur(res, e); }
};

// Analyse statistique d'un pronostic : probabilité calculée à partir de la
// cote et de la forme, plus une explication du calcul. Aucun modèle génératif
// n'est appelé (cf. ai_prediction.service.ts).
export const getAiAnalysis = async (req: AuthRequest, res: Response) => {
  try {
    const result = await analyzePronostic(req.params.id);
    // La version iPhone n'affiche aucune cote (`sansPariProvider`).
    res.json(req.query.sans_cotes === '1'
      ? { ...result, explanation: explicationSansCotes(result.explanation) }
      : result);
  } catch (e: any) {
    if (e.message === 'Pronostic not found') { res.status(404).json({ message: 'Pronostic introuvable.' }); return; }
    repondreErreur(res, e);
  }
};

// Récupérer un match depuis la base de données (pour le formulaire d'édition)
/** Un pronostic au format du formulaire du panneau (snake_case). */
function pronosticPourPanneau(p: Awaited<ReturnType<typeof prisma.pronostic.findUnique>> & {}) {
  return {
    id:                p.id,
    principal:         !!p.principalMatchId,
    prediction_type:   p.predictionType,
    prediction_label:  p.predictionLabel,
    prediction_label_en:  p.predictionLabelEn ?? null,
    market_name:       p.marketName,
    market_value:      p.marketValue,
    odds_home:         p.oddsHome,
    odds_draw:         p.oddsDraw,
    odds_away:         p.oddsAway,
    odds_recommended:  p.oddsRecommended,
    confidence_score:  p.confidenceScore,
    confidence_pct:  pourcentageConfiance(p),
    analyst_note:      p.analystNote,
    analyst_note_en:      p.analystNoteEn ?? null,
    is_premium:        p.isPremium,
    is_published:      p.isPublished,
    result:            p.result,
    createdAt:         p.createdAt,
    updatedAt:         p.updatedAt,
    publishedAt:       p.publishedAt,
    publicationRecordedAt: p.publicationRecordedAt,
  };
}

/**
 * GET /pronostics/admin/match/:matchId — le match et le pronostic à éditer.
 *
 * Plusieurs pronostics par match (23 novembre 2026) : `?prono=<id>` désigne
 * celui à éditer, `?nouveau=1` demande un formulaire vierge ; sans l'un ni
 * l'autre, le principal. `pronostics` les liste tous, le principal d'abord.
 */
export const getMatchFromDB = async (req: AdminRequest, res: Response) => {
  try {
    const match = await prisma.match.findUnique({
      where:   { id: req.params.matchId },
      include: { pronostic: true },
    });
    if (!match) { res.status(404).json({ message: 'Match introuvable.' }); return; }
    const tous = await svc.pronosticsDuMatch(match.id);
    const vise = typeof req.query.prono === 'string' ? tous.find(x => x.id === req.query.prono) : undefined;
    const p = req.query.nouveau === '1' ? null : (vise ?? match.pronostic);
    res.json({
      ...match,
      has_pronostic: !!match.pronostic,
      is_published:  p?.isPublished ?? false,
      // Le formulaire admin (pronostic_form.ejs) attend du snake_case — Prisma
      // renvoie du camelCase par défaut, d'où ce remappage explicite.
      pronostic: p ? pronosticPourPanneau(p) : null,
      pronostics: tous.map(pronosticPourPanneau),
    });
  } catch (e: any) { repondreErreur(res, e); }
};

// GET /pronostics/:id/match-stats — statistiques et événements, en direct ou terminés
export const getMatchStats = async (req: AuthRequest, res: Response) => {
  try {
    const match = await findMatchByIdOrPronoId(req.params.id);
    if (!match) { res.status(404).json({ message: 'Match introuvable.' }); return; }
    const fixtureId = fixtureIdDe(match);
    if (!fixtureId) { res.status(404).json({ message: 'Données détaillées indisponibles pour ce match.' }); return; }
    if (!['LIVE', 'FINISHED'].includes(match.status)) {
      res.status(400).json({ message: 'Statistiques disponibles à partir du coup d’envoi.' }); return;
    }
    const stats = await apiFootballService.getMatchStats(fixtureId, match.status);
    if (!stats) { res.status(503).json({ message: 'Statistiques momentanément indisponibles.' }); return; }
    res.json(stats);
  } catch (e: any) { repondreErreur(res, e); }
};

// GET /pronostics/:id/match-info — public, including fixtures without a prediction.
export const getMatchInfo = async (req: AuthRequest, res: Response) => {
  try {
    const match = await findMatchByIdOrPronoId(req.params.id);
    if (!match) { res.status(404).json({ message: 'Match introuvable.' }); return; }
    const id = fixtureIdDe(match);
    if (!id) { res.status(404).json({ message: 'Informations non fournies pour ce match.' }); return; }
    const info = await apiFootballService.getMatchInfo(id, match.status, match.matchDate);
    if (!info) { res.status(503).json({ message: 'Informations du match momentanément indisponibles.' }); return; }
    res.json(info);
  } catch (e: any) { repondreErreur(res, e); }
};
