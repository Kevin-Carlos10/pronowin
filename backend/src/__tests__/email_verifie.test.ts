/**
 * L'adresse e-mail ouvre le compte : elle ne change qu'avec le code envoyé à
 * la nouvelle adresse (25 décembre 2026). Et un numéro de téléphone déclaré,
 * jamais vérifié, n'ouvre aucun compte existant.
 */
import express from 'express';
import request from 'supertest';

const mockComptes = new Map<string, any>();
const mockCodes: any[] = [];
const mockPareil = (a: any, b: any) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();

jest.mock('../lib/prisma', () => ({ prisma: {
  user: {
    findUnique: jest.fn(async ({ where }: any) => {
      const [cle, v] = Object.entries(where)[0];
      return [...mockComptes.values()].find((u) => u[cle] === v) ?? null;
    }),
    findFirst: jest.fn(async ({ where }: any) => [...mockComptes.values()].find((u) =>
      u.id !== where.NOT?.id
      && (!where.email || mockPareil(u.email, where.email.equals ?? where.email))
      && (!where.pseudo || mockPareil(u.pseudo, where.pseudo.equals))
      && (!where.phoneNumber || u.phoneNumber === where.phoneNumber)) ?? null),
    update: jest.fn(async ({ where, data }: any) => Object.assign(mockComptes.get(where.id), data)),
  },
  otpCode: {
    findFirst: jest.fn(async ({ where }: any) =>
      mockCodes.find((c) => c.phoneNumber === where.phoneNumber && !c.used && where.code.in.includes(c.code)) ?? null),
    updateMany: jest.fn(async ({ where }: any) => {
      const c = mockCodes.find((x) => x.id === where.id && !x.used);
      if (c) c.used = true;
      return { count: c ? 1 : 0 };
    }),
  },
  refreshToken: { create: jest.fn(async () => ({})) },
} }));
jest.mock('../middleware/auth.middleware', () => {
  const passer = (req: any, _res: any, next: any) => { req.userId = 'moi'; next(); };
  return { authMiddleware: passer, optionalAuthMiddleware: passer };
});

process.env.JWT_SECRET = 'essai-acces';
process.env.JWT_REFRESH_SECRET = 'essai-rafraichissement';

import authRoutes from '../routes/auth.routes';
import profileRoutes from '../routes/profile.routes';
import { AuthService } from '../services/auth.service';

const app = express().use(express.json()).use('/auth', authRoutes).use('/profile', profileRoutes);
const moi = () => mockComptes.get('moi');
const code = (destinataire: string) =>
  mockCodes.push({ id: `c${mockCodes.length}`, phoneNumber: destinataire, code: '123456', used: false });

beforeEach(() => {
  mockComptes.clear();
  mockCodes.length = 0;
  mockComptes.set('moi', { id: 'moi', pseudo: 'Moi', email: 'moi@exemple.com', emailVerified: true,
    phoneNumber: '+22670000000', phoneVerified: true, isActive: true, createdAt: new Date() });
  mockComptes.set('autre', { id: 'autre', pseudo: 'Autre', email: 'Autre@Exemple.com', emailVerified: true,
    phoneNumber: '+22671111111', phoneVerified: false, isActive: true, createdAt: new Date() });
});

describe('PATCH /profile', () => {
  it('refuse une nouvelle adresse, et n\'enregistre rien du formulaire', async () => {
    const r = await request(app).patch('/profile').send({ first_name: 'Awa', email: 'victime@exemple.com' });
    expect(r.status).toBe(422);
    expect(r.body.code).toBe('EMAIL_A_VERIFIER');
    expect(moi().email).toBe('moi@exemple.com');
    expect(moi().firstName).toBeUndefined();
  });

  it('accepte le formulaire habituel, qui renvoie l\'adresse actuelle', async () => {
    const r = await request(app).patch('/profile').send({ first_name: 'Awa', email: ' Moi@exemple.com ' });
    expect(r.status).toBe(200);
    expect(moi()).toMatchObject({ firstName: 'Awa', email: 'moi@exemple.com' });
  });

  it('un nouveau numéro n\'est plus vérifié ; le même le reste', async () => {
    await request(app).patch('/profile').send({ phone_number: '+22670000000' });
    expect(moi().phoneVerified).toBe(true);
    await request(app).patch('/profile').send({ phone_number: '+22672222222' });
    expect(moi()).toMatchObject({ phoneNumber: '+22672222222', phoneVerified: false });
  });
});

describe('POST /auth/link-email', () => {
  const lier = (email: string, otp = '123456') => request(app).post('/auth/link-email').send({ email, otp });

  it('avec le bon code, l\'adresse change, rangée en minuscules', async () => {
    code('Neuf@Exemple.com');
    expect((await lier('Neuf@Exemple.com')).status).toBe(200);
    expect(moi()).toMatchObject({ email: 'neuf@exemple.com', emailVerified: true });
  });

  it('un mauvais code répond 422, jamais 401, et ne change rien', async () => {
    code('neuf2@exemple.com');
    const r = await lier('neuf2@exemple.com', '000000');
    expect(r.status).toBe(422);
    expect(moi().email).toBe('moi@exemple.com');
  });

  it('un code reçu pour une adresse n\'en valide pas une autre', async () => {
    code('neuf3@exemple.com');
    expect((await lier('victime@exemple.com')).status).toBe(422);
    expect(moi().email).toBe('moi@exemple.com');
  });

  it('l\'adresse d\'un autre compte est refusée, même écrite autrement', async () => {
    code('autre@exemple.com');
    expect((await lier('autre@exemple.com')).status).toBe(409);
    expect(moi().email).toBe('moi@exemple.com');
  });

  it('sans le code, rien ne dit si l\'adresse est prise', async () => {
    const prise = await lier('autre@exemple.com', '999999');
    const libre = await lier('personne@exemple.com', '999999');
    expect([prise.status, prise.body.message]).toEqual([libre.status, libre.body.message]);
  });
});

describe('connexion par téléphone', () => {
  it('un numéro déclaré mais jamais vérifié n\'ouvre pas le compte qui le porte', async () => {
    code('+22671111111');
    await expect(new AuthService().verifyOtp('+22671111111', '123456')).rejects.toThrow("n'a pas été vérifié");
    expect(mockComptes.get('autre').phoneVerified).toBe(false);
  });
});
