/**
 * Le 2Up réglé pendant le match (8 décembre 2026) : gagné dès deux buts
 * d'avance, sans attendre la fin du match — à condition que les buts du flux
 * retombent sur le score, et que le gain se lise pendant trois minutes.
 */
jest.mock('../lib/prisma', () => ({
  prisma: { pronostic: { findMany: jest.fn(), updateMany: jest.fn() } },
}));
jest.mock('../services/bankroll.service', () => ({ settleBets: jest.fn(async () => 1) }));

import { prisma } from '../lib/prisma';
import { settleBets } from '../services/bankroll.service';
import { NotificationService } from '../services/notification.service';
import type { AFFixture } from '../services/api_football.service';
import {
  MAINTIEN_MS, _oublierReglementDirect, directDe, messageGainEnDirect, reglerPendantLeDirect,
} from '../services/reglement_direct';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { reglerEnDirect, marchesAnticipes } = require('../marches/complementaires');

const findMany = prisma.pronostic.findMany as jest.Mock;
const updateMany = prisma.pronostic.updateMany as jest.Mock;
const regler = settleBets as jest.Mock;

/** Arsenal (42) – Chelsea (49). Buts : [minute, 'dom' | 'ext', détail]. */
function direct(id: number, statut: string, dom: number, ext: number,
  buts: Array<[number, 'dom' | 'ext', string]>, elapsed = 60): AFFixture {
  return {
    fixture: { id, date: '2026-12-08T19:00:00+00:00', status: { short: statut, elapsed } },
    league: { id: 39, name: 'Premier League', logo: null },
    teams: { home: { id: 42, name: 'Arsenal', logo: null }, away: { id: 49, name: 'Chelsea', logo: null } },
    goals: { home: dom, away: ext },
    events: buts.map(([minute, camp, detail]) => ({
      time: { elapsed: minute, extra: null }, team: { id: camp === 'dom' ? 42 : 49 }, type: 'Goal', detail,
    })),
  };
}
const enDirect = (f: AFFixture) => directDe(f);

describe('la règle : reglerEnDirect', () => {
  it('seul le 2Up se règle pendant le match', () => {
    expect(marchesAnticipes()).toEqual(['2Up']);
    const f = enDirect(direct(1, '2H', 3, 0, [[10, 'dom', 'Normal Goal'], [20, 'dom', 'Normal Goal'], [50, 'dom', 'Normal Goal']]));
    expect(reglerEnDirect('Total At Minute', '30 / Over 1.5', f)).toBeNull();
    expect(reglerEnDirect('2Up', 'Home', f)).toBe('WIN');
  });

  it('deux buts d\'avance : gagné, même rejoint ensuite ; l\'adversaire, pas encore', () => {
    const f = enDirect(direct(1, '2H', 2, 2,
      [[10, 'dom', 'Normal Goal'], [30, 'dom', 'Penalty'], [55, 'ext', 'Normal Goal'], [70, 'ext', 'Normal Goal']]));
    expect(reglerEnDirect('2Up', 'Home', f)).toBe('WIN');
    expect(reglerEnDirect('2Up', 'Away', f)).toBeNull();
  });

  it('un seul but d\'avance : rien n\'est décidé', () => {
    expect(reglerEnDirect('2Up', 'Home', enDirect(direct(1, '1H', 1, 0, [[10, 'dom', 'Normal Goal']])))).toBeNull();
  });

  it('à la mi-temps aussi', () => {
    expect(reglerEnDirect('2Up', 'Away', enDirect(direct(1, 'HT', 0, 2,
      [[12, 'ext', 'Normal Goal'], [40, 'ext', 'Normal Goal']], 45)))).toBe('WIN');
  });

  it('un but contre son camp compte pour l\'équipe qui en profite', () => {
    expect(reglerEnDirect('2Up', 'Home', enDirect(direct(1, '1H', 2, 0,
      [[15, 'dom', 'Normal Goal'], [33, 'ext', 'Own Goal']])))).toBe('WIN');
  });

  it('un penalty manqué n\'est pas un but', () => {
    expect(reglerEnDirect('2Up', 'Home', enDirect(direct(1, '1H', 1, 0,
      [[10, 'dom', 'Normal Goal'], [20, 'dom', 'Missed Penalty']])))).toBeNull();
  });

  it('le flux en retard sur le score, ou un but annulé resté dans la liste : on attend', () => {
    // 2-0 affiché, un seul but dans le flux.
    expect(reglerEnDirect('2Up', 'Home', enDirect(direct(1, '1H', 2, 0, [[10, 'dom', 'Normal Goal']])))).toBeNull();
    // 1-0 affiché après la VAR, deux buts dans le flux.
    expect(reglerEnDirect('2Up', 'Home', enDirect(direct(1, '1H', 1, 0,
      [[10, 'dom', 'Normal Goal'], [20, 'dom', 'Normal Goal']])))).toBeNull();
  });

  it('prolongation, interruption, fin du match : la fin du match règle', () => {
    const buts: Array<[number, 'dom' | 'ext', string]> = [[10, 'dom', 'Normal Goal'], [20, 'dom', 'Normal Goal']];
    for (const statut of ['ET', 'BT', 'P', 'INT', 'FT', 'NS']) {
      expect(reglerEnDirect('2Up', 'Home', enDirect(direct(1, statut, 2, 0, buts)))).toBeNull();
    }
  });

  it('une valeur illisible ne règle rien', () => {
    const f = enDirect(direct(1, '1H', 2, 0, [[10, 'dom', 'Normal Goal'], [20, 'dom', 'Normal Goal']]));
    expect(reglerEnDirect('2Up', 'Draw', f)).toBeNull();
    expect(reglerEnDirect('2Up', 'Home / Yes', f)).toBeNull();
  });
});

describe('le règlement : reglerPendantLeDirect', () => {
  const t0 = Date.UTC(2026, 11, 8, 20, 0, 0);
  const prono = (id: string, valeur: string, principal = true) => ({
    id, marketName: '2Up', marketValue: valeur, principalMatchId: principal ? 'm1' : null,
    match: { id: 'm1', externalId: 7, homeTeam: 'Arsenal', awayTeam: 'Chelsea' },
  });
  const deuxZero = direct(7, '2H', 2, 0, [[10, 'dom', 'Normal Goal'], [52, 'dom', 'Normal Goal']], 58);
  let annonces: any[][];

  beforeEach(() => {
    _oublierReglementDirect();
    findMany.mockReset().mockResolvedValue([prono('p1', 'Home')]);
    updateMany.mockReset().mockResolvedValue({ count: 1 });
    regler.mockClear();
    annonces = [];
    jest.spyOn(NotificationService.prototype, 'sendToTopic').mockImplementation(async (...a: any[]) => { annonces.push(a); return {} as any; });
  });
  afterEach(() => jest.restoreAllMocks());

  it('gagné après trois minutes de lecture continue : résultat, mises, annonce', async () => {
    expect(await reglerPendantLeDirect([deuxZero], t0)).toBe(0);
    expect(await reglerPendantLeDirect([deuxZero], t0 + MAINTIEN_MS - 1)).toBe(0);
    expect(updateMany).not.toHaveBeenCalled();

    expect(await reglerPendantLeDirect([deuxZero], t0 + MAINTIEN_MS)).toBe(1);
    expect(updateMany).toHaveBeenCalledWith({ where: { id: 'p1', result: null }, data: { result: 'WIN' } });
    expect(regler).toHaveBeenCalledWith('p1', 'WIN');
    expect(annonces).toHaveLength(1);
    const [sujet, message, regroupement] = annonces[0];
    expect(sujet).toBe('match_alerts');
    expect(message.title).toBe('Pronostic gagnant !');
    expect(message.body).toBe('Arsenal – Chelsea — 2-0 (58\') : gagné avant la fin du match');
    expect(message.data).toEqual({ deep_link: '/pronostics/p1', type: 'match' });
    // Le message de fin du match le remplacera sur le téléphone.
    expect(regroupement).toBe('fin-m1');
  });

  it('la requête ne cherche que les pronostics publiés, non réglés, des matchs en cours', async () => {
    await reglerPendantLeDirect([deuxZero, direct(8, 'ET', 1, 1, [])], t0);
    expect(findMany.mock.calls[0][0].where).toEqual({
      publicationRecordedAt: { not: null }, result: null, predictionType: 'other', marketName: { in: ['2Up'] },
      match: { source: 'API_FOOTBALL', status: 'LIVE', externalId: { in: [7] } },
    });
  });

  it('sans match dans le temps réglementaire : pas de requête', async () => {
    expect(await reglerPendantLeDirect([direct(8, 'ET', 1, 1, [])], t0)).toBe(0);
    expect(await reglerPendantLeDirect([], t0)).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('un but annulé par la VAR remet le décompte à zéro', async () => {
    await reglerPendantLeDirect([deuxZero], t0);
    const annule = direct(7, '2H', 1, 0, [[10, 'dom', 'Normal Goal']], 60);
    await reglerPendantLeDirect([annule], t0 + 60_000);
    // De nouveau 2-0 : trois minutes à compter de maintenant.
    await reglerPendantLeDirect([deuxZero], t0 + 2 * 60_000);
    expect(await reglerPendantLeDirect([deuxZero], t0 + MAINTIEN_MS + 60_000)).toBe(0);
    expect(await reglerPendantLeDirect([deuxZero], t0 + MAINTIEN_MS + 2 * 60_000)).toBe(1);
  });

  it('l\'autre sélection n\'est pas réglée : elle attend la fin du match', async () => {
    findMany.mockResolvedValue([prono('p2', 'Away')]);
    await reglerPendantLeDirect([deuxZero], t0);
    expect(await reglerPendantLeDirect([deuxZero], t0 + MAINTIEN_MS)).toBe(0);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('déjà réglé entre-temps (fin du match, panneau) : ni mise, ni annonce', async () => {
    updateMany.mockResolvedValue({ count: 0 });
    await reglerPendantLeDirect([deuxZero], t0);
    expect(await reglerPendantLeDirect([deuxZero], t0 + MAINTIEN_MS)).toBe(0);
    expect(regler).not.toHaveBeenCalled();
    expect(annonces).toHaveLength(0);
  });

  it('un autre pronostic que le principal : réglé, sans annonce générale', async () => {
    findMany.mockResolvedValue([prono('p3', 'Home', false)]);
    await reglerPendantLeDirect([deuxZero], t0);
    expect(await reglerPendantLeDirect([deuxZero], t0 + MAINTIEN_MS)).toBe(1);
    expect(regler).toHaveBeenCalledWith('p3', 'WIN');
    expect(annonces).toHaveLength(0);
  });

  it('le message en anglais', () => {
    expect(messageGainEnDirect({ homeTeam: 'Arsenal', awayTeam: 'Chelsea', homeScore: 0, awayScore: 2, minute: 34, pronosticId: 'p1' }))
      .toMatchObject({ titleEn: 'Winning prediction!', bodyEn: 'Arsenal vs Chelsea — 0-2 (34\'): won before full time' });
  });
});
