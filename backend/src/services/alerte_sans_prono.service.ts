import { prisma } from '../lib/prisma';
import logger from '../utils/logger';
import { envoyerAlerteAdmin } from './email.service';

/**
 * Demain, un membre sans abonnement ne verra aucun pronostic (26 décembre 2026).
 *
 * Du 11 au 25 décembre, six jours de match sur quinze n'avaient aucun
 * pronostic gratuit, dont trois de suite. Le panneau le disait bien, mais à
 * qui l'ouvrait, et pour le jour même : trop tard pour y remédier.
 *
 * ── Quand elle part ───────────────────────────────────────────────────────
 *
 * Le soir, à partir de 18 h (UTC, l'heure de Ouagadougou), une seule fois par
 * lendemain. Un pronostic gratuit publié ou programmé suffit à la faire
 * taire ; un brouillon non, mais le courriel dit qu'il existe.
 *
 * Rien quand la base ne connaît aucun match pour le lendemain : personne ne
 * pourrait y répondre.
 */
export const HEURE_DEBUT = 18;
const HEURE_FIN = 23;
export const INTERVALLE_CONTROLE_MS = 30 * 60_000;

/** La ligne de `app_settings` qui retient le dernier lendemain signalé. */
export const CLE_DERNIERE_ALERTE = '_alerte_sans_prono';

export interface Lendemain {
  /** AAAA-MM-JJ. */
  jour:        string;
  gratuits:    number;
  /** Gratuits en brouillon dont la publication est programmée. */
  programmes:  number;
  premium:     number;
  /** Brouillons que rien ne publiera, gratuits ou Premium. */
  brouillons:  number;
  /** Les matchs que l'application affichera, par compétition. */
  affiches:    { ligue: string; matchs: number }[];
  /** Tous les matchs connus, compétitions masquées comprises. */
  matchs:      number;
}

export async function lireLendemain(maintenant = new Date()): Promise<Lendemain> {
  const debut = new Date(Date.UTC(maintenant.getUTCFullYear(), maintenant.getUTCMonth(), maintenant.getUTCDate() + 1));
  const fin   = new Date(debut.getTime() + 24 * 3600_000);
  const aVenir = { matchDate: { gte: debut, lt: fin }, status: 'SCHEDULED' as const };

  const [pronostics, visibles, matchs] = await Promise.all([
    prisma.pronostic.findMany({ where: { match: aVenir }, select: { id: true, isPublished: true, isPremium: true } }),
    prisma.leagueVisibility.findMany({ where: { isVisible: true }, select: { leagueCode: true } }),
    prisma.match.count({ where: aVenir }),
  ]);
  const enBrouillon = pronostics.filter((p) => !p.isPublished);
  const [prevues, parLigue] = await Promise.all([
    enBrouillon.length
      ? prisma.programmation.findMany({
          where:  { type: 'publication_pronostic', statut: 'prevue', pronosticId: { in: enBrouillon.map((p) => p.id) } },
          select: { pronosticId: true },
        })
      : [],
    prisma.match.groupBy({
      by:     ['league'],
      where:  { ...aVenir, OR: [{ leagueCode: { in: visibles.map((v) => v.leagueCode) } }, { hasPublishedPronostic: true }] },
      _count: { _all: true },
    }),
  ]);
  const programmes = new Set(prevues.map((p) => p.pronosticId));

  return {
    jour:       debut.toISOString().slice(0, 10),
    gratuits:   pronostics.filter((p) => p.isPublished && !p.isPremium).length,
    programmes: enBrouillon.filter((p) => programmes.has(p.id) && !p.isPremium).length,
    premium:    pronostics.filter((p) => p.isPremium && (p.isPublished || programmes.has(p.id))).length,
    brouillons: enBrouillon.filter((p) => !programmes.has(p.id)).length,
    affiches:   parLigue
      .map((l) => ({ ligue: l.league, matchs: l._count._all }))
      .sort((a, b) => b.matchs - a.matchs || a.ligue.localeCompare(b.ligue)),
    matchs,
  };
}

/** « dimanche 27 décembre ». */
export const jourEnToutesLettres = (jour: string) =>
  new Date(`${jour}T12:00:00Z`).toLocaleDateString('fr-FR', {
    timeZone: 'Africa/Ouagadougou', weekday: 'long', day: 'numeric', month: 'long',
  });

const LIGUES_CITEES = 6;

/** Le corps du courriel. Séparé pour être lisible dans un banc. */
export function corpsAlerte(l: Lendemain): string {
  const total = l.affiches.reduce((n, a) => n + a.matchs, 0);
  const reste = l.affiches.length - LIGUES_CITEES;
  const lignes = [
    `Demain, ${jourEnToutesLettres(l.jour)}, aucun pronostic gratuit n'est publié ni programmé.`,
    'Les membres sans abonnement ne verront aucun pronostic pour ce jour.',
    '',
    `Pronostics Premium pour demain : ${l.premium || 'aucun'}.`,
  ];
  if (l.brouillons > 0) {
    lignes.push(l.brouillons === 1
      ? 'Un brouillon attend d\'être publié ou programmé.'
      : `${l.brouillons} brouillons attendent d'être publiés ou programmés.`);
  }
  lignes.push('');
  if (total > 0) {
    lignes.push(`Matchs affichés dans l'application : ${total}`,
      ...l.affiches.slice(0, LIGUES_CITEES).map((a) => `  · ${a.ligue} : ${a.matchs}`),
      ...(reste > 0 ? [`  · et ${reste} ${reste > 1 ? 'autres compétitions' : 'autre compétition'}`] : []));
  } else {
    lignes.push('Aucun match dans les compétitions affichées par l\'application.',
      `Matchs dans les autres compétitions : ${l.matchs}. Un match pronostiqué s'affiche, même d'une compétition masquée.`);
  }
  lignes.push('', `Publier ou programmer : https://pronowin.space/admin/pronostics?date=${l.jour}`);
  return lignes.join('\n');
}

/**
 * Contrôle, et alerte s'il y a lieu. Appelée toutes les demi-heures : le
 * lendemain signalé est retenu en base, un redémarrage ne le signale pas deux
 * fois. Il n'est retenu qu'une fois le courriel parti : un envoi manqué se
 * retente au passage suivant.
 */
export async function signalerLendemainSansProno(
  maintenant = new Date(),
): Promise<{ alerteEnvoyee: boolean; raison: string }> {
  const heure = maintenant.getUTCHours();
  if (heure < HEURE_DEBUT || heure >= HEURE_FIN) return { alerteEnvoyee: false, raison: 'hors créneau' };

  const l = await lireLendemain(maintenant);
  if (l.gratuits + l.programmes > 0) {
    return { alerteEnvoyee: false, raison: `${l.gratuits + l.programmes} gratuit(s) prêt(s) pour demain` };
  }
  if (l.matchs === 0) return { alerteEnvoyee: false, raison: 'aucun match connu demain' };

  const deja = await prisma.appSetting.findUnique({ where: { key: CLE_DERNIERE_ALERTE } });
  if (deja?.value === l.jour) return { alerteEnvoyee: false, raison: 'déjà signalé' };

  const envoyee = await envoyerAlerteAdmin(
    `PronoWin — aucun pronostic gratuit demain (${jourEnToutesLettres(l.jour)})`, corpsAlerte(l));
  if (!envoyee) {
    logger.warn(`[SansProno] ${l.jour} sans pronostic gratuit — alerte NON envoyée`);
    return { alerteEnvoyee: false, raison: 'courriel non envoyé' };
  }
  await prisma.appSetting.upsert({
    where:  { key: CLE_DERNIERE_ALERTE },
    update: { value: l.jour, updatedBy: 'pronowin-taches' },
    create: { key: CLE_DERNIERE_ALERTE, value: l.jour, updatedBy: 'pronowin-taches' },
  });
  return { alerteEnvoyee: true, raison: `${l.jour} signalé` };
}
