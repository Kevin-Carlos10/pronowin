import { Response } from 'express';
import { AuthRequest } from '../middleware/auth.middleware';

import { prisma } from '../lib/prisma';
import { estVerrouille } from '../services/verrou_pronostic';
import { repondreErreur } from '../utils/erreurs';
import { pourcentageConfiance } from '../utils/confiance';
import { choisirAlertes, enregistrerSuivis, lireAlertes, lireSuivis } from '../services/suiveurs_match';

export const getFavorites = async (req: AuthRequest, res: Response) => {
  try {
    const [favs, user] = await Promise.all([
      prisma.userFavoriteMatch.findMany({
        where:   { userId: req.userId! },
        include: { match: { include: { pronostic: true } } },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.user.findUnique({
        where:  { id: req.userId! },
        select: { subscriptionPlan: true, subscriptionExpiresAt: true },
      }),
    ]);

    // Cet endpoint ne lisait pas l'abonnement de l'appelant. Il renvoyait
    // `prediction_label`, `confidence_score`, `analyst_note` et
    // `ai_probability` pour n'importe quel match mis en favori, tout en
    // annonçant `is_premium: true` à côté — le serveur déclarait le contenu
    // payant puis le livrait.
    //
    // Le paywall ne tenait donc que par le client : il suffisait de mettre un
    // match VIP en favori et de lire la réponse HTTP. `estVerrouille` existait
    // déjà et était appliquée ailleurs ; elle avait été oubliée ici.
    const userIsPremium = user?.subscriptionPlan === 'premium' &&
      (!user.subscriptionExpiresAt || user.subscriptionExpiresAt > new Date());
    const result = favs.map(f => {
      const p = f.match.pronostic;
      const rawStatus = f.match.status.toLowerCase();
      const status = rawStatus === 'live' ? 'live'
                   : rawStatus === 'finished' ? 'finished'
                   : 'upcoming';
      const locked = estVerrouille(p?.isPremium ?? false, userIsPremium);

      return {
        // Identifiants — `id` sert à la navigation vers le détail (le
        // backend résout aussi bien un id de pronostic que de match), tandis
        // que `match_id` est nécessaire pour l'action de retrait des favoris
        // (endpoint strict sur l'id du match).
        id:               p?.id ?? f.matchId,
        match_id:         f.matchId,
        // Match
        league:           f.match.league,
        league_country:   f.match.leagueCode ?? '',
        home_team:        f.match.homeTeam,
        away_team:        f.match.awayTeam,
        home_team_logo:   f.match.homeTeamLogo ?? null,
        away_team_logo:   f.match.awayTeamLogo ?? null,
        match_date:       f.match.matchDate,
        status,
        home_score:       f.match.homeScore ?? null,
        away_score:       f.match.awayScore ?? null,
        // Minute de jeu, null hors direct (vignette « Matchs suivis »).
        elapsed:          status === 'live' ? f.match.elapsedMinutes ?? null : null,
        phase:            status === 'live' ? f.match.phase ?? null : null,
        has_pronostic:    p !== null,
        // Pronostic (valeurs par défaut si pas de prono)
        prediction_type:  locked ? null : (p?.predictionType  ?? 'win1'),
        prediction_label_en: locked ? null : (p?.predictionLabelEn ?? null),
        prediction_label: locked ? null : (p?.predictionLabel ?? ''),
        odds_recommended: locked ? null : (p?.oddsRecommended ?? 0),
        odds_home:        p?.oddsHome        ?? 0,
        odds_draw:        p?.oddsDraw        ?? 0,
        odds_away:        p?.oddsAway        ?? 0,
        confidence_score: locked ? null : (p?.confidenceScore ?? 1),
        confidence_pct: locked || !p ? null : pourcentageConfiance(p),
        locked,
        is_premium:       p?.isPremium       ?? false,
        analyst_note_en: locked ? null : (p?.analystNoteEn ?? null),
        analyst_note:     locked ? null : (p?.analystNote ?? null),
        home_form_points: f.match.homeFormPoints ?? 0,
        away_form_points: f.match.awayFormPoints ?? 0,
        ai_probability:   locked ? null : (p?.aiProbability ?? null),
        ai_explanation:   p?.aiExplanation   ?? null,
      };
    });
    res.json(result);
  } catch (e: any) {
    repondreErreur(res, e);
  }
};

/**
 * Le paramètre reçu est tantôt un id de match, tantôt un id de pronostic :
 * la liste de l'Accueil sérialise `id: pronostic.id` alors que la liste des
 * matchs sérialise `id: match.id`, et la page détail relaie l'un ou l'autre.
 * Sans cette résolution, le bouton favori de la page détail échouait en 404
 * lorsqu'on y arrivait depuis l'Accueil.
 */
async function resolveMatchId(idOrPronosticId: string): Promise<string | null> {
  const match = await prisma.match.findUnique({
    where: { id: idOrPronosticId }, select: { id: true },
  });
  if (match) return match.id;

  const prono = await prisma.pronostic.findUnique({
    where: { id: idOrPronosticId }, select: { matchId: true },
  });
  return prono?.matchId ?? null;
}

export const addFavorite = async (req: AuthRequest, res: Response) => {
  try {
    const matchId = await resolveMatchId(req.params.id);
    if (!matchId) { res.status(404).json({ message: 'Match introuvable.' }); return; }

    await prisma.userFavoriteMatch.upsert({
      where:  { userId_matchId: { userId: req.userId!, matchId } },
      create: { userId: req.userId!, matchId },
      update: {},
    });
    res.json({ success: true });
  } catch (e: any) {
    repondreErreur(res, e);
  }
};

export const removeFavorite = async (req: AuthRequest, res: Response) => {
  try {
    // Symétrique de addFavorite : sans résolution, retirer un favori depuis
    // l'Accueil ne supprimait rien (deleteMany sur un id inexistant, silencieux).
    const matchId = await resolveMatchId(req.params.id);
    await prisma.userFavoriteMatch.deleteMany({
      where: { userId: req.userId!, matchId: matchId ?? req.params.id },
    });
    res.json({ success: true });
  } catch (e: any) {
    repondreErreur(res, e);
  }
};

/**
 * GET /favorites/:id/alertes — le match est-il suivi, et quelles alertes
 * sont gardées (27 octobre 2026). Toutes, pour un match pas encore suivi.
 */
export const getAlertes = async (req: AuthRequest, res: Response) => {
  try {
    res.json(await lireAlertes(req.userId!, req.params.id));
  } catch (e: any) { repondreErreur(res, e); }
};

/** PUT /favorites/:id/alertes { alertes: [...] } — suit le match s'il ne l'était pas. */
export const putAlertes = async (req: AuthRequest, res: Response) => {
  try {
    res.json(await choisirAlertes(req.userId!, req.params.id, req.body?.alertes));
  } catch (e: any) { repondreErreur(res, e, 422); }
};

/**
 * GET /favorites/suivis — les équipes et ligues suivies (15 novembre 2026).
 * Elles ne vivaient que sur le téléphone ; le serveur les connaît pour
 * annoncer leurs matchs.
 */
export const getSuivis = async (req: AuthRequest, res: Response) => {
  try {
    res.json(await lireSuivis(req.userId!));
  } catch (e: any) {
    repondreErreur(res, e);
  }
};

/** PUT /favorites/suivis — `{ ligues?: string[], equipes?: [{ id, nom, logo?, competition? }] }`. */
export const putSuivis = async (req: AuthRequest, res: Response) => {
  try {
    res.json(await enregistrerSuivis(req.userId!, req.body));
  } catch (e: any) {
    repondreErreur(res, e);
  }
};
