import { Router } from 'express';
import { AuthRequest, optionalAuthMiddleware } from '../middleware/auth.middleware';
import { listerMontantesPubliques } from '../services/montantes.service';
import { repondreErreur } from '../utils/erreurs';

/**
 * Les montantes de l'équipe (13 décembre 2026), ouvertes aux invités : le
 * code coupon de chaque palier ne part qu'aux abonnés Premium
 * (montantes.service.ts).
 */
const r = Router();

r.get('/', optionalAuthMiddleware, async (req: AuthRequest, res) => {
  try {
    res.json(await listerMontantesPubliques(req.userId));
  } catch (e: any) { repondreErreur(res, e); }
});

export default r;
