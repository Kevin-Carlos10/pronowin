import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.middleware';
import { valider } from '../middleware/valider';
import { codeParrainage, retraitParrainage } from '../schemas/entrees';
import * as C from '../controllers/referral.controller';

const r = Router();
r.use(authMiddleware);
r.get ('/',           C.getStats);
r.post('/apply-code', valider({ body: codeParrainage }),    C.applyCode);
r.post('/withdraw',   valider({ body: retraitParrainage }), C.requestWithdrawal);
r.get ('/history',    C.getHistory);

export default r;

