/**
 * Alertes de but pour les matchs suivis (18 octobre 2026).
 *
 * Le favori ou le pari sur un match donnait le coup d'envoi et la fin, rien
 * entre les deux. Chaque but est désormais annoncé — une fois, avec le
 * buteur quand il est sûr, et jamais en salve au redémarrage du serveur.
 */
import { messageDeBut, releverScores, _oublierScoresDuDirect } from '../services/alertes_direct';
import type { AFFixture } from '../services/api_football.service';
import { viderAnnonces } from '../services/annonces_groupees';

const T0 = Date.UTC(2026, 9, 18, 15, 0, 0);

function rencontre(id: number, dom: number, ext: number, o: {
  elapsed?: number; extra?: number | null; statut?: string; buts?: Array<[number, string, string, number?]>;
} = {}): AFFixture {
  return {
    fixture: { id, date: '2026-10-18T14:00:00+00:00', status: { short: o.statut ?? '1H', elapsed: o.elapsed ?? 24, extra: o.extra ?? null } },
    league: { id: 39, name: 'Premier League', logo: null },
    teams: { home: { id: 42, name: 'Arsenal', logo: null }, away: { id: 49, name: 'Chelsea', logo: null } },
    goals: { home: dom, away: ext },
    // [minute, équipe (42 ou 49), détail, temps additionnel]
    events: (o.buts ?? []).map(([minute, equipe, detail, extra]) => ({
      time: { elapsed: minute, extra: extra ?? null }, team: { id: equipe === 'dom' ? 42 : 49 },
      player: { name: detail === 'Own Goal' ? 'R. James' : equipe === 'dom' ? 'B. Saka' : 'C. Palmer' },
      type: 'Goal', detail,
    })),
  };
}
const equipes = { dom: 'Arsenal', ext: 'Chelsea' };

describe('le texte de l\'alerte', () => {
  it('un but, buteur et minute de l\'événement', () => {
    const f = rencontre(1, 1, 0, { buts: [[23, 'dom', 'Normal Goal']] });
    expect(messageDeBut(f, { dom: 0, ext: 0 }, equipes, 'fr'))
      .toEqual({ title: 'But pour Arsenal !', body: 'Arsenal 1-0 Chelsea · B. Saka 23\'' });
    expect(messageDeBut(f, { dom: 0, ext: 0 }, equipes, 'en'))
      .toEqual({ title: 'Goal for Arsenal!', body: 'Arsenal 1-0 Chelsea · B. Saka 23\'' });
  });

  it('événements en retard sur le score : pas de buteur (ce serait le précédent), la minute du jeu', () => {
    const f = rencontre(1, 2, 0, { elapsed: 61, buts: [[23, 'dom', 'Normal Goal']] });
    expect(messageDeBut(f, { dom: 1, ext: 0 }, equipes, 'fr')?.body).toBe('Arsenal 2-0 Chelsea · 61\'');
  });

  it('penalty et temps additionnel', () => {
    const f = rencontre(1, 1, 1, { elapsed: 90, extra: 4, buts: [[23, 'dom', 'Normal Goal'], [90, 'ext', 'Penalty', 3]] });
    expect(messageDeBut(f, { dom: 1, ext: 0 }, equipes, 'fr'))
      .toEqual({ title: 'But pour Chelsea !', body: 'Arsenal 1-1 Chelsea · C. Palmer (pen.) 90+3\'' });
  });

  it('but contre son camp : l\'équipe qui en profite, sans nom de joueur', () => {
    const f = rencontre(1, 0, 1, { elapsed: 12, buts: [[11, 'dom', 'Own Goal']] });
    expect(messageDeBut(f, { dom: 0, ext: 0 }, equipes, 'fr'))
      .toEqual({ title: 'But pour Chelsea !', body: 'Arsenal 0-1 Chelsea · 12\'' });
  });

  it('un penalty manqué ne compte pas comme un but listé', () => {
    const f = rencontre(1, 1, 0, { buts: [[10, 'ext', 'Missed Penalty'], [23, 'dom', 'Normal Goal']] });
    expect(messageDeBut(f, { dom: 0, ext: 0 }, equipes, 'fr')?.body).toBe('Arsenal 1-0 Chelsea · B. Saka 23\'');
  });

  it('score qui baisse : but annulé', () => {
    const f = rencontre(1, 1, 0, { elapsed: 67 });
    expect(messageDeBut(f, { dom: 1, ext: 1 }, equipes, 'fr'))
      .toEqual({ title: 'But annulé pour Chelsea', body: 'Arsenal 1-0 Chelsea · 67\'' });
    expect(messageDeBut(f, { dom: 1, ext: 1 }, equipes, 'en')?.title).toBe('Goal disallowed for Chelsea');
  });

  it('les deux camps à la fois : score mis à jour', () => {
    const f = rencontre(1, 1, 1, { elapsed: 30 });
    expect(messageDeBut(f, { dom: 0, ext: 0 }, equipes, 'fr'))
      .toEqual({ title: 'Score mis à jour', body: 'Arsenal 1-1 Chelsea · 30\'' });
  });

  it('sélections nationales : le nom du pays dans la langue de l\'appareil', () => {
    const f = rencontre(1, 1, 0, { elapsed: 5 });
    const pays = { dom: 'Belgium', ext: 'Germany' };
    expect(messageDeBut(f, { dom: 0, ext: 0 }, pays, 'fr')?.title).toBe('But pour Belgique !');
    expect(messageDeBut(f, { dom: 0, ext: 0 }, pays, 'en')?.title).toBe('Goal for Belgium!');
  });

  it('score inchangé : pas d\'alerte', () => {
    expect(messageDeBut(rencontre(1, 1, 0), { dom: 1, ext: 0 }, equipes, 'fr')).toBeNull();
  });
});

describe('le relevé des scores du direct', () => {
  beforeEach(() => _oublierScoresDuDirect());

  it('premier relevé : référence, aucun but annoncé', () => {
    expect(releverScores([rencontre(1, 2, 1)], T0).size).toBe(0);
  });

  it('un changement est rendu une fois, avec le score d\'avant', () => {
    releverScores([rencontre(1, 0, 0)], T0);
    const c = releverScores([rencontre(1, 1, 0)], T0 + 15_000);
    expect([...c.keys()]).toEqual([1]);
    expect(c.get(1)!.avant).toEqual({ dom: 0, ext: 0 });
    expect(releverScores([rencontre(1, 1, 0)], T0 + 30_000).size).toBe(0);
  });

  it('un match qui sort un instant du direct garde son score ; oublié après 15 minutes', () => {
    releverScores([rencontre(1, 0, 0)], T0);
    releverScores([], T0 + 60_000);
    expect(releverScores([rencontre(1, 1, 0)], T0 + 120_000).size).toBe(1);
    releverScores([], T0 + 20 * 60_000);
    expect(releverScores([rencontre(1, 2, 0)], T0 + 21 * 60_000).size).toBe(0);
  });

  it('score absent : ignoré', () => {
    releverScores([rencontre(1, 0, 0)], T0);
    const sansScore = { ...rencontre(1, 0, 0), goals: { home: null, away: null } };
    expect(releverScores([sansScore], T0 + 15_000).size).toBe(0);
  });
});

describe('dans la synchronisation des scores', () => {
  // Chargés ici : le service des pronostics tire la base, simulée ci-dessous.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { prisma } = require('../lib/prisma');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { apiFootballService } = require('../services/api_football.service');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { NotificationService } = require('../services/notification.service');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { PronosticsService, _oublierDirectPrecedent } = require('../services/pronostics.service');

  let envois: Array<{ userId: string; title: string; body: string; titleEn?: string; data: any; imageUrl?: string }>;
  /** Le match tel qu'en base, modifiable entre deux cycles (la liste des matchs y écrit aussi). */
  let enBase: any;

  beforeEach(() => {
    _oublierDirectPrecedent();
    envois = [];
    enBase = { id: 'm1', externalId: 1, status: 'LIVE', homeTeam: 'Arsenal', awayTeam: 'Chelsea',
      homeScore: 0, awayScore: 0, homeScoreHT: null, awayScoreHT: null, elapsedMinutes: 20,
      matchDate: new Date('2026-10-18T14:00:00+00:00') };
    jest.spyOn(NotificationService.prototype, 'sendToUser').mockImplementation(async (...a: any[]) => {
      envois.push({ userId: a[0], ...a[1] }); return { success: true };
    });
    jest.spyOn(prisma.match, 'findMany').mockResolvedValue([]);
    jest.spyOn(prisma.match, 'findUnique').mockImplementation(async () => ({ ...enBase }));
    jest.spyOn(prisma.match, 'update').mockImplementation(async ({ data }: any) => {
      enBase = { ...enBase, ...data, elapsedMinutes: data.elapsedMinutes ?? enBase.elapsedMinutes }; return enBase;
    });
    jest.spyOn(prisma.pronostic, 'findMany').mockResolvedValue([]);
    jest.spyOn(prisma.pronostic, 'findUnique').mockResolvedValue({ id: 'p1' });
    jest.spyOn(prisma.userFavoriteMatch, 'findMany').mockResolvedValue([{ userId: 'u1' }, { userId: 'u2' }]);
    // u2 suit aussi le pronostic dans sa bankroll : une seule alerte.
    jest.spyOn(prisma.bankrollBet, 'findMany').mockResolvedValue([{ bankroll: { userId: 'u2' } }, { bankroll: { userId: 'u3' } }]);
    jest.spyOn(prisma.userEquipeSuivie, 'findMany').mockResolvedValue([]);
    jest.spyOn(prisma.userLigueSuivie, 'findMany').mockResolvedValue([]);
  });
  afterEach(() => jest.restoreAllMocks());

  async function cycle(direct: AFFixture[]) {
    jest.spyOn(apiFootballService, 'getLiveFixtures').mockResolvedValue(direct);
    jest.spyOn(apiFootballService, 'getAllLiveAndRecentFixtures').mockResolvedValue(direct);
    await new PronosticsService().syncMatchScores();
  }
  const buts = () => envois.filter(e => e.data.type === 'match');

  it('un but : une alerte par suiveur (favori ou pari), lien vers le pronostic', async () => {
    await cycle([rencontre(1, 0, 0, { elapsed: 20 })]);
    expect(envois).toEqual([]);
    await cycle([rencontre(1, 1, 0, { elapsed: 24, buts: [[23, 'dom', 'Normal Goal']] })]);
    expect(buts().map(e => e.userId).sort()).toEqual(['u1', 'u2', 'u3']);
    expect(buts()[0]).toMatchObject({
      title: 'But pour Arsenal !', body: 'Arsenal 1-0 Chelsea · B. Saka 23\'', titleEn: 'Goal for Arsenal!',
      data: { type: 'match', deep_link: '/pronostics/p1', match_id: 'm1' },
    });
    // Cycle suivant, même score : rien de plus.
    await cycle([rencontre(1, 1, 0, { elapsed: 25, buts: [[23, 'dom', 'Normal Goal']] })]);
    expect(buts()).toHaveLength(3);
  });

  it("le logo de l'équipe qui marque accompagne l'alerte (10 novembre 2026)", async () => {
    enBase = { ...enBase, homeTeamLogo: 'https://media.api-sports.io/football/teams/42.png',
      awayTeamLogo: 'https://media.api-sports.io/football/teams/49.png' };
    await cycle([rencontre(1, 0, 0, { elapsed: 20 })]);
    await cycle([rencontre(1, 0, 1, { elapsed: 31, buts: [[30, 'ext', 'Normal Goal']] })]);
    expect(buts()[0].imageUrl).toBe('https://media.api-sports.io/football/teams/49.png');
  });

  it("qui suit l'équipe reçoit ses buts ; qui suit la ligue, le coup d'envoi seulement (15 novembre 2026)", async () => {
    enBase = { ...enBase, status: 'SCHEDULED', league: 'Premier League',
      homeTeamLogo: 'https://media.api-sports.io/football/teams/42.png' };
    jest.spyOn(prisma.userEquipeSuivie, 'findMany').mockResolvedValue([{ userId: 'fan', user: { notificationPrefs: null } }] as any);
    jest.spyOn(prisma.userLigueSuivie, 'findMany').mockResolvedValue([{ userId: 'habitue', user: { notificationPrefs: null } }] as any);
    await cycle([rencontre(1, 0, 0, { elapsed: 1 })]);
    const live = () => envois.filter(e => e.data.type === 'match_live').map(e => e.userId).sort();
    // Le suiveur de la ligue attend les autres matchs de l'heure (25 décembre
    // 2026) ; tous les autres sont prévenus tout de suite.
    expect(live()).toEqual(['fan', 'u1', 'u2', 'u3']);
    await viderAnnonces();
    expect(live()).toEqual(['fan', 'habitue', 'u1', 'u2', 'u3']);
    await cycle([rencontre(1, 1, 0, { elapsed: 24, buts: [[23, 'dom', 'Normal Goal']] })]);
    expect(buts().map(e => e.userId).sort()).toEqual(['fan', 'u1', 'u2', 'u3']);
    // Le résultat, aux deux ; le favori u1 garde son message habituel.
    await cycle([rencontre(1, 1, 0, { elapsed: 90, statut: 'FT', buts: [[23, 'dom', 'Normal Goal']] })]);
    expect(envois.filter(e => e.data.type === 'match_finished').map(e => e.userId).sort()).toEqual(['fan', 'u1', 'u2']);
    await viderAnnonces();
    const fins = envois.filter(e => e.data.type === 'match_finished');
    expect(fins.map(e => e.userId).sort()).toEqual(['fan', 'habitue', 'u1', 'u2']);
    expect(fins.find(e => e.userId === 'habitue')).toMatchObject({
      title: 'Fin de match : Arsenal 1 - 0 Chelsea', body: 'Le match est terminé.', titleEn: 'Full time: Arsenal 1 - 0 Chelsea' });
  });

  it('la liste des matchs a déjà écrit le nouveau score en base : le but est quand même annoncé', async () => {
    await cycle([rencontre(1, 0, 0, { elapsed: 20 })]);
    enBase = { ...enBase, homeScore: 1, elapsedMinutes: 24 };
    await cycle([rencontre(1, 1, 0, { elapsed: 24 })]);
    expect(buts()).toHaveLength(3);
  });

  it('un score plus ancien réécrit en base ne fait pas annoncer deux fois le même but', async () => {
    await cycle([rencontre(1, 0, 0, { elapsed: 20 })]);
    await cycle([rencontre(1, 1, 0, { elapsed: 24 })]);
    enBase = { ...enBase, homeScore: 0 };          // relevé périmé écrit par-dessus
    await cycle([rencontre(1, 1, 0, { elapsed: 25 })]);
    expect(buts()).toHaveLength(3);
  });

  it('la fin du match : un seul message par personne, une seule annonce (28 novembre 2026)', async () => {
    // Le favori u1 recevait « Fin de match », puis « Pronostic gagnant ! » pour
    // chaque pronostic du match, puis l'annonce générale ; le fan d'une
    // équipe, « Fin de match » et l'annonce. Le même résultat, deux ou trois
    // fois.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const bankroll = require('../services/bankroll.service');
    jest.spyOn(bankroll, 'settleBets').mockResolvedValue(undefined);
    const annonces: any[] = [];
    jest.spyOn(NotificationService.prototype, 'sendToTopic').mockImplementation(async (...a: any[]) => {
      annonces.push({ topic: a[0], ...a[1], regroupement: a[2] }); return { success: true };
    });
    enBase = { ...enBase, homeTeamLogo: 'https://media.api-sports.io/football/teams/42.png' };
    jest.spyOn(prisma.userEquipeSuivie, 'findMany').mockResolvedValue([{ userId: 'fan', user: { notificationPrefs: null } }] as any);
    const publie = new Date('2026-10-18T10:00:00Z');
    const pronos = [
      { id: 'p1', matchId: 'm1', principalMatchId: 'm1', publicationRecordedAt: publie, result: null,
        predictionType: 'win1', predictionLabel: 'Victoire Domicile', predictionLabelEn: null, marketName: null, marketValue: null },
      { id: 'p2', matchId: 'm1', principalMatchId: null, publicationRecordedAt: publie, result: null,
        predictionType: 'draw', predictionLabel: 'Match nul', predictionLabelEn: null, marketName: null, marketValue: null },
    ];
    jest.spyOn(prisma.pronostic, 'findMany').mockImplementation(async (a: any) => (a?.where?.matchId === 'm1' ? pronos : []));
    jest.spyOn(prisma.pronostic, 'update').mockResolvedValue({} as any);

    await cycle([rencontre(1, 1, 0, { elapsed: 80, buts: [[23, 'dom', 'Normal Goal']] })]);
    envois.length = 0;
    await cycle([rencontre(1, 1, 0, { elapsed: 90, statut: 'FT', buts: [[23, 'dom', 'Normal Goal']] })]);

    const fins = envois.filter(e => ['prono_result', 'match_finished'].includes(e.data.type));
    // Une fois chacun : les deux qui suivent le match, et le fan de l'équipe.
    expect(fins.map(e => e.userId).sort()).toEqual(['fan', 'u1', 'u2']);
    expect(fins.find(e => e.userId === 'u1')).toMatchObject({
      title: 'Pronostic gagnant !', titleEn: 'Winning prediction!',
      body: 'Arsenal 1-0 Chelsea · Prono : Victoire Arsenal · Autres pronostics : 1 perdu',
      data: { type: 'prono_result', deep_link: '/pronostics/p1', match_id: 'm1' },
      regroupement: 'fin-m1',
    });
    // Le fan lit le résultat et le score, sans le pronostic.
    expect(fins.find(e => e.userId === 'fan')).toMatchObject({
      title: 'Pronostic gagnant !', body: 'Arsenal 1-0 Chelsea', regroupement: 'fin-m1' });
    // L'annonce générale : une seule, pour le principal, même regroupement ;
    // elle attend les autres matchs qui finissent (25 décembre 2026).
    expect(annonces).toHaveLength(0);
    await viderAnnonces();
    expect(annonces).toHaveLength(1);
    expect(annonces[0]).toMatchObject({ title: 'Pronostic gagnant !', regroupement: 'fin-m1',
      data: { deep_link: '/pronostics/p1' } });
  });

  it('la mi-temps est enregistrée (28 novembre 2026) : les cartes disent « MT », pas « 45\' »', async () => {
    await cycle([rencontre(1, 0, 1, { elapsed: 30, buts: [[27, 'ext', 'Normal Goal']] })]);
    expect(enBase.phase).toBe('1H');
    await cycle([rencontre(1, 0, 1, { elapsed: 45, statut: 'HT', buts: [[27, 'ext', 'Normal Goal']] })]);
    expect(enBase).toMatchObject({ phase: 'HT', elapsedMinutes: 45 });
    await cycle([rencontre(1, 0, 1, { elapsed: 90, statut: 'FT', buts: [[27, 'ext', 'Normal Goal']] })]);
    expect(enBase.phase).toBeNull();
  });

  it('redémarrage du serveur en plein match : aucune salve d\'alertes', async () => {
    enBase = { ...enBase, homeScore: 2, awayScore: 1, elapsedMinutes: 70 };
    await cycle([rencontre(1, 2, 1, { elapsed: 71 })]);
    expect(envois).toEqual([]);
  });

  it('match sans pronostic : le lien ouvre la fiche du match', async () => {
    jest.spyOn(prisma.pronostic, 'findUnique').mockResolvedValue(null);
    await cycle([rencontre(1, 0, 0)]);
    await cycle([rencontre(1, 0, 1)]);
    expect(buts().map(e => e.userId).sort()).toEqual(['u1', 'u2']);   // pas de pari sans pronostic
    expect(buts()[0].data.deep_link).toBe('/pronostics/m1');
  });

  describe('coup d\'envoi', () => {
    const coupsEnvoi = () => envois.filter(e => e.data.type === 'match_live');

    it('déjà « en direct » en base (écrit par la liste) : annoncé à l\'entrée dans le direct, une fois', async () => {
      await cycle([]);                                   // avant le coup d'envoi
      enBase = { ...enBase, elapsedMinutes: null };
      await cycle([rencontre(1, 0, 0, { elapsed: 1 })]);
      expect(coupsEnvoi().map(e => e.userId).sort()).toEqual(['u1', 'u2', 'u3']);
      expect(coupsEnvoi()[0]).toMatchObject({ title: 'Match en direct !', data: { deep_link: '/pronostics/p1' } });
      await cycle([rencontre(1, 0, 0, { elapsed: 2 })]);
      expect(coupsEnvoi()).toHaveLength(3);
    });

    it('statut rétrogradé en base puis repassé en direct : pas de second coup d\'envoi', async () => {
      enBase = { ...enBase, status: 'SCHEDULED', elapsedMinutes: null };
      await cycle([rencontre(1, 0, 0, { elapsed: 1 })]);
      expect(coupsEnvoi()).toHaveLength(3);
      enBase = { ...enBase, status: 'SCHEDULED' };
      await cycle([rencontre(1, 0, 0, { elapsed: 2 })]);
      expect(coupsEnvoi()).toHaveLength(3);
    });

    it('au premier relevé après un redémarrage, un match déjà en cours n\'est pas annoncé', async () => {
      await cycle([rencontre(1, 0, 0, { elapsed: 3 })]);
      expect(coupsEnvoi()).toHaveLength(0);
    });
  });
});
