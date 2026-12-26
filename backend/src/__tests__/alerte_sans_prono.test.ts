/**
 * L'alerte du soir : demain, aucun pronostic gratuit (26 décembre 2026).
 *
 * Elle doit parler quand il manque un pronostic gratuit, se taire dès qu'il y
 * en a un (même programmé), et ne pas se répéter le même soir.
 */
let pronostics: any[] = [];
let prevues: any[] = [];
let ligues: any[] = [];
let matchs = 0;
let retenu: string | null = null;
let filtres: any = {};
let envoiReussi = true;
const envois: Array<{ sujet: string; corps: string }> = [];

jest.mock('../lib/prisma', () => ({
  prisma: {
    pronostic:        { findMany: jest.fn(async (a: any) => { filtres.pronostic = a.where; return pronostics; }) },
    programmation:    { findMany: jest.fn(async (a: any) => {
      filtres.programmation = a.where;
      return prevues.filter((p) => a.where.pronosticId.in.includes(p.pronosticId));
    }) },
    leagueVisibility: { findMany: jest.fn(async () => [{ leagueCode: 'PL' }]) },
    match: {
      count:   jest.fn(async () => matchs),
      groupBy: jest.fn(async (a: any) => { filtres.ligues = a.where; return ligues; }),
    },
    appSetting: {
      findUnique: jest.fn(async () => (retenu ? { value: retenu } : null)),
      upsert:     jest.fn(async (a: any) => { retenu = a.create.value; }),
    },
  },
}));
jest.mock('../services/email.service', () => ({
  envoyerAlerteAdmin: jest.fn(async (sujet: string, corps: string) => { envois.push({ sujet, corps }); return envoiReussi; }),
}));

import { corpsAlerte, signalerLendemainSansProno, type Lendemain } from '../services/alerte_sans_prono.service';

const SOIR = new Date('2026-12-26T18:10:00Z');
const prono = (id: string, isPublished: boolean, isPremium: boolean) => ({ id, isPublished, isPremium });

beforeEach(() => {
  pronostics = []; prevues = []; matchs = 118; retenu = null; filtres = {}; envoiReussi = true; envois.length = 0;
  ligues = [{ league: 'Premier League', _count: { _all: 3 } }, { league: 'Jupiler Pro League', _count: { _all: 5 } }];
});

describe('quand elle part', () => {
  it('le soir, pour le lendemain entier, matchs à venir seulement', async () => {
    expect((await signalerLendemainSansProno(SOIR)).alerteEnvoyee).toBe(true);
    expect(filtres.pronostic.match).toEqual({
      matchDate: { gte: new Date('2026-12-27T00:00:00Z'), lt: new Date('2026-12-28T00:00:00Z') }, status: 'SCHEDULED',
    });
    expect(envois[0].sujet).toBe('PronoWin — aucun pronostic gratuit demain (dimanche 27 décembre)');
  });

  it('pas en journée, ni la nuit', async () => {
    for (const h of ['00:30', '12:00', '17:59', '23:00']) {
      expect((await signalerLendemainSansProno(new Date(`2026-12-26T${h}:00Z`))).raison).toBe('hors créneau');
    }
    expect(envois).toHaveLength(0);
  });

  it('le 31 décembre, demain est le 1er janvier', async () => {
    await signalerLendemainSansProno(new Date('2026-12-31T20:00:00Z'));
    expect(envois[0].sujet).toMatch(/vendredi 1(er)? janvier/);
    expect(envois[0].corps).toContain('date=2027-01-01');
  });

  it('une seule fois par lendemain, et de nouveau le soir suivant', async () => {
    await signalerLendemainSansProno(SOIR);
    expect((await signalerLendemainSansProno(new Date('2026-12-26T18:40:00Z'))).raison).toBe('déjà signalé');
    expect(envois).toHaveLength(1);
    expect((await signalerLendemainSansProno(new Date('2026-12-27T18:10:00Z'))).alerteEnvoyee).toBe(true);
  });

  it('un courriel non parti se retente', async () => {
    envoiReussi = false;
    expect((await signalerLendemainSansProno(SOIR)).raison).toBe('courriel non envoyé');
    expect(retenu).toBeNull();
    envoiReussi = true;
    expect((await signalerLendemainSansProno(new Date('2026-12-26T18:40:00Z'))).alerteEnvoyee).toBe(true);
  });
});

describe('quand elle se tait', () => {
  it('un pronostic gratuit publié', async () => {
    pronostics = [prono('a', true, false)];
    expect((await signalerLendemainSansProno(SOIR)).alerteEnvoyee).toBe(false);
  });

  it('un pronostic gratuit programmé', async () => {
    pronostics = [prono('a', false, false)];
    prevues = [{ pronosticId: 'a' }];
    expect((await signalerLendemainSansProno(SOIR)).alerteEnvoyee).toBe(false);
    expect(filtres.programmation).toMatchObject({ type: 'publication_pronostic', statut: 'prevue' });
  });

  it('aucun match connu demain', async () => {
    matchs = 0; ligues = [];
    expect((await signalerLendemainSansProno(SOIR)).raison).toBe('aucun match connu demain');
    expect(envois).toHaveLength(0);
  });
});

describe('ce qui ne suffit pas', () => {
  it('un Premium, publié ou programmé, et un brouillon oublié', async () => {
    pronostics = [prono('vip', true, true), prono('vip2', false, true), prono('b', false, false)];
    prevues = [{ pronosticId: 'vip2' }];
    expect((await signalerLendemainSansProno(SOIR)).alerteEnvoyee).toBe(true);
    expect(envois[0].corps).toContain('Pronostics Premium pour demain : 2.');
    expect(envois[0].corps).toContain('Un brouillon attend d\'être publié ou programmé.');
  });
});

describe('le courriel', () => {
  const base: Lendemain = { jour: '2026-12-27', gratuits: 0, programmes: 0, premium: 0, brouillons: 0, affiches: [], matchs: 75 };

  it('les compétitions affichées, la plus fournie d\'abord, et le lien vers ce jour', async () => {
    await signalerLendemainSansProno(SOIR);
    expect(envois[0].corps).toBe([
      'Demain, dimanche 27 décembre, aucun pronostic gratuit n\'est publié ni programmé.',
      'Les membres sans abonnement ne verront aucun pronostic pour ce jour.',
      '',
      'Pronostics Premium pour demain : aucun.',
      '',
      'Matchs affichés dans l\'application : 8',
      '  · Jupiler Pro League : 5',
      '  · Premier League : 3',
      '',
      'Publier ou programmer : https://pronowin.space/admin/pronostics?date=2026-12-27',
    ].join('\n'));
  });

  it('jour de trêve : les matchs des autres compétitions', () => {
    const corps = corpsAlerte({ ...base, brouillons: 2 });
    expect(corps).toContain('Aucun match dans les compétitions affichées');
    expect(corps).toContain('Matchs dans les autres compétitions : 75.');
    expect(corps).toContain('2 brouillons attendent');
  });

  it('au-delà de six compétitions, le reste est compté', () => {
    const affiches = Array.from({ length: 8 }, (_, i) => ({ ligue: `Ligue ${i}`, matchs: 1 }));
    expect(corpsAlerte({ ...base, affiches })).toContain('  · et 2 autres compétitions');
    expect(corpsAlerte({ ...base, affiches: affiches.slice(0, 7) })).toContain('  · et 1 autre compétition');
  });
});
