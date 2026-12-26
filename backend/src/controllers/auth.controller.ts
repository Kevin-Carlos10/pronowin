import { listerSessions } from '../services/sessions.service';
import { Request, Response } from 'express';
import { prisma } from '../lib/prisma';
import { body, validationResult } from 'express-validator';
import { AuthService } from '../services/auth.service';
import { AuthRequest } from '../middleware/auth.middleware';
// bcryptjs, comme le reste de l'API : deux implémentations de la même
// primitive cohabitaient, dont une native à recompiler à chaque montée de
// version de Node (constat S5). Les empreintes sont compatibles.
import bcrypt from 'bcryptjs';
import { updateStreak, getStreak } from '../services/streak.service';
import { ErreurMetier, repondreErreur } from '../utils/erreurs';
import { journal } from '../utils/logger';

const authService = new AuthService();

// ─── Protection brute-force OTP par numéro de téléphone ──────────────────────
// Indépendant du rate-limit global (qui est par IP) — ici on track par phone.
interface OtpAttempts { count: number; resetAt: number; blockedUntil?: number; }
const _otpAttempts = new Map<string, OtpAttempts>();
const OTP_MAX_ATTEMPTS = 5;        // 5 tentatives échouées
const OTP_WINDOW_MS    = 10 * 60 * 1000;   // sur 10 minutes
const OTP_BLOCK_MS     = 15 * 60 * 1000;   // blocage 15 minutes

function _checkOtpBrute(phone: string): { blocked: boolean; message?: string } {
  const now  = Date.now();
  const rec  = _otpAttempts.get(phone);
  if (!rec) return { blocked: false };
  if (rec.blockedUntil && now < rec.blockedUntil) {
    const wait = Math.ceil((rec.blockedUntil - now) / 60000);
    return { blocked: true, message: `Trop de tentatives. Réessayez dans ${wait} minute(s).` };
  }
  if (now > rec.resetAt) { _otpAttempts.delete(phone); return { blocked: false }; }
  return { blocked: false };
}

function _recordOtpFailure(phone: string): void {
  const now = Date.now();
  const rec = _otpAttempts.get(phone) ?? { count: 0, resetAt: now + OTP_WINDOW_MS };
  rec.count++;
  if (rec.count >= OTP_MAX_ATTEMPTS) {
    rec.blockedUntil = now + OTP_BLOCK_MS;
    journal.warn(`[OTP] Brute-force détecté pour ${phone} — bloqué 15 min`);
  }
  _otpAttempts.set(phone, rec);
}

function _clearOtpAttempts(phone: string): void {
  _otpAttempts.delete(phone);
}


// ─── Validateurs ─────────────────────────────────────────────────────────────
export const sendOtpValidators = [
  body('phone_number')
    .notEmpty().withMessage('Numéro de téléphone requis.')
    .matches(/^\+?[1-9]\d{7,14}$/).withMessage('Format de numéro invalide.'),
];

export const verifyOtpValidators = [
  body('phone_number').notEmpty().withMessage('Numéro requis.'),
  body('otp').isLength({ min: 6, max: 6 }).withMessage('OTP invalide (6 chiffres).'),
];

export const emailOtpValidators = [
  body('email').isEmail().withMessage('Email invalide.'),
];

export const verifyEmailOtpValidators = [
  body('email').isEmail().withMessage('Email invalide.'),
  body('otp').isLength({ min: 6, max: 6 }).withMessage('OTP invalide (6 chiffres).'),
];

// ─── Controllers ─────────────────────────────────────────────────────────────
export async function sendOtp(req: Request, res: Response): Promise<void> {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    res.status(422).json({ message: errors.array()[0].msg });
    return;
  }

  // Vérifier le brute-force avant d'envoyer (évite de spammer le SMS provider)
  const bruteCheck = _checkOtpBrute(req.body.phone_number);
  if (bruteCheck.blocked) {
    res.status(429).json({ message: bruteCheck.message });
    return;
  }

  try {
    await authService.sendOtp(req.body.phone_number);
    res.json({ message: 'Code OTP envoyé sur WhatsApp.' });
  } catch (error: any) {
    repondreErreur(res, error);
  }
}

export async function verifyOtp(req: Request, res: Response): Promise<void> {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    res.status(422).json({ message: errors.array()[0].msg });
    return;
  }

  // Vérifier le brute-force
  const bruteCheck = _checkOtpBrute(req.body.phone_number);
  if (bruteCheck.blocked) {
    res.status(429).json({ message: bruteCheck.message });
    return;
  }

  try {
    const result = await authService.verifyOtp(req.body.phone_number, req.body.otp);
    // Succès → réinitialiser le compteur
    _clearOtpAttempts(req.body.phone_number);
    // Mettre à jour le streak (fire-and-forget pour ne pas bloquer la réponse)
    const streakResult = await updateStreak(result.user.id).catch(() => null);
    res.json({
      user:          _formatUser(result.user),
      access_token:  result.access_token,
      refresh_token: result.refresh_token,
      streak:        streakResult,
    });
  } catch (error: any) {
    // Échec → incrémenter le compteur
    _recordOtpFailure(req.body.phone_number);
    res.status(401).json({ message: error.message ?? 'Vérification OTP échouée.' });
  }
}

export async function sendEmailOtp(req: Request, res: Response): Promise<void> {
  const errors = validationResult(req);
  if (!errors.isEmpty()) { res.status(422).json({ message: errors.array()[0].msg }); return; }
  const bruteCheck = _checkOtpBrute(req.body.email);
  if (bruteCheck.blocked) { res.status(429).json({ message: bruteCheck.message }); return; }
  try {
    const { isNewUser } = await authService.sendEmailOtp(req.body.email);
    res.json({ message: 'Code OTP envoyé par email.', isNewUser });
  } catch (e: any) {
    // Un quota atteint n'est pas une panne : le dire en 500 ferait croire à
    // l'utilisateur que le serveur est cassé, et l'inviterait à réessayer.
    // `repondreErreur` respecte le statut porté par l'erreur.
    repondreErreur(res, e);
  }
}

export async function verifyEmailOtp(req: Request, res: Response): Promise<void> {
  const errors = validationResult(req);
  if (!errors.isEmpty()) { res.status(422).json({ message: errors.array()[0].msg }); return; }
  const bruteCheck = _checkOtpBrute(req.body.email);
  if (bruteCheck.blocked) { res.status(429).json({ message: bruteCheck.message }); return; }
  try {
    const result = await authService.verifyEmailOtp(req.body.email, req.body.otp);
    _clearOtpAttempts(req.body.email);
    const streakResult = await updateStreak(result.user.id).catch(() => null);
    res.json({
      user:          _formatUser(result.user),
      access_token:  result.access_token,
      refresh_token: result.refresh_token,
      streak:        streakResult,
    });
  } catch (e: any) {
    _recordOtpFailure(req.body.email);
    res.status(401).json({ message: e.message ?? 'Vérification OTP échouée.' });
  }
}

// ─── Connexion Google ────────────────────────────────────────────────────────

export const googleLoginValidators = [
  body('id_token').isString().notEmpty().withMessage('Jeton Google requis.'),
];

export async function googleLogin(req: Request, res: Response): Promise<void> {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    res.status(422).json({ message: errors.array()[0].msg });
    return;
  }

  try {
    // Même contrat de réponse que verifyEmailOtp : le client ne fait aucune
    // différence entre les deux chemins d'authentification.
    const result = await authService.loginWithGoogle(req.body.id_token);
    const streakResult = await updateStreak(result.user.id).catch(() => null);
    res.json({
      user:          _formatUser(result.user),
      access_token:  result.access_token,
      refresh_token: result.refresh_token,
      streak:        streakResult,
    });
  } catch (e: any) {
    res.status(401).json({ message: e.message ?? 'Connexion Google échouée.' });
  }
}

/** POST /auth/apple — même contrat de réponse que Google et l'e-mail. */
export async function appleLogin(req: Request, res: Response): Promise<void> {
  try {
    const b = req.body;
    const result = await authService.loginWithApple({
      identityToken:     b.identity_token,
      nonce:             b.nonce,
      authorizationCode: b.authorization_code,
      givenName:         b.given_name,
      familyName:        b.family_name,
    });
    const streakResult = await updateStreak(result.user.id).catch(() => null);
    res.json({
      user:          _formatUser(result.user),
      access_token:  result.access_token,
      refresh_token: result.refresh_token,
      streak:        streakResult,
    });
  } catch (e: any) {
    if (e?.message === 'Jeton Apple invalide.') {
      res.status(401).json({ message: e.message }); return;
    }
    repondreErreur(res, e);
  }
}

// ─── Liaison de compte ────────────────────────────────────────────────────────

export async function linkPhone(req: AuthRequest, res: Response): Promise<void> {
  const { phone_number, otp } = req.body;
  if (!phone_number || !otp) {
    res.status(422).json({ message: 'Numéro de téléphone et code OTP requis.' }); return;
  }
  const bruteCheck = _checkOtpBrute(phone_number);
  if (bruteCheck.blocked) { res.status(429).json({ message: bruteCheck.message }); return; }
  try {
    const result = await authService.linkPhone(req.userId!, phone_number, otp);
    _clearOtpAttempts(phone_number);
    res.json({ message: 'Numéro de téléphone lié avec succès.', user: _formatUser(result.user) });
  } catch (e: any) {
    _recordOtpFailure(phone_number);
    res.status(e.message.includes('déjà') ? 409 : 401).json({ message: e.message });
  }
}

export async function linkEmail(req: AuthRequest, res: Response): Promise<void> {
  const { email, otp } = req.body;
  const bruteCheck = _checkOtpBrute(email);
  if (bruteCheck.blocked) { res.status(429).json({ message: bruteCheck.message }); return; }
  try {
    const result = await authService.linkEmail(req.userId!, email, otp);
    _clearOtpAttempts(email);
    res.json({ message: 'Email lié avec succès.', user: _formatUser(result.user) });
  } catch (e: any) {
    // Un code refusé est une saisie à corriger (422), pas une session perdue :
    // sur un 401, l'application rafraîchit sa session et rejoue la demande.
    if (e instanceof ErreurMetier && e.statut === 422) _recordOtpFailure(email);
    repondreErreur(res, e);
  }
}

export async function refreshToken(req: Request, res: Response): Promise<void> {
  const refresh_token = req.body?.refresh_token;
  if (typeof refresh_token !== 'string' || !refresh_token) {
    res.status(400).json({ message: 'Token de rafraîchissement manquant.' });
    return;
  }
  try {
    const result = await authService.refreshToken(refresh_token);
    res.json(result);
  } catch (error: any) {
    res.status(401).json({ message: error.message });
  }
}

export async function getProfile(req: AuthRequest, res: Response): Promise<void> {
  const user = await prisma.user.findUnique({ where: { id: req.userId } });
  if (!user) { res.status(404).json({ message: 'Utilisateur introuvable.' }); return; }
  res.json(_formatUser(user));
}

export async function getStreakHandler(req: AuthRequest, res: Response): Promise<void> {
  try {
    const data = await getStreak(req.userId!);
    res.json(data);
  } catch (e: any) { repondreErreur(res, e); }
}

export async function logout(req: AuthRequest, res: Response): Promise<void> {
  // Sans try : une erreur ici n'était attrapée par personne, et la requête
  // restait sans réponse jusqu'au délai de l'application.
  try {
    const { refresh_token, fcm_token } = req.body ?? {};
    await authService.logout(req.userId!, refresh_token, fcm_token);
    res.json({ message: 'Déconnexion réussie.' });
  } catch (e: any) { repondreErreur(res, e); }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────
function _formatUser(user: any) {
  return {
    id:                     user.id,
    phone_number:           user.phoneNumber,
    email:                  user.email,
    pseudo:                 user.pseudo,
    first_name:             user.firstName ?? null,
    last_name:              user.lastName  ?? null,
    birth_date:             user.birthDate ?? null,
    avatar_url:             user.avatarUrl,
    country_code:           user.countryCode,
    subscription_plan:      user.subscriptionPlan,
    subscription_expires_at:user.subscriptionExpiresAt,
    referral_code:          user.referralCode,
    referral_earnings:      user.referralEarnings,
    phone_verified:         user.phoneVerified  ?? false,
    email_verified:         user.emailVerified  ?? false,
    created_at:             user.createdAt,
    accepted_terms_at:      user.acceptedTermsAt ?? null,
    terms_version:          user.termsVersion    ?? 1,
  };
}

const CURRENT_TERMS_VERSION = parseInt(process.env.TERMS_VERSION ?? '1', 10);

export async function acceptTerms(req: AuthRequest, res: Response): Promise<void> {
  try {
    const user = await prisma.user.update({
      where: { id: req.userId! },
      data:  { acceptedTermsAt: new Date(), termsVersion: CURRENT_TERMS_VERSION } as any,
    });
    res.json({ accepted_terms_at: user.acceptedTermsAt, terms_version: CURRENT_TERMS_VERSION });
  } catch (e: any) {
    repondreErreur(res, e);
  }
}

// ─── AJOUT : Controller pour créer le tout premier Admin ──────────────────────
export async function createAdmin(req: Request, res: Response): Promise<void> {
  try {
    const { email, password, name, role } = req.body;

    // 1. Validation de base des données reçues
    if (!email || !password || !name) {
      res.status(400).json({ message: 'Champs requis manquants : email, password ou name.' });
      return;
    }

    // 2. Vérifier si l'email existe déjà dans la table Admin
    const existingAdmin = await prisma.admin.findUnique({ where: { email } });
    if (existingAdmin) {
      res.status(400).json({ message: 'Cet email d\'administrateur est déjà utilisé.' });
      return;
    }

    // 3. Hasher le mot de passe de manière sécurisée
    const hashedPassword = await bcrypt.hash(password, 10);

    // 4. Déterminer le rôle (par défaut : analyst, ou super_admin si spécifié)
    let adminRole: 'super_admin' | 'analyst' = 'analyst';
    if (role === 'super_admin') {
      adminRole = 'super_admin';
    }

    // 5. Insertion propre dans la table "admins"
    const newAdmin = await prisma.admin.create({
      data: {
        email,
        passwordHash: hashedPassword,
        name,
        role: adminRole,
        isActive: true,
      },
    });

    // 6. Réponse de succès (sans renvoyer le hash du mot de passe)
    res.status(201).json({
      message: 'Compte Administrateur créé avec succès !',
      admin: {
        id: newAdmin.id,
        email: newAdmin.email,
        name: newAdmin.name,
        role: newAdmin.role,
        is_active: newAdmin.isActive,
        created_at: newAdmin.createdAt,
      },
    });

  } catch (error: any) {
    repondreErreur(res, error);
  }
}

/** Lecture POST : le jeton de compatibilité ne doit jamais figurer dans l'URL. */
export async function listSessions(req: AuthRequest, res: Response): Promise<void> {
  const token = req.body?.refresh_token;
  if (token != null && (typeof token !== 'string' || token.length > 4096)) {
    res.status(400).json({ message: 'Requête invalide.' }); return;
  }
  try {
    const sessions = await listerSessions(req.userId!, req.sessionId, token, req.headers);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ sessions });
  } catch (e) { repondreErreur(res, e); }
}
