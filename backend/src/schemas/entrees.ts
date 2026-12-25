import { z } from 'zod';

import { booleen, identifiant, nombre, nombreFacultatif, texteFacultatif } from '../middleware/valider';
import { POURCENTAGE_MAX, POURCENTAGE_MIN } from '../utils/confiance';

/**
 * Schémas d'entrée des routes sensibles (constat S3). Les autres routes
 * suivront : chaque nouveau schéma remplace des contrôles écrits à la main
 * dans un contrôleur.
 */

const Maj = (libelle: string) => libelle.charAt(0).toUpperCase() + libelle.slice(1);
const cote = (libelle: string) => nombre(libelle).refine((n) => n >= 1, `${Maj(libelle)} vaut au moins 1.`);
const coteFacultative = (libelle: string) =>
  nombreFacultatif(libelle).refine((n) => n === undefined || n >= 1, `${Maj(libelle)} vaut au moins 1.`);

/** POST /pronostics/admin/pronostic — le formulaire du panneau. */
export const pronosticAdmin = z.object({
  match_id:         identifiant('le match'),
  prediction_type:  identifiant('le type de pronostic'),
  prediction_label: z.string({ required_error: 'Indiquez le libellé du pronostic.' })
    .trim().min(1, 'Indiquez le libellé du pronostic.').max(200),
  market_name:      texteFacultatif(120),
  market_value:     texteFacultatif(120),
  // Cotes du match : absentes, elles valent 0 (« non renseignée ») comme en
  // base ; présentes, ce sont des cotes.
  odds_home:        coteFacultative('la cote domicile').transform((n) => n ?? 0),
  odds_draw:        coteFacultative('la cote du nul').transform((n) => n ?? 0),
  odds_away:        coteFacultative('la cote extérieur').transform((n) => n ?? 0),
  // Le minimum de publication (1,2) reste vérifié par le service, seul à
  // savoir si le pronostic est publié ; ici, une cote vide ou illisible ne
  // devient plus NaN.
  odds_recommended: cote('la cote conseillée'),
  // L'indice de confiance se saisit en pourcentage. Le niveau 1–5 reste
  // accepté seul (anciens appels) ; quand le pourcentage est là, c'est lui
  // qui fait foi et le niveau en est déduit (src/utils/confiance.ts).
  confidence_pct: nombreFacultatif("l'indice de confiance").refine(
    (n) => n === undefined || (Number.isInteger(n) && n >= POURCENTAGE_MIN && n <= POURCENTAGE_MAX),
    `L'indice de confiance doit être un pourcentage entier de ${POURCENTAGE_MIN} à ${POURCENTAGE_MAX}.`),
  confidence_score: nombreFacultatif('la confiance').refine(
    (n) => n === undefined || (Number.isInteger(n) && n >= 1 && n <= 5),
    'La confiance doit être une note entière de 1 à 5.'),
  analyst_note:     texteFacultatif(4000),
  is_premium:       booleen,
  publish:          booleen,
  // Plusieurs pronostics par match (23 novembre 2026) : le pronostic à
  // modifier, ou un nouveau pronostic pour ce match. Sans l'un ni l'autre,
  // le pronostic principal du match, comme avant.
  pronostic_id:     texteFacultatif(80),
  nouveau:          booleen,
}).refine((b) => b.confidence_pct !== undefined || b.confidence_score !== undefined, {
  message: "Indiquez l'indice de confiance.", path: ['confidence_pct'],
});

/** POST /bankroll/budget */
export const budgetBankroll = z.object({
  total_budget: nombre('le budget').refine((n) => n > 0 && n <= 1e12, 'Budget invalide.'),
  currency:     z.string().trim().toUpperCase().max(8).optional(),
});

/** POST /bankroll/bet */
export const pariBankroll = z.object({
  pronostic_id:  identifiant('le pronostic'),
  staked_amount: nombre('la mise').refine((n) => n > 0, 'La mise doit être positive.'),
  // La cote obtenue chez le bookmaker, facultative (26 novembre 2026) : elle
  // ne sert qu'au calcul de couverture.
  cote_obtenue: nombreFacultatif('la cote').refine(
    (n) => n === undefined || (n > 1 && n <= 1000), 'Cote invalide : entre 1,01 et 1 000.'),
});

/** Une sélection d'un combiné : un pronostic PronoWin, ou une sélection libre. */
const selectionCombine = z.union([
  z.object({ pronostic_id: identifiant('le pronostic') }).strict(),
  z.object({
    libre: z.object({
      match:     z.string({ required_error: 'Indique le match.' }).trim().min(2, 'Indique le match.').max(80),
      selection: z.string({ required_error: 'Indique la sélection.' }).trim().min(2, 'Indique la sélection.').max(80),
      cote:      nombre('la cote').refine((n) => n >= 1.01 && n <= 1000, 'Cote invalide : entre 1,01 et 1 000.'),
    }).strict(),
  }).strict(),
]);
const selectionsCombine = z.array(selectionCombine, { required_error: 'Ajoute les sélections du combiné.' })
  .min(2, 'Un combiné compte au moins 2 sélections.').max(10, 'Un combiné compte au plus 10 sélections.');

/** POST /bankroll/combines/apercu (27 novembre 2026). */
export const apercuCombineBankroll = z.object({ selections: selectionsCombine });

/** POST /bankroll/combines — la mise est celle de l'aperçu, vérifiée à nouveau. */
export const combineBankroll = z.object({
  selections:    selectionsCombine,
  staked_amount: nombre('la mise').refine((n) => n > 0, 'La mise doit être positive.'),
});

/** POST /bankroll/combines/:id/selections/:selectionId/resultat — une sélection libre. */
export const resultatSelectionLibre = z.object({
  result: z.enum(['WIN', 'LOSS', 'PUSH']).nullable(),
});

/** POST /bankroll/couvertures — « J'ai couvert » : la mise sur l'inverse. */
export const couvertureBankroll = z.object({
  pari_id:    identifiant('la mise').optional(),
  combine_id: identifiant('le combiné').optional(),
  mise:       nombre('la mise').refine((n) => n > 0 && n <= 1e12, 'La mise doit être positive.'),
  cote:       nombre('la cote').refine((n) => n >= 1.01 && n <= 1000, 'Cote invalide : entre 1,01 et 1 000.'),
  strategie:  z.enum(['gain_egal', 'mise_remboursee', 'libre']).optional(),
}).refine((v) => !v.pari_id !== !v.combine_id, 'Indique la mise ou le combiné à couvrir.');

/** POST /bankroll/bet/:id/confirmer — sans montant : « oui, c'est bien elle ». */
export const confirmationMise = z.object({
  mise_reelle: nombreFacultatif('la mise réelle').refine(
    (n) => n === undefined || (n >= 0 && n <= 1e12), 'Mise invalide.'),
});

/** POST /auth/apple — ce que renvoie « Se connecter avec Apple » sur le téléphone. */
export const connexionApple = z.object({
  identity_token:     z.string({ required_error: 'Jeton Apple requis.' }).min(20, 'Jeton Apple requis.').max(10000),
  // Le nonce brut : le jeton porte son empreinte. Sans lui, un jeton
  // intercepté pourrait être rejoué.
  nonce:              z.string({ required_error: 'Nonce requis.' }).min(16, 'Nonce requis.').max(200),
  authorization_code: texteFacultatif(2000),
  given_name:         texteFacultatif(80),
  family_name:        texteFacultatif(80),
});

/** Un texte du profil : absent ou nul reste « non fourni », le contrôleur dit ce qui manque. */
const texteProfil = (libelle: string, max: number) =>
  z.string({ invalid_type_error: `${libelle} : valeur invalide.` })
    .max(max, `${libelle} : valeur trop longue.`).nullish().transform((v) => v ?? undefined);

/**
 * PATCH /profile (25 décembre 2026). Les champs arrivaient sans contrôle de
 * forme : un pseudo envoyé comme un nombre faisait échouer `.trim()`. Les
 * règles (longueur du pseudo, âge, unicité) restent dans le contrôleur.
 */
export const profilMaj = z.object({
  pseudo:       texteProfil('Pseudo', 60),
  email:        texteProfil('Adresse e-mail', 254),
  phone_number: texteProfil('Numéro de téléphone', 30),
  first_name:   texteProfil('Prénom', 80),
  last_name:    texteProfil('Nom', 80),
  birth_date:   texteProfil('Date de naissance', 40),
  country_code: texteProfil('Pays', 3),
});

/** POST /auth/link-email — la nouvelle adresse, et le code qui y a été envoyé. */
export const liaisonEmail = z.object({
  email: z.string({ required_error: 'Adresse e-mail et code requis.', invalid_type_error: 'Adresse e-mail invalide.' })
    .trim().max(254, 'Adresse e-mail invalide.').email('Adresse e-mail invalide.'),
  otp:   z.string({ required_error: 'Adresse e-mail et code requis.', invalid_type_error: 'Code invalide (6 chiffres).' })
    .trim().regex(/^\d{6}$/, 'Code invalide (6 chiffres).'),
});

/** POST /referral/apply-code */
export const codeParrainage = z.object({
  referral_code: z.string({ required_error: 'Code parrainage requis.', invalid_type_error: 'Code parrainage requis.' })
    .trim().min(1, 'Code parrainage requis.').max(40, 'Code parrainage invalide.'),
});

/**
 * POST /referral/withdraw (25 décembre 2026). Le montant passait par
 * `parseFloat` : « abc » donnait NaN, et ni `gains < NaN` ni `NaN < minimum`
 * ne sont vrais — les deux contrôles de solde laissaient passer, seule la base
 * refusait. Un montant est ici un nombre fini, ou la demande s'arrête.
 */
export const retraitParrainage = z.object({
  amount: nombre('le montant').refine((n) => n >= 1 && n <= 1e9, 'Montant invalide.'),
  method: z.string({ invalid_type_error: 'Moyen de paiement invalide.' })
    .trim().regex(/^[a-z0-9_]{1,40}$/i, 'Moyen de paiement invalide.').optional(),
  phone:  z.string({ invalid_type_error: 'Numéro de téléphone invalide.' })
    .trim().max(30, 'Numéro de téléphone invalide.').optional(),
  use_as_credit: booleen,
}).refine((r) => r.use_as_credit || (r.phone ?? '').replace(/\D/g, '').length >= 7, {
  message: 'Numéro de téléphone invalide.', path: ['phone'],
});

/** POST /notifications/register-token */
export const jetonNotification = z.object({
  fcm_token: z.string({ required_error: 'fcm_token requis.', invalid_type_error: 'fcm_token requis.' })
    .trim().min(1, 'fcm_token requis.').max(4096, 'fcm_token requis.'),
  platform:  z.enum(['android', 'ios']).catch('android'),
});

/** POST /moderation/signalements — un membre signale un commentaire. */
export const signalementCommentaire = z.object({
  comment_id: identifiant('le commentaire'),
  motif:      z.enum(['spam', 'insulte', 'haine', 'sexuel', 'autre'], {
    errorMap: () => ({ message: 'Motif de signalement inconnu.' }),
  }),
  detail:     texteFacultatif(500),
});

/**
 * POST /support/avis — « Donne-nous ton avis ». Les longueurs du message sont
 * vérifiées par le service, qui les dit en clair.
 */
export const avisUtilisateur = z.object({
  message:      z.string({ required_error: 'Écris ton message.', invalid_type_error: 'Message invalide.' }).max(4000, 'Message trop long.'),
  email:        texteFacultatif(254),
  image_base64: z.string().max(7_000_000, 'Capture trop lourde (5 Mo au plus).').optional().nullable(),
  plateforme:   texteFacultatif(20),
  version_app:  texteFacultatif(40),
});

/** POST /moderation/blocages — un membre en bloque un autre. */
export const blocageMembre = z.object({
  user_id: identifiant('le membre'),
});

/** POST /admin/moderation/commentaires/:commentId — la décision du panneau. */
export const decisionModeration = z.object({
  decision: z.enum(['retenir', 'rejeter'], {
    errorMap: () => ({ message: 'Décision attendue : retenir ou rejeter.' }),
  }),
});
