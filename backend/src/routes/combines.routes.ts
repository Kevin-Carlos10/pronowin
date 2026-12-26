import { Router } from 'express';
import { AuthRequest, optionalAuthMiddleware } from '../middleware/auth.middleware';
import { listerCombinesPublics } from '../services/combines_publies.service';
import { repondreErreur } from '../utils/erreurs';

/**
 * Les combinés publiés par l'équipe (11 décembre 2026), ouverts aux invités :
 * le code coupon ne part qu'aux abonnés Premium (combines_publies.service.ts).
 */
const r = Router();

r.get('/', optionalAuthMiddleware, async (req: AuthRequest, res) => {
  try {
    res.json(await listerCombinesPublics(req.userId));
  } catch (e: any) { repondreErreur(res, e); }
});

export default r;
