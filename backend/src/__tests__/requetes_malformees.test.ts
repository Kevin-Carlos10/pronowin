/**
 * Une requête mal formée est refusée ; elle n'arrête jamais l'API
 * (25 décembre 2026). Express 4 laissait échapper l'erreur d'une route
 * `async`, et Node coupait le processus : une requête suffisait.
 */
import express from 'express';
import request from 'supertest';

import { capterErreursAsynchrones } from '../utils/routes_asynchrones';
import { repondreErreur } from '../utils/erreurs';
import { codeParrainage, liaisonEmail, profilMaj, retraitParrainage } from '../schemas/entrees';

jest.mock('../utils/logger', () => {
  const muet = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  return { __esModule: true, default: muet, journal: muet, requeteCourante: () => undefined };
});

capterErreursAsynchrones();

describe('une route asynchrone qui échoue', () => {
  const app = express();
  app.use(express.json());
  app.patch('/hors-try', async (req, res) => { res.json({ p: req.body.pseudo.trim() }); });
  app.get('/apres-reponse', async (_req, res) => { res.json({ ok: true }); throw new Error('trop tard'); });
  app.get('/sans-motif', () => Promise.reject(undefined));
  const routeur = express.Router();
  routeur.use(async (_req, _res, next) => { next(); });
  routeur.get('/', async () => { throw new TypeError('x is not a function'); });
  app.use('/routeur', routeur);
  app.use((e: Error, _q: express.Request, r: express.Response, _n: express.NextFunction) => repondreErreur(r, e));

  it('répond 500 sans détail, au lieu de laisser la requête sans réponse', async () => {
    const r = await request(app).patch('/hors-try').send({ pseudo: 5 });
    expect(r.status).toBe(500);
    expect(r.body.code).toBe('ERREUR_INTERNE');
    expect(JSON.stringify(r.body)).not.toContain('trim');
  });

  it('vaut aussi dans un routeur et derrière un middleware', async () => {
    expect((await request(app).get('/routeur')).status).toBe(500);
    expect((await request(app).get('/sans-motif')).status).toBe(500);
  });

  it('une réponse déjà partie n\'est pas envoyée deux fois', async () => {
    const r = await request(app).get('/apres-reponse');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true });
  });

  it('une route qui réussit ne change pas', async () => {
    expect((await request(app).patch('/hors-try').send({ pseudo: ' Awa ' })).body).toEqual({ p: 'Awa' });
  });
});

describe('les formulaires attaqués le 22 décembre', () => {
  const retrait = (v: object) => retraitParrainage.safeParse({
    amount: 2000, method: 'orange_money', phone: '+22670000000', ...v });

  it('un montant qui n\'est pas un nombre fini est refusé', () => {
    for (const amount of ['abc', NaN, Infinity, 'Infinity', '1e999', null, '', {}, [5000], true, 0, -500, '-500', 1e12]) {
      expect([amount, retrait({ amount }).success]).toEqual([amount, false]);
    }
  });

  it('un montant normal passe, en nombre comme en texte', () => {
    expect(retrait({}).data).toMatchObject({ amount: 2000, use_as_credit: false });
    expect(retrait({ amount: '2500' }).data?.amount).toBe(2500);
  });

  it('un virement veut un numéro ; un crédit Premium, non', () => {
    expect(retrait({ phone: '' }).success).toBe(false);
    expect(retrait({ phone: { a: 1 } }).success).toBe(false);
    expect(retrait({ phone: undefined, use_as_credit: true }).success).toBe(true);
    expect(retrait({ method: "x' OR 1=1" }).success).toBe(false);
  });

  it('un code de parrainage ou un champ du profil d\'une autre forme est refusé', () => {
    for (const v of [5, {}, [], true]) {
      expect(codeParrainage.safeParse({ referral_code: v }).success).toBe(false);
      expect(profilMaj.safeParse({ pseudo: v }).success).toBe(false);
      expect(profilMaj.safeParse({ country_code: v }).success).toBe(false);
    }
    expect(profilMaj.safeParse({ country_code: 'x'.repeat(4000) }).success).toBe(false);
  });

  it('le formulaire de l\'application passe, et un champ inconnu est ignoré', () => {
    const r = profilMaj.safeParse({
      pseudo: 'Awa226', email: 'awa@exemple.com', first_name: 'Awa', last_name: 'Ouédraogo',
      birth_date: '1999-01-22', phone_number: '+22670000000', country_code: 'BF',
      subscription_plan: 'premium', referral_earnings: 99999,
    });
    expect(r.success).toBe(true);
    expect(r.data).not.toHaveProperty('subscription_plan');
    expect(r.data).not.toHaveProperty('referral_earnings');
    expect(profilMaj.safeParse({ first_name: null }).data?.first_name).toBeUndefined();
  });

  it('la liaison d\'une adresse veut un code à 6 chiffres', () => {
    expect(liaisonEmail.safeParse({ email: 'a@b.co', otp: '123456' }).success).toBe(true);
    for (const otp of ['12345', 'abcdef', 123456, undefined]) {
      expect(liaisonEmail.safeParse({ email: 'a@b.co', otp }).success).toBe(false);
    }
  });
});
