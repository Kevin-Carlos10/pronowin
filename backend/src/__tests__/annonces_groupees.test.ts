/**
 * Moins de notifications, mieux remplies (25 décembre 2026) : ce qui arrive
 * en rafale part en un message ; un élément seul garde le sien.
 */
const mockTopics: any[] = [];
const mockPerso: any[] = [];
const mockSeuls: any[] = [];
let mockEnLigne: any[] = [];

jest.mock('../lib/prisma', () => ({ prisma: { pronostic: { findMany: async ({ where }: any) =>
  mockEnLigne.filter((p) => where.id.in.includes(p.id)) } } }));
jest.mock('../services/notification.service', () => ({
  FCM_TOPICS: { match: 'match_alerts' },
  NotificationService: class {
    async sendToTopic(topic: string, m: any) { mockTopics.push({ topic, ...m }); }
    async sendToUser(userId: string, m: any, categorie: string) { mockPerso.push({ userId, categorie, ...m }); }
    async notifyPronosticPublished(p: any) { mockSeuls.push({ type: 'publication', ...p }); }
    async notifyMatchResult(p: any) { mockSeuls.push({ type: 'resultat', ...p }); }
  },
}));

import {
  annoncerDebutLigue, annoncerFinLigue, annoncerPublication, annoncerResultat, viderAnnonces,
  ATTENTE_FINS_LIGUE, ATTENTE_PUBLICATIONS, ATTENTE_RESULTATS,
} from '../services/annonces_groupees';
import { Groupeur } from '../utils/groupeur';

const prono = (n: number, plus: object = {}) => ({
  homeTeam: `Dom${n}`, awayTeam: `Ext${n}`, pronosticId: `p${n}`, predictionLabel: `SECRET ${n}`,
  isPremium: false, matchStatus: 'SCHEDULED', ...plus });
const demain = () => new Date(Date.now() + 24 * 3600_000);
const enLigne = (n: number, plus: object = {}) => ({ id: `p${n}`, isPremium: false, match: { status: 'SCHEDULED' }, ...plus });
const resultat = (n: number, result: 'WIN' | 'LOSS' | 'PUSH' = 'WIN') => ({
  homeTeam: `Dom${n}`, awayTeam: `Ext${n}`, homeScore: 2, awayScore: 1, result, pronosticId: `p${n}`, matchId: `m${n}` });

beforeEach(() => {
  jest.useFakeTimers();
  mockTopics.length = mockPerso.length = mockSeuls.length = 0;
  mockEnLigne = [1, 2, 3, 4, 5].map((n) => enLigne(n));
});
afterEach(async () => { await viderAnnonces(); jest.useRealTimers(); });

const passer = (ms: number) => jest.advanceTimersByTimeAsync(ms);

describe('les pronostics publiés à la suite', () => {
  it('cinq publications : un seul message, sans la sélection', async () => {
    for (let n = 1; n <= 5; n++) {
      annoncerPublication(prono(n, { isPremium: n <= 2 }), demain());
      mockEnLigne[n - 1].isPremium = n <= 2;
      await passer(60_000);
    }
    expect(mockTopics).toHaveLength(0);
    await passer(ATTENTE_PUBLICATIONS.attente);
    expect(mockTopics).toEqual([{ topic: 'match_alerts',
      title: '5 nouveaux pronostics, dont 2 VIP', titleEn: '5 new predictions, 2 VIP',
      body: 'Dom1 – Ext1, Dom2 – Ext2, Dom3 – Ext3 et 2 autres',
      bodyEn: 'Dom1 vs Ext1, Dom2 vs Ext2, Dom3 vs Ext3 and 2 more',
      data: { type: 'match', deep_link: '/pronostics' } }]);
    expect(JSON.stringify(mockTopics)).not.toContain('SECRET');
    expect(mockSeuls).toHaveLength(0);
  });

  it('une seule : le message d\'avant, trois minutes plus tard', async () => {
    annoncerPublication(prono(1), demain());
    await passer(ATTENTE_PUBLICATIONS.attente);
    expect(mockSeuls).toMatchObject([{ type: 'publication', pronosticId: 'p1' }]);
    expect(mockTopics).toHaveLength(0);
  });

  it('pendant le match : tout de suite', async () => {
    annoncerPublication(prono(1, { matchStatus: 'LIVE' }), demain());
    await passer(0);
    expect(mockSeuls).toHaveLength(1);
  });

  it('à moins de vingt minutes du coup d\'envoi : tout de suite aussi', async () => {
    annoncerPublication(prono(1), new Date(Date.now() + 19 * 60_000));
    await passer(0);
    expect(mockSeuls).toHaveLength(1);
    annoncerPublication(prono(2), new Date(Date.now() + 21 * 60_000));
    await passer(0);
    expect(mockSeuls).toHaveLength(1);
  });

  it('retiré pendant l\'attente : plus annoncé ; passé VIP : annoncé comme tel', async () => {
    annoncerPublication(prono(1), demain());
    annoncerPublication(prono(2), demain());
    mockEnLigne = [enLigne(2, { isPremium: true })];
    await passer(ATTENTE_PUBLICATIONS.attente);
    expect(mockSeuls).toMatchObject([{ pronosticId: 'p2', isPremium: true }]);
    expect(mockTopics).toHaveLength(0);
  });

  it('tous retirés : aucun message', async () => {
    annoncerPublication(prono(1), demain());
    mockEnLigne = [];
    await passer(ATTENTE_PUBLICATIONS.attente);
    expect([...mockSeuls, ...mockTopics]).toHaveLength(0);
  });

  it('plusieurs pronostics d\'un même match : le match une fois, et son lien', async () => {
    annoncerPublication(prono(1), demain());
    annoncerPublication({ ...prono(1), pronosticId: 'p2' }, demain());
    await passer(ATTENTE_PUBLICATIONS.attente);
    expect(mockTopics).toMatchObject([{ title: '2 nouveaux pronostics', body: 'Dom1 – Ext1',
      data: { deep_link: '/pronostics/p1' } }]);
  });
});

describe('les résultats', () => {
  it('des matchs finis dans le même quart d\'heure : un message, gagnés et perdus', async () => {
    annoncerResultat(resultat(1));
    await passer(60_000);
    annoncerResultat(resultat(2, 'LOSS'));
    annoncerResultat(resultat(3));
    await passer(ATTENTE_RESULTATS.attente);
    expect(mockTopics).toMatchObject([{ title: 'Pronostics : 2 gagnés, 1 perdu', titleEn: 'Predictions: 2 won, 1 lost',
      body: 'Dom1 2-1 Ext1, Dom2 2-1 Ext2, Dom3 2-1 Ext3' }]);
  });

  it('un seul : le message d\'avant', async () => {
    annoncerResultat(resultat(1, 'PUSH'));
    await passer(ATTENTE_RESULTATS.attente);
    expect(mockSeuls).toMatchObject([{ type: 'resultat', matchId: 'm1' }]);
  });
});

describe('les ligues suivies', () => {
  const debut = (n: number) => ({ matchId: `m${n}`, homeTeam: `Dom${n}`, awayTeam: `Ext${n}`, lien: `/pronostics/m${n}` });
  const fin = (n: number) => ({ matchId: `m${n}`, homeTeam: `Dom${n}`, awayTeam: `Ext${n}`, homeScore: 0, awayScore: 3,
    principal: null, avecPronostic: false });

  it('chaque membre reçoit les siens, une fois', async () => {
    for (const n of [1, 2, 3, 4]) annoncerDebutLigue('u1', debut(n));
    annoncerDebutLigue('u2', debut(1));
    annoncerDebutLigue('u1', debut(4));
    await viderAnnonces();
    expect(mockPerso).toHaveLength(2);
    expect(mockPerso.find((m) => m.userId === 'u1')).toMatchObject({ categorie: 'match', title: '4 matchs ont commencé',
      body: 'Dom1 – Ext1, Dom2 – Ext2, Dom3 – Ext3 et 1 autre', regroupement: 'ligues-debuts', data: { type: 'match_live' } });
    expect(mockPerso.find((m) => m.userId === 'u2')).toMatchObject({ title: 'Match en direct !',
      body: 'Dom1 – Ext1 vient de commencer.', data: { deep_link: '/pronostics/m1', match_id: 'm1' } });
  });

  it('les scores finaux ensemble ; seul, le message d\'avant', async () => {
    annoncerFinLigue('u1', fin(1));
    annoncerFinLigue('u1', fin(2));
    annoncerFinLigue('u2', fin(1));
    await passer(ATTENTE_FINS_LIGUE.attente);
    expect(mockPerso.find((m) => m.userId === 'u1')).toMatchObject({ title: '2 matchs terminés',
      body: 'Dom1 0-3 Ext1, Dom2 0-3 Ext2', data: { type: 'match_finished' } });
    expect(mockPerso.find((m) => m.userId === 'u2')).toMatchObject({ title: 'Fin de match : Dom1 0 - 3 Ext1',
      regroupement: 'fin-m1' });
  });
});

describe('le groupeur', () => {
  it('une suite sans pause part quand même au bout du maximum', async () => {
    const lots: number[][] = [];
    const g = new Groupeur<number>({ attente: 1000, maximum: 3000, identite: String,
      envoyer: async (_c, l) => { lots.push(l); }, surErreur: () => {} });
    for (let i = 0; i < 8; i++) { g.ajouter('x', i); await passer(500); }
    expect(lots[0]).toEqual([0, 1, 2, 3, 4, 5]);
    await passer(1000);
    expect(lots.flat()).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('un envoi en échec est journalisé et n\'emporte pas les suivants', async () => {
    const erreurs: string[] = [];
    let n = 0;
    const g = new Groupeur<number>({ attente: 10, maximum: 10, identite: String,
      envoyer: async () => { if (++n === 1) throw new Error('coupé'); }, surErreur: (e) => erreurs.push(e.message) });
    g.ajouter('x', 1); await passer(10);
    g.ajouter('x', 2); await passer(10);
    expect(erreurs).toEqual(['coupé']);
    expect(n).toBe(2);
  });
});
