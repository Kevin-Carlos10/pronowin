import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.middleware';
import { valider } from '../middleware/valider';
import { profilMaj } from '../schemas/entrees';
import * as C from '../controllers/profile.controller';
import { getProfile, updateProfile, getStats } from '../controllers/profile.controller';

const r = Router();
r.use(authMiddleware);
r.get   ('/',      getProfile);    // GET  /profile
r.patch ('/',      valider({ body: profilMaj }), updateProfile); // PATCH /profile
r.get   ('/stats', getStats);      // GET  /profile/stats
r.get   ('/notification-prefs', C.getNotificationPrefs);    // GET   /profile/notification-prefs
r.patch ('/notification-prefs', C.updateNotificationPrefs); // PATCH /profile/notification-prefs
r.patch ('/avatar', C.updateAvatar);                        // PATCH /profile/avatar
r.delete('/',      C.deleteAccount); // DELETE /profile  (droit à l'oubli RGPD)
export default r;
