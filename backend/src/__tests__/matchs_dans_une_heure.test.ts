/**
 * « Match dans 1 heure » (25 décembre 2026) : un seul message à tous pour les
 * matchs de l'heure qui vient ; un par match pour ceux qui le suivent.
 */
import { FCM_TOPICS, NotificationService } from '../services/notification.service';

const m = (n: number) => ({ homeTeam: `Dom${n}`, awayTeam: `Ext${n}`, pronosticId: `p${n}`, matchId: `m${n}` });

describe('les matchs dans une heure', () => {
  let envois: any[];
  beforeEach(() => {
    envois = [];
    jest.spyOn(NotificationService.prototype, 'sendToTopic').mockImplementation(async (...a: any[]) => {
      envois.push({ topic: a[0], ...a[1], regroupement: a[2] }); return { success: true } as any;
    });
  });
  afterEach(() => jest.restoreAllMocks());

  it('cinq matchs : un message à tous, et un par match à ceux qui le suivent', async () => {
    await new NotificationService().notifyMatchesSoon([1, 2, 3, 4, 5].map(m));
    const aTous = envois.filter((e) => e.topic === FCM_TOPICS.match);
    expect(aTous).toHaveLength(1);
    expect(aTous[0]).toMatchObject({
      title: '5 matchs dans 1 heure !', titleEn: '5 matches start in 1 hour!',
      body: 'Dom1 – Ext1, Dom2 – Ext2, Dom3 – Ext3 et 2 autres — Consultez nos pronostics.',
      bodyEn: 'Dom1 vs Ext1, Dom2 vs Ext2, Dom3 vs Ext3 and 2 more — Read our predictions.',
      data: { deep_link: '/pronostics', type: 'match' } });
    expect(envois.filter((e) => e.topic !== FCM_TOPICS.match).map((e) => e.topic))
      .toEqual(['match_m1', 'match_m2', 'match_m3', 'match_m4', 'match_m5']);
    expect(envois.find((e) => e.topic === 'match_m4')).toMatchObject({ title: 'Match dans 1 heure !',
      data: { deep_link: '/pronostics/p4' } });
  });

  it('un seul match : le message d\'avant, que le téléphone ne garde qu\'une fois', async () => {
    await new NotificationService().notifyMatchesSoon([m(1)]);
    expect(envois).toHaveLength(2);
    for (const e of envois) {
      expect(e).toMatchObject({ title: 'Match dans 1 heure !', regroupement: 'bientot-m1',
        body: 'Dom1 – Ext1 — Consultez notre pronostic maintenant.', data: { deep_link: '/pronostics/p1' } });
    }
  });
});
