/** Un jeton de session d'une autre forme est refusé sans rien dire du code (25 décembre 2026). */
import express from 'express';
import request from 'supertest';

const refreshToken = jest.fn();
jest.mock('../services/auth.service', () => ({
  __esModule: true,
  AuthService: class { refreshToken(...a: unknown[]) { return refreshToken(...a); } },
}));

import * as AuthController from '../controllers/auth.controller';

it('refuse un nombre, une liste ou un objet avant d\'interroger la base', async () => {
  const app = express();
  app.use(express.json());
  app.post('/refresh', AuthController.refreshToken);
  for (const v of [5, ['a'], { a: 1 }, '', null, undefined]) {
    const r = await request(app).post('/refresh').send({ refresh_token: v });
    expect(r.status).toBe(400);
    expect(r.body.message).toBe('Token de rafraîchissement manquant.');
  }
  expect(refreshToken).not.toHaveBeenCalled();
});
