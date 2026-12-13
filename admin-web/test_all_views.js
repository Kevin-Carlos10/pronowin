/**
 * Test EJS compilation — toutes les vues du panel admin
 * node test_all_views.js
 */
const ejs  = require('ejs');
const path = require('path');

const base = {
  isMain: true,
  adminName: 'Carlos', adminRole: 'superadmin', adminUsername: 'carlos',
  hasPerm: () => true,
  relTime: () => 'il y a 5min',
  success: null, error: null,
  // Meme fonction que celle injectee par res.locals en service : les vues la
  // recoivent du serveur, le harnais doit la fournir aussi, sinon _perm_table
  // rendrait ici avec une regle differente de celle en production.
  niveauAccorde: require('./lib/permissions').niveauAccorde,
  // Idem : injectee par res.locals en service.
  MARCHES_FR: require('./lib/marches').MARCHES_FR,
  STATUTS_FR: Object.fromEntries(require('../backend/src/i18n/football').catalog.statuses.flatMap(s => [s.en, ...s.aliases].map(k => [k, s.fr]))),
};

// Les `icon:` doivent rester des identifiants du sprite (views/_icons.ejs),
// comme dans server.js : les vues les injectent dans <use href="#ic-...">.
// _check_icons.js vérifie que ces valeurs correspondent bien à un symbole.
const SEGMENTS = [
  { key: 'all',         label: 'Tous',     icon: 'users',   desc: 'Tout le monde' },
  { key: 'premium',     label: 'Premium',  icon: 'crown',   desc: 'Abonnés' },
  { key: 'free',        label: 'Gratuit',  icon: 'user',    desc: 'Non-abonnés' },
  { key: 'active_30',   label: 'Actifs',   icon: 'dot',     desc: '< 30j' },
  { key: 'inactive_30', label: 'Inactifs', icon: 'sleep',   desc: '> 30j' },
  { key: 'new_7',       label: 'Nouveaux', icon: 'sparkle', desc: '< 7j' },
];

// Le vrai catalogue, pas une copie : le stub local n'avait qu'une entrée et pas
// de clé `icon`, si bien que neuf libellés sur dix n'étaient jamais rendus.
const { PERMISSIONS } = require('./lib/permissions');

const { ACTION_LABELS, CATEGORIES } = require('./lib/action_labels');

const TUT_CATEGORIES = ['bases', 'valuebet', 'bankroll', 'strategie'];
const TUT_LEVELS     = ['beginner', 'intermediate', 'advanced'];

const now = new Date().toISOString();

/** Fenêtre de 7 jours au format ISO, comme la route la construit. */
function _septDerniersJours() {
  const j = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    j.push(d.toISOString().slice(0, 10));
  }
  return j;
}

const fakeUser = {
  id: 'u1', pseudo: 'JohnDoe', phoneNumber: '0701234567', email: 'john@ex.com',
  isPremium: true, isBanned: false, isActive: true, createdAt: now,
  balance: 25000, referralCount: 3, referralEarnings: 5000,
  premiumExpiresAt: new Date(Date.now() + 86400000 * 15).toISOString(),
};

const fakeTx = {
  id: 'tx1', type: 'withdrawal', amount: 25000, status: 'completed',
  paymentMethod: 'orange_money', xbetId: 'XB123', senderPhone: '070',
  adminNote: 'OK', createdAt: now, processedAt: now,
  user: { id: 'u1', pseudo: 'JohnDoe', phoneNumber: '070' },
};

const fakeLog = {
  id: 'l1', timestamp: now, adminName: 'Carlos', adminUsername: 'carlos',
  action: 'user_banned', target: 'JohnDoe', meta: {}, ip: '127.0.0.1',
};

const fakePro = {
  id: 'm1', matchId: 'm1', homeTeam: 'PSG', awayTeam: 'OM',
  homeLogoUrl: '', awayLogoUrl: '', league: 'Ligue 1', matchDate: now,
  tip: '1', odds: 1.85, stars: 4, label: 'Victoire PSG',
  is_published: true, isPremium: false, type: 'winner',
  // `has_pronostic` et l'`id` du pronostic manquaient.
  //
  // Deux conséquences mesurées : le bouton « Dépublier » (conditionné à
  // `pro.id`) n'apparaissait dans aucun rendu — sa panne était donc invisible —
  // et l'action « vitrine du jour » produisait « /admin/pronostics/daily/ »,
  // sans identifiant. Un jeu d'essai qui ne ressemble pas à l'API ne teste que
  // lui-même.
  has_pronostic: true,
  pronostic: { id: 'p1', tip: '1', odds: 1.85, stars: 4, label: 'V PSG',
               isPremium: false, is_premium: false, type: 'winner',
               is_published: true, is_daily_free: false, result: null },
  createdAt: now, updatedAt: now,
};

const fakeTut = {
  id: 't1', title: 'Tuto 1', authorName: 'Expert', category: 'valuebet',
  level: 'beginner', durationSeconds: 600, thumbnailUrl: '', videoUrl: '',
  isPremium: false, viewCount: 120, rating: 4.2, ratingCount: 15,
  description: 'Description.', createdAt: now, updatedAt: now,
};

const fakeSub = {
  id: 's1', name: 'Jean Dupont', username: 'jean', isActive: true,
  createdAt: now, lastLoginAt: now, permissions: ['users:read'],
};

const fakeArt = {
  id: 'a1', title: 'Test article', slug: 'test-article', summary: 'Résumé',
  content: '<p>Contenu</p>', category: 'news', imageUrl: '',
  isPublished: true, isPinned: false, isPremiumOnly: false,
  authorName: 'Carlos', viewCount: 42, likeCount: 5,
  createdAt: now, updatedAt: now, publishedAt: now,
};

const notifHistory = [{
  title: 'Test notif', body: 'Contenu test', segment: 'all',
  segLabel: 'Tous', sent: 500, adminName: 'Carlos', sentAt: now,
}];
const histStats = { total: 1, totalSent: 500, thisWeek: 1, thisMonth: 1 };

// Versements de gains de parrainage : les compteurs de dépôts ont disparu
// avec le portefeuille dépôt/retrait.
const txStats = {
  total_withdrawals: 57, completed_withdrawals: 15, rejected_withdrawals: 4,
  volume_withdrawals: 320000, pending_count: 3, pending_volume: 45000,
  today_withdrawals: 2, monthly_volume: 1200000,
};

const userStats = {
  total: 1200, premium: 342, banned: 15, active: 980, newWeek: 45,
  suspended: 5, newToday: 3, newMonth: 120, conversion_rate: 28.5,
};

// ── Toutes les vues à tester ───────────────────────────────────────────────────
const views = [

  // ── Connexion ──
  // La page la plus exposée du panel — le seul écran atteignable sans compte —
  // n'avait aucun cas de test. Ses quatre états se dessinent différemment :
  // formulaire nu, échec avec jauge de tentatives, session expirée, blocage.
  ['login (nominal)', 'login', {
    error: null, expired: false, locked: null,
    remaining: 5, maxAttempts: 5, blockedUntilMs: null, username: '',
  }],
  ['login (session expirée)', 'login', {
    error: null, expired: true, locked: null,
    remaining: 5, maxAttempts: 5, blockedUntilMs: null, username: '',
  }],
  ['login (échec, jauge)', 'login', {
    error: 'Identifiants incorrects.', expired: false, locked: null,
    remaining: 2, maxAttempts: 5, blockedUntilMs: null, username: 'carlos',
  }],
  ['login (bloqué)', 'login', {
    error: null, expired: false,
    locked: 'Trop de tentatives. Réessayez dans 12 minutes.',
    remaining: 0, maxAttempts: 5, blockedUntilMs: Date.now() + 12 * 60000, username: 'carlos',
  }],

  // ── Dashboard ──
  // File de travail : elle remplace les « alertes intelligentes », qui ne se
  // declenchaient qu'a partir de 5 preuves et ignoraient les versements.
  ['dashboard (file chargée)', 'dashboard', {
    ...base, page: 'dashboard',
    // L'engagement (25 octobre 2026) : chiffres relevés en production.
    periodeEngagement: 7,
    engagement: {
      jours: 7,
      suivis: { matchs: 6, personnes: 4, nouveaux: 9, nouveauxPersonnes: 3 },
      notifications: { creees: 491, lues: 64, familles: [
        { cle: 'buts', libelle: 'Buts', creees: 147, lues: 21 },
        { cle: 'resultats', libelle: 'Résultats des pronostics', creees: 91, lues: 14 },
        { cle: 'mi_temps', libelle: 'Mi-temps', creees: 31, lues: 3 },
        { cle: 'compositions', libelle: 'Compositions officielles', creees: 29, lues: 2 },
        { cle: 'resume_pret', libelle: 'Résumé prêt', creees: 7, lues: 1 },
      ] },
      contenus: { resumes: 41, avantMatchs: 12 },
      versions: { cible: '1.0.30', comptes: 86, aJour: 2, parCanal: [
        { plateforme: 'android', canal: 'store', comptes: 81, aJour: 0,
          versions: [{ version: '1.0.23', comptes: 48 }, { version: '1.0.18', comptes: 33 }] },
        { plateforme: 'ios', canal: 'store', comptes: 3, aJour: 0, versions: [{ version: '1.0.23', comptes: 3 }] },
        { plateforme: 'android', canal: 'direct', comptes: 2, aJour: 2, versions: [{ version: '1.0.30', comptes: 2 }] },
      ] },
      mobileMoney: { payes: 2, brut: 12000 },
    },
    stats: { totalUsers: 412, premiumUsers: 38, pendingTx: 2, publishedToday: 5, activeUsers: 7 },
    pending: { data: [], total: 2 }, proofs: { data: [], total: 3 },
    activeBansCount: 1, recentBans: [], recentLogs: [],
    settings: { maintenanceMode: true },
    file: [
      { cle:'proofs', urgence:'haute', icone:'crown',
        titre:'3 preuves Premium à valider',
        detail:"La plus ancienne attend depuis 2 jours. Chacune est un abonnement payé qui n'est pas encore actif.",
        action:'Valider', lien:'/admin/abonnements' },
      { cle:'versements', urgence:'normale', icone:'money',
        titre:'2 versements de parrainage à effectuer',
        detail:"Le plus ancien attend depuis 5 h. L'argent n'a pas encore été envoyé au parrain.",
        action:'Traiter', lien:'/admin/transactions' },
      { cle:'vitrine', urgence:'normale', icone:'star',
        titre:"Aucun pronostic gratuit désigné pour aujourd'hui",
        detail:"L'application choisit alors le premier par ordre d'heure de match.",
        action:'Choisir', lien:'/admin/pronostics' },
    ],
  }],
  // Santé du système (constat A7) : tout va bien, puis tout va mal, puis
  // l'API muette — trois rendus qui ne doivent pas se ressembler.
  ['dashboard (santé normale)', 'dashboard', {
    ...base, page: 'dashboard', isMain: true, montrerSante: true,
    stats: { totalUsers: 412, premiumUsers: 38, pendingTx: 0, publishedToday: 5, activeUsers: 7 },
    pending: { data: [], total: 0 }, proofs: { data: [], total: 0 },
    activeBansCount: 0, recentBans: [], recentLogs: [], settings: {}, file: [],
    compteService: { ok: true, configure: true, le: new Date(Date.now() - 5 * 60000).toISOString() },
    sante: {
      api: { demarreLe: new Date(Date.now() - 3 * 3600000).toISOString(), node: 'v24' },
      base: { ok: true, latenceMs: 3 },
      taches: { synchronisation_scores: { derniereReussite: new Date(Date.now() - 90000).toISOString(), dernierEchec: null } },
      quotaFootball: { limite: 7500, restant: 5120, releveLe: new Date().toISOString() },
      // Tâches dans pronowin-taches (P1), qui publie normalement.
      processusTaches: { separe: true, silencieux: false,
        demarreLe: new Date(Date.now() - 3 * 3600000).toISOString(), publieLe: new Date(Date.now() - 40000).toISOString() },
      fileStore: { traitee: 12 },
      preuves: { nombre: 0, plusAncienne: null },
      sauvegarde: { derniere: new Date(Date.now() - 9 * 3600000).toISOString(), taille: '2.1M', panneau: true,
                    copieDistante: { distante: new Date(Date.now() - 9 * 3600000).toISOString() } },
    },
  }],
  ['dashboard (santé dégradée)', 'dashboard', {
    ...base, page: 'dashboard', isMain: true, montrerSante: true,
    stats: { totalUsers: 412, premiumUsers: 38, pendingTx: 0, publishedToday: 5, activeUsers: 7 },
    pending: { data: [], total: 0 }, proofs: { data: [], total: 0 },
    activeBansCount: 0, recentBans: [], recentLogs: [], settings: {}, file: [],
    compteService: { ok: false, configure: true, le: new Date().toISOString() },
    sante: {
      api: { demarreLe: new Date().toISOString(), node: 'v24' },
      base: { ok: false, latenceMs: null },
      taches: { synchronisation_scores: { derniereReussite: new Date(Date.now() - 3 * 3600000).toISOString(),
                dernierEchec: new Date().toISOString(), derniereErreur: 'quota épuisé' } },
      quotaFootball: { limite: 7500, restant: 0, releveLe: new Date().toISOString() },
      // Processus des tâches muet depuis 25 minutes.
      processusTaches: { separe: true, silencieux: true,
        demarreLe: new Date(Date.now() - 5 * 3600000).toISOString(), publieLe: new Date(Date.now() - 25 * 60000).toISOString() },
      fileStore: { echec: 2, abandonnee: 1 },
      preuves: { nombre: 4, plusAncienne: new Date(Date.now() - 50 * 3600000).toISOString() },
      sauvegarde: null,
    },
  }],
  // Le fournisseur des données football refuse tout depuis 10 h (7 décembre
  // 2026) : la synchronisation « réussit » quand même, la tuile doit rougir.
  ['dashboard (données football refusées)', 'dashboard', {
    ...base, page: 'dashboard', isMain: true, montrerSante: true,
    stats: { totalUsers: 412, premiumUsers: 38, pendingTx: 0, publishedToday: 0, activeUsers: 7 },
    pending: { data: [], total: 0 }, proofs: { data: [], total: 0 },
    activeBansCount: 0, recentBans: [], recentLogs: [], settings: {}, file: [],
    compteService: { ok: true, configure: true, le: new Date(Date.now() - 5 * 60000).toISOString() },
    sante: {
      api: { demarreLe: new Date(Date.now() - 3 * 3600000).toISOString(), node: 'v24' },
      base: { ok: true, latenceMs: 3 },
      taches: { synchronisation_scores: { derniereReussite: new Date(Date.now() - 30000).toISOString(), dernierEchec: null } },
      quotaFootball: { limite: 7500, restant: 7392, releveLe: new Date().toISOString() },
      fournisseurFootball: {
        refusDepuis: new Date(Date.now() - 10 * 3600000).toISOString(), dernierRefus: new Date().toISOString(),
        derniereReussite: new Date(Date.now() - 10 * 3600000 - 30000).toISOString(),
        motif: 'access : Your subscription has expired', refus: 3589,
        alerteLe: new Date(Date.now() - 10 * 3600000 + 600000).toISOString(),
      },
      processusTaches: { separe: false, silencieux: false, demarreLe: null, publieLe: null },
      fileStore: { traitee: 12 },
      preuves: { nombre: 0, plusAncienne: null },
      sauvegarde: { derniere: new Date(Date.now() - 9 * 3600000).toISOString(), taille: '2.1M', panneau: true,
                    copieDistante: { distante: new Date(Date.now() - 9 * 3600000).toISOString() } },
    },
  }],
  ['dashboard (santé illisible)', 'dashboard', {
    ...base, page: 'dashboard', isMain: true, montrerSante: true,
    stats: { totalUsers: 0, premiumUsers: 0, pendingTx: 0, publishedToday: 0, activeUsers: 0 },
    pending: { data: [], total: 0 }, proofs: { data: [], total: 0 },
    activeBansCount: 0, recentBans: [], recentLogs: [], settings: {}, file: [],
    compteService: null, sante: null,
  }],
  // Double authentification (constat A1) : à activer, active, codes de secours.
  ['profile_2fa (à activer)', 'profile_2fa', {
    ...base, page: 'profile', active: false, secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
    qr: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"></svg>', uri: 'otpauth://totp/x',
    restants: 0, obligatoire: true, doitActiver: true, codesSecours: null, disponible: true,
    success: null, error: null, secoursUtilise: false,
  }],
  ['profile_2fa (active)', 'profile_2fa', {
    ...base, page: 'profile', active: true, secret: null, qr: null, uri: null,
    restants: 2, obligatoire: false, doitActiver: false, codesSecours: null, disponible: true,
    success: null, error: null, secoursUtilise: true,
  }],
  ['profile_2fa (codes de secours)', 'profile_2fa', {
    ...base, page: 'profile', active: true, secret: null, qr: null, uri: null,
    restants: 8, obligatoire: false, doitActiver: false, disponible: true,
    codesSecours: ['a1b2c-3d4e5', 'f6a7b-8c9d0', '11111-22222', '33333-44444', '55555-66666', '77777-88888', '99999-00000', 'abcde-f0123'],
    success: 'Double authentification activée.', error: null, secoursUtilise: false,
  }],
  ['login (code de vérification)', 'login', {
    etape2fa: true, error: 'Code incorrect ou déjà utilisé.', expired: false, locked: null,
    remaining: 5, maxAttempts: 5, blockedUntilMs: null, username: '',
  }],
  ['dashboard (rien à traiter)', 'dashboard', {
    ...base, page: 'dashboard',
    stats: { totalUsers: 412, premiumUsers: 38, pendingTx: 0, publishedToday: 5, activeUsers: 7 },
    pending: { data: [], total: 0 }, proofs: { data: [], total: 0 },
    activeBansCount: 0, recentBans: [], recentLogs: [],
    settings: {}, file: [],
  }],
  ['dashboard', 'dashboard', {
    ...base, page: 'dashboard',
    stats: { totalUsers: 1200, premiumUsers: 342, activeToday: 87, pendingTx: 5, todayDeposits: 12, todayWithdrawals: 3, totalRevenue: 850000, monthRevenue: 120000, newUsersWeek: 45 },
    pending: { data: [fakeTx], total: 5 },
    proofs:  { data: [], total: 0 },
    activeBansCount: 2,
    recentBans: [],
    recentLogs: [fakeLog],
  }],

  // ── Utilisateurs ──
  ['users (liste)', 'users', {
    ...base, page: 'users',
    data: [fakeUser], stats: userStats,
    total: 1200, page: 1, perPage: 20, totalPages: 60,
    search: '', plan: '', status: '', sortBy: 'createdAt',
    date_from: '', date_to: '', min_tx: '',
    activeBanIds: [],
  }],
  ['users (Premium expiré, relance)', 'users', {
    ...base, page: 'users',
    data: [fakeUser], stats: userStats,
    total: 12, page: 1, perPage: 20, totalPages: 1,
    search: '', plan: 'expire', status: '', sortBy: 'createdAt',
    date_from: '', date_to: '', min_tx: '',
    activeBanIds: [],
  }],
  ['users (vide + filtres)', 'users', {
    ...base, page: 'users',
    data: [], stats: userStats,
    total: 0, page: 1, perPage: 20, totalPages: 0,
    search: 'xyz', plan: 'premium', status: 'active', sortBy: 'createdAt',
    date_from: '2024-01-01', date_to: '2024-12-31', min_tx: '5',
    activeBanIds: [],
  }],

  // ── Détail utilisateur ──
  ['user_detail (normal)', 'user_detail', {
    ...base, page: 'users',
    user: fakeUser,
    transactions: [fakeTx],
    subscriptions: [],
    proofs: [],
    referrals: [],
    activeBan: null,
  }],
  ['user_detail (banni)', 'user_detail', {
    ...base, page: 'users',
    user: { ...fakeUser, isBanned: true },
    transactions: [],
    subscriptions: [],
    proofs: [],
    referrals: [],
    activeBan: { reason: 'Fraude', bannedAt: now, bannedBy: 'Carlos', expiresAt: null, active: true, userId: 'u1' },
  }],

  // ── Pronostics ──
  ['pronostics (liste)', 'pronostics', {
    ...base, page: 'pronostics',
    matches: [fakePro], statusFilter: '',
    competition: '', totalMatchs: 3197,
    // Deux « Serie A » : le sélecteur doit les distinguer par le pays, et
    // retomber sur le code quand l'API ne l'a pas fourni.
    visibleLeagues: [
      { leagueCode: 'SA',      league: 'Serie A',        leagueCountry: 'Italy',  isVisible: true },
      { leagueCode: 'AF_71',   league: 'Serie A',        leagueCountry: null,     isVisible: true },
      { leagueCode: 'PL',      league: 'Premier League', leagueCountry: 'England', isVisible: true },
    ],
  }],
  // Vitrine gratuite du jour : les deux etats. La capacite existait de bout en
  // bout mais n'avait aucun ecran — mesure a l'audit : 0 pronostic marque sur 43.
  ['pronostics (vitrine designee)', 'pronostics', {
    ...base, page: 'pronostics',
    matches: [{ ...fakePro, is_published: true, status: 'SCHEDULED',
                pronostic: { ...fakePro.pronostic, is_daily_free: true } }],
    statusFilter: '', competition: '', totalMatchs: 12,
  }],
  ['pronostics (aucune vitrine)', 'pronostics', {
    ...base, page: 'pronostics',
    matches: [{ ...fakePro, is_published: true, status: 'SCHEDULED',
                pronostic: { ...fakePro.pronostic, is_daily_free: false,
                             is_premium: false } }],
    statusFilter: '', competition: '', totalMatchs: 12,
  }],
  // Tout est publie, tout est premium, aucune vitrine designee : le repli du
  // serveur exige `isPremium: false` et ne trouve donc rien. Le visiteur non
  // abonne ne voit AUCUN pronostic — et le bandeau annoncait pourtant que
  // l'application en choisirait un par ordre d'heure.
  ['pronostics (tout premium, vitrine vide)', 'pronostics', {
    ...base, page: 'pronostics',
    matches: [{ ...fakePro, is_published: true, status: 'SCHEDULED',
                pronostic: { ...fakePro.pronostic, is_daily_free: false,
                             is_premium: true } }],
    statusFilter: '', competition: '', totalMatchs: 12,
  }],
  ['pronostics (vide)', 'pronostics', {
    ...base, page: 'pronostics',
    matches: [], statusFilter: 'published',
    competition: 'Ligue 1',
  }],

  // Confirmation après publication, puis après enregistrement d'un brouillon.
  // Les deux redirigeaient au même endroit et annonçaient « publié ».
  ['pronostics (publié)', 'pronostics', {
    ...base, page: 'pronostics',
    matches: [fakePro], statusFilter: '', competition: '', success: true,
    flash: { ok: 'publie', match: 'Sevilla – Rayo Vallecano', tip: 'Plus de 0.5' },
  }],
  ['pronostics (brouillon programmé)', 'pronostics', {
    ...base, page: 'pronostics',
    matches: [{ ...fakePro, is_published: false, status: 'SCHEDULED',
                pronostic: { ...fakePro.pronostic, is_published: false } }],
    programmees: { [fakePro.id]: '06 oct., 09:00' },
    statusFilter: '', competition: '', success: false,
    flash: { ok: 'programme', match: 'PSG – OM', tip: '', quand: '06 oct., 09:00' },
  }],
  ['pronostics (brouillon)', 'pronostics', {
    ...base, page: 'pronostics',
    matches: [fakePro], statusFilter: '', competition: '', success: false,
    flash: { ok: 'brouillon', match: "L'Équipe A – Équipe B", tip: 'Moins de 2.5' },
  }],

  // ── Pronostic form ──
  ['pronostic_form (edit)', 'pronostic_form', {
    ...base, page: 'pronostics',
    match: fakePro,
  }],
  ['pronostic_form (sans prono)', 'pronostic_form', {
    ...base, page: 'pronostics',
    match: { ...fakePro, pronostic: null },
  }],
  // Le bouton « Dépublier » n'apparait que si `pro.id` existe ET que le
  // pronostic est publie. Le jeu d'essai « edit » n'avait pas d'id : le bouton
  // n'etait donc rendu par aucun cas, et sa panne — la soumission passait par
  // une ecriture complete, refusee sur un match termine — ne pouvait pas etre
  // vue ici.
  ['pronostic_form (publie, depublication possible)', 'pronostic_form', {
    ...base, page: 'pronostics',
    match: { ...fakePro, pronostic: { ...fakePro.pronostic, id: 'p1', is_published: true } },
  }],
  // Match termine : c'est exactement la situation ou la dépublication
  // echouait, et ou l'on veut le plus souvent retirer un pronostic.
  ['pronostic_form (match termine, publie)', 'pronostic_form', {
    ...base, page: 'pronostics',
    match: { ...fakePro, status: 'FINISHED', homeScore: 2, awayScore: 1,
             pronostic: { ...fakePro.pronostic, id: 'p1', is_published: true, result: 'WIN' } },
  }],
  // Programmation : le formulaire d'un brouillon offre « Programmer » ; une
  // publication prévue s'annonce avec son bouton d'annulation ; un échec
  // récent dit pourquoi le pronostic n'est pas parti.
  ...(() => {
    const brouillon = { ...fakePro, is_published: false, status: 'SCHEDULED',
      pronostic: { ...fakePro.pronostic, id: 'p1', is_published: false } };
    const prog = (p) => ({ id: 'g1', type: 'publication_pronostic', statut: 'prevue',
      prevueLe: '2026-10-06T09:00:00.000Z', creeePar: 'Carlos', creeeLe: '2026-10-05T18:00:00.000Z',
      executeeLe: null, compteRendu: null, charge: null, pronostic: null, ...p });
    const outils = { heureLocale: require('./lib/programmation').heureLocale, valeurProgrammation: '2026-10-06T09:00' };
    return [
      ['pronostic_form (brouillon programmable)', 'pronostic_form', {
        ...base, page: 'pronostics', match: brouillon, programmation: null, programmationEchec: null, ...outils }],
      ['pronostic_form (publication programmée)', 'pronostic_form', {
        ...base, page: 'pronostics', match: brouillon, programmation: prog({}), programmationEchec: null,
        query: { programmation: 'annulee' }, ...outils }],
      ['pronostic_form (programmation en échec)', 'pronostic_form', {
        ...base, page: 'pronostics', match: brouillon, programmation: null, ...outils,
        programmationEchec: prog({ statut: 'echec', compteRendu: 'PSG – OM : le match a commencé, le pronostic reste en brouillon.' }) }],
    ];
  })(),
  ['pronostic_form (echec de depublication)', 'pronostic_form', {
    ...base, page: 'pronostics',
    match: { ...fakePro, pronostic: { ...fakePro.pronostic, id: 'p1', is_published: true } },
    query: { depublish_error: 'Impossible de créer un pronostic pour un match terminé.' },
  }],

  // ── Abonnements / Preuves Premium ──
  ['abonnements (2 preuves)', 'abonnements', {
    ...base, page: 'abonnements', success: false,
    data: { total: 2, promo_code: 'PRONOWIN2025', data: [
      { id:'p1', type:'payment_screenshot', amount:15000, senderPhone:'+22670000001',
        screenshotUrl:'https://x/a.jpg', planId:'premium_monthly',
        createdAt: new Date(Date.now() - 5*3600e3).toISOString(),
        user:{ pseudo:'Parieur_NV8VJ', phoneNumber:'+22670000001' } },
      // 4 jours d'attente : doit ressortir en rouge et passer en tête de file.
      { id:'p2', type:'xbet_account_screenshot', amount:10500, senderPhone:'+22670000002',
        platform:'1xbet', xbetId:'1XB99881', screenshotUrl:null, paymentScreenshotUrl:null,
        planId:'premium_annual',
        createdAt: new Date(Date.now() - 4*86400e3).toISOString(),
        user:{ pseudo:'Parieur_5TQQC', phoneNumber:'+22670000002' } },
    ]},
  }],
  ['abonnements (file vide)', 'abonnements', {
    ...base, page: 'abonnements', success: false, data: { total: 0, data: [] },
  }],
  // Les écrans que l'admin voit le plus souvent — file vide expliquée, et
  // l'historique des décisions, qui n'existait pas du tout auparavant.
  ['abonnements (vide — rien jamais soumis)', 'abonnements', {
    ...base, page: 'abonnements', success: false, data: { total: 0, data: [] },
    statut: 'pending', recherche: '',
    contexte: { en_attente:0, approuvees:0, rejetees:0, total:0, revenu_approuve:0,
                derniere_decision:null, delai_moyen_h:null, delai_echantillon:0 },
  }],
  ['abonnements (vide — tout traité)', 'abonnements', {
    ...base, page: 'abonnements', success: false, data: { total: 0, data: [] },
    statut: 'pending', recherche: '',
    contexte: { en_attente:0, approuvees:14, rejetees:3, total:17, revenu_approuve:210000,
                derniere_decision: new Date(Date.now() - 2*3600e3).toISOString(),
                delai_moyen_h:4.2, delai_echantillon:17 },
  }],
  ['abonnements (recherche infructueuse)', 'abonnements', {
    ...base, page: 'abonnements', success: false, data: { total: 0, data: [] },
    statut: 'approved', recherche: 'Zoubida',
    contexte: { en_attente:2, approuvees:14, rejetees:3, total:19, revenu_approuve:210000,
                derniere_decision: new Date().toISOString(), delai_moyen_h:4.2, delai_echantillon:17 },
  }],
  // Produit croise statut x contexte. Le cas « onglet historique + contexte
  // absent » manquait, et c'est exactement celui qui a plante en production :
  // l'API tournait encore sans les compteurs, la vue les lisait sans garde.
  ...['pending', 'approved', 'rejected', 'all'].flatMap(st => [
    [`abonnements (${st} — sans contexte)`, 'abonnements', {
      ...base, page: 'abonnements', success: false,
      data: { total: 0, data: [] }, statut: st, recherche: '', contexte: null,
    }],
    [`abonnements (${st} — recherche vide, sans contexte)`, 'abonnements', {
      ...base, page: 'abonnements', success: false,
      data: { total: 0, data: [] }, statut: st, recherche: 'Zoubida', contexte: null,
    }],
  ]),
  ['abonnements (historique)', 'abonnements', {
    ...base, page: 'abonnements', success: false,
    statut: 'all', recherche: '',
    contexte: { en_attente:1, approuvees:2, rejetees:1, total:4, revenu_approuve:25500,
                derniere_decision: new Date(Date.now() - 3600e3).toISOString(),
                delai_moyen_h:0.4, delai_echantillon:3 },
    data: { total: 3, promo_code: 'PRONOWIN2025', data: [
      { id:'h1', type:'payment_screenshot', status:'approved', amount:15000,
        screenshotUrl:'https://x/a.jpg', adminNote:'Reçu sur MobCash, OK.',
        createdAt: new Date(Date.now() - 26*3600e3).toISOString(),
        reviewedAt: new Date(Date.now() - 2*3600e3).toISOString(),
        user:{ pseudo:'Parieur_NV8VJ', phoneNumber:'+22670000001' } },
      { id:'h2', type:'xbet_account_screenshot', status:'rejected', amount:10500,
        screenshotUrl:null, adminNote:null,
        createdAt: new Date(Date.now() - 5*3600e3).toISOString(),
        reviewedAt: new Date(Date.now() - 4.5*3600e3).toISOString(),
        user:{ pseudo:'Parieur_5TQQC', phoneNumber:'+22670000002' } },
      // Sans date de revue : la colonne doit rester lisible, pas afficher NaN.
      { id:'h3', type:'payment_screenshot', status:'approved', amount:null,
        screenshotUrl:'https://x/c.jpg', adminNote:'Régularisation manuelle.',
        createdAt: new Date(Date.now() - 90*3600e3).toISOString(), reviewedAt:null,
        user:{ pseudo:'Parieur_ZZZ', phoneNumber:null } },
    ]},
  }],

  // ── Bankroll ──
  ['bankroll (avec données)', 'bankroll', {
    ...base, page: 'bankroll',
    data: [
      { user_id:'u1', pseudo:'Parieur_9CSPX', phone_number:'+198494909', email:null,
        total_budget:1000000, current_balance:1000000, currency:'XOF',
        total_bets:0, pending_bets:0, wins:0, losses:0, win_rate:null,
        total_profit:0, roi:null, created_at:now },
      { user_id:'u2', pseudo:'Parieur_NV8VJ', phone_number:null, email:'a@b.c',
        total_budget:1000000, current_balance:921500, currency:'XOF',
        total_bets:2, pending_bets:1, wins:0, losses:2, win_rate:0,
        total_profit:-78500, roi:-100, created_at:now },
    ],
    stats: { bankrolls:2, total_budget:2000000, total_balance:1921500, total_bets:2,
             pending_bets:1, wins:0, losses:2, win_rate:0, total_profit:-78500, roi:-100 },
    total:2, page:1, per_page:20, total_pages:1, search:'', sortBy:'currentBalance', sortDir:'desc',
  }],
  // Deux devises, des combinés et des couvertures (28 novembre 2026).
  ['bankroll (deux devises, combinés)', 'bankroll', {
    ...base, page: 'bankroll',
    data: [
      { user_id:'u2', pseudo:'Parieur_NV8VJ', phone_number:null, email:'a@b.c',
        total_budget:1000000, current_balance:921500, currency:'XOF',
        total_bets:2, pending_bets:1, wins:0, losses:2, win_rate:0,
        total_profit:-78500, roi:-100, combines:2, combines_en_attente:1, couvertures:1, created_at:now },
      { user_id:'u3', pseudo:'Parieuse_EU', phone_number:null, email:'e@u.fr',
        total_budget:100, current_balance:105.5, currency:'EUR',
        total_bets:1, pending_bets:0, wins:1, losses:0, win_rate:100,
        total_profit:5.5, roi:55, combines:0, combines_en_attente:0, couvertures:0, created_at:now },
    ],
    stats: { bankrolls:2, total_budget:1000100, total_balance:921605, total_bets:3,
             pending_bets:1, wins:1, losses:2, win_rate:33.3, total_profit:-78494, roi:-90.1,
             devises: [
               { devise:'XOF', bankrolls:1, total_budget:1000000, total_balance:921500, total_profit:-78500, roi:-100 },
               { devise:'EUR', bankrolls:1, total_budget:100, total_balance:105.5, total_profit:5.5, roi:55 },
             ],
             combines: { total:2, en_attente:1, gagnes:1, perdus:0 },
             couvertures: { total:1, en_attente:0 } },
    total:2, page:1, per_page:20, total_pages:1, search:'', sortBy:'currentBalance', sortDir:'desc',
  }],
  ['bankroll (vide)', 'bankroll', {
    ...base, page: 'bankroll', data: [], stats: null,
    total:0, page:1, per_page:20, total_pages:0, search:'', sortBy:'currentBalance', sortDir:'desc',
  }],
  ['bankroll (stats indispo)', 'bankroll', {
    ...base, page: 'bankroll', data: [], stats: null, error: 'Export impossible',
    total:0, page:1, per_page:20, total_pages:0, search:'zz', sortBy:'currentBalance', sortDir:'desc',
  }],

  // Détail : mise réelle corrigée (M1) et journal des mouvements (B1).
  ['bankroll_detail (journal cohérent, mise corrigée)', 'bankroll_detail', {
    ...base, page: 'bankroll', error: null,
    user: { id:'u1', pseudo:'Parieur_9CSPX', phoneNumber:null, email:'a@b.c', avatarUrl:null, createdAt:now },
    stats: { totalBudget:100000, currentBalance:103000, currency:'XOF', totalBets:1, wins:1, losses:0, pushes:0,
             winRate:100, totalProfit:3000, totalStaked:3000, roi:100 },
    bankroll: { id:'br1', total_budget:100000, current_balance:103000, currency:'XOF', last_reset_at:null, created_at:now,
      bets: [{ id:'b1', staked_amount:3000, suggested_amount:5000, odds_used:2, potential_gain:6000, result:'WIN', profit:3000,
            settled_at:now, created_at:now, prediction_label:'Victoire Domicile', confidence_score:5,
            match:{ id:'m1', home_team:'Lyon', away_team:'Nice', match_date:now, league:'Ligue 1' } }],
      journal: { coherent:true, solde:103000, reconstitue:103000, ecart:0, mouvements:4 },
      mouvements: [ { type:'correction_mise', montant:-2000, solde_apres:103000, pari_id:'b1', motif:'Mise réelle 3000 au lieu de 5000', cree_le:now },
         { type:'reglement', montant:10000, solde_apres:105000, pari_id:'b1', motif:'Résultat WIN', cree_le:now },
         { type:'mise', montant:-5000, solde_apres:95000, pari_id:'b1', motif:null, cree_le:now },
         { type:'reprise', montant:100000, solde_apres:100000, pari_id:null, motif:'Solde repris', cree_le:now } ] },
  }],
  ['bankroll_detail (combiné couvert, mise couverte)', 'bankroll_detail', {
    ...base, page: 'bankroll', error: null,
    user: { id:'u1', pseudo:'Parieur_9CSPX', phoneNumber:null, email:'a@b.c', avatarUrl:null, createdAt:now },
    stats: { totalBudget:100000, currentBalance:104900, currency:'XOF', totalBets:1, combines:1, wins:1, losses:0, pushes:0,
             winRate:100, totalProfit:4900, totalStaked:4400, roi:111.4 },
    bankroll: { id:'br1', total_budget:100000, current_balance:104900, currency:'XOF', last_reset_at:null, created_at:now,
      bets: [{ id:'b1', staked_amount:1000, suggested_amount:1000, odds_used:2, potential_gain:2000, result:'WIN', profit:1000,
            settled_at:now, created_at:now, prediction_label:'Plus de 2,5 buts', confidence_score:5,
            couverture_enregistree: { id:'h1', selection_fr:'Moins de 2,5 buts', selection_en:'Under 2.5 goals', strategie:'gain_egal',
              mise:500, cote:4, result:'LOSS', profit:-500, created_at:now },
            match:{ id:'m1', home_team:'Lyon', away_team:'Nice', match_date:now, league:'Ligue 1' } }],
      combines: [{ id:'k1', staked_amount:1500, odds_used:5.55, potential_gain:8325, note_retenue:3, result:'WIN', retour:8325,
            profit:6825, settled_at:now, created_at:now,
            couverture_enregistree: { id:'h2', selection_fr:'Nul ou Nice', selection_en:'Draw or Nice', strategie:'mise_remboursee',
              mise:1400, cote:2.1, result:'LOSS', profit:-1400, created_at:now },
            selections: [
              { id:'s1', ordre:0, pronostic_id:'p1', libre:false, libre_match:null, libre_selection:null, cote:1.85, note:4,
                result:'WIN', annulee:false, prediction_label:'Victoire Domicile', prediction_label_en:null,
                match:{ id:'m2', home_team:'Marseille', away_team:'Lens', match_date:now, league:'Ligue 1' } },
              { id:'s2', ordre:1, pronostic_id:null, libre:true, libre_match:'Real – Barça', libre_selection:'Les deux marquent',
                cote:3, note:1, result:'WIN', annulee:false, prediction_label:null, prediction_label_en:null, match:null },
            ] }],
      journal: { coherent:true, solde:104900, reconstitue:104900, ecart:0, mouvements:2 },
      mouvements: [ { type:'combine', montant:8325, solde_apres:104900, pari_id:null, motif:'Combiné gagné', cree_le:now },
         { type:'couverture', montant:-1400, solde_apres:96575, pari_id:null, motif:'Couverture enregistrée', cree_le:now } ] },
  }],
  ['bankroll_detail (écart de journal)', 'bankroll_detail', {
    ...base, page: 'bankroll', error: null,
    user: { id:'u1', pseudo:'Parieur_9CSPX', phoneNumber:null, email:'a@b.c', avatarUrl:null, createdAt:now },
    stats: { totalBudget:100000, currentBalance:103000, currency:'XOF', totalBets:1, wins:1, losses:0, pushes:0,
             winRate:100, totalProfit:3000, totalStaked:3000, roi:100 },
    bankroll: { id:'br1', total_budget:100000, current_balance:103000, currency:'XOF', last_reset_at:null, created_at:now,
      bets: [{ id:'b1', staked_amount:3000, suggested_amount:5000, odds_used:2, potential_gain:6000, result:'WIN', profit:3000,
            settled_at:now, created_at:now, prediction_label:'Victoire Domicile', confidence_score:5,
            match:{ id:'m1', home_team:'Lyon', away_team:'Nice', match_date:now, league:'Ligue 1' } }],
      journal: { coherent:false, solde:103000, reconstitue:102000, ecart:1000, mouvements:1 },
      mouvements: [] },
  }],
  ['bankroll_detail (ancienne API, sans journal)', 'bankroll_detail', {
    ...base, page: 'bankroll', error: null,
    user: { id:'u1', pseudo:'Parieur_9CSPX', phoneNumber:null, email:'a@b.c', avatarUrl:null, createdAt:now },
    stats: { totalBudget:100000, currentBalance:103000, currency:'XOF', totalBets:1, wins:1, losses:0, pushes:0,
             winRate:100, totalProfit:3000, totalStaked:3000, roi:100 },
    bankroll: { id:'br1', total_budget:100000, current_balance:103000, currency:'XOF', last_reset_at:null, created_at:now,
      bets: [{ id:'b1', staked_amount:3000, suggested_amount:5000, odds_used:2, potential_gain:6000, result:'WIN', profit:3000,
            settled_at:now, created_at:now, prediction_label:'Victoire Domicile', confidence_score:5,
            match:{ id:'m1', home_team:'Lyon', away_team:'Nice', match_date:now, league:'Ligue 1' } }],
      journal: undefined,
      mouvements: undefined },
  }],

  // ── Statistiques (page entièrement pilotée en JS : rien d'autre à injecter) ──
  ['statistiques', 'statistiques', { ...base, page: 'statistiques' }],

  // ── Ligues ──
  ['leagues (mixte)', 'leagues', {
    ...base, page: 'leagues',
    leagues: [
      { leagueCode: 'BL1',    league: 'Bundesliga',            leagueLogo: 'https://x/bl1.png', isVisible: true,  matchCount: 61, upcomingCount: 9 },
      { leagueCode: 'PD',     league: 'La Liga',               leagueLogo: null,                isVisible: true,  matchCount: 58, upcomingCount: 10 },
      { leagueCode: 'AF_262', league: 'Liga MX',               leagueLogo: 'https://x/mx.png',  isVisible: false, matchCount: 74, upcomingCount: 12 },
      // Hors saison : beaucoup d'historique, plus rien à venir.
      { leagueCode: 'AF_253', league: 'Major League Soccer',   leagueLogo: null,                isVisible: false, matchCount: 120, upcomingCount: 0 },
      // Ligue configurée sans match dans la fenêtre de 60 j.
      { leagueCode: 'AF_999', league: 'Coupe test',            leagueLogo: null,                isVisible: false },
    ],
  }],
  ['leagues (vide)', 'leagues', { ...base, page: 'leagues', leagues: [] }],
  ['leagues (erreur API)', 'leagues', { ...base, page: 'leagues', leagues: [], error: 'Backend injoignable' }],

  // ── Sous-admins ──
  ['sub_admins', 'sub_admins', {
    ...base, page: 'sub-admins',
    subs: [fakeSub],
    recentLogsBySub: { 'Jean Dupont': [fakeLog] },
    PERMISSIONS, ACTION_LABELS,
  }],
  ['sub_admins (vide)', 'sub_admins', {
    ...base, page: 'sub-admins',
    subs: [], recentLogsBySub: {}, PERMISSIONS, ACTION_LABELS,
  }],
  // Noms hostiles. L'apostrophe est le cas courant (N'Diaye, L'Hermitte) et
  // cassait les trois boutons de la carte ; « </script> » sortait du bloc
  // JavaScript. Les deux passaient inapercus : la vue rendait sans erreur.
  ['sub_admins (noms hostiles)', 'sub_admins', {
    ...base, page: 'sub-admins', PERMISSIONS, ACTION_LABELS,
    subs: [
      { id:'h1', name:"N'Diaye", username:'ndiaye', isActive:true,
        permissions:['pronostics:read'], createdAt:new Date().toISOString(), lastLoginAt:null },
      { id:'h2', name:'X</script><b>injecte</b>', username:'x', isActive:false,
        permissions:[], createdAt:new Date().toISOString(), lastLoginAt:null },
      { id:'h3', name:'Guillemets " et \ antislash', username:'g', isActive:true,
        permissions:['users:delete'], createdAt:new Date().toISOString(), lastLoginAt:null },
    ],
    recentLogsBySub: {},
  }],
  // Catalogue d'actions : la vue en tenait une copie de 9 entrees sur 43, et
  // « logout » s'affichait en anglais brut.
  ['sub_admins (journal traduit)', 'sub_admins', {
    ...base, page: 'sub-admins', PERMISSIONS, ACTION_LABELS,
    subs: [fakeSub],
    recentLogsBySub: { 'Jean Dupont': [
      { action:'logout',            target:'Jean Dupont', timestamp:new Date().toISOString() },
      { action:'proof_approved',    target:'Preuve #42',  timestamp:new Date().toISOString() },
      { action:'action_inconnue_x', target:'',            timestamp:new Date().toISOString() },
    ] },
  }],

  // ── Revenus ──
  // Deux statistiques sur huit n'etaient rendues nulle part : « revenue » et
  // « users ». Pour une activite par abonnement, c'est le chiffre principal.
  ['revenus (30 jours)', 'revenus', {
    ...base, page: 'revenus', jours: 30, erreur: null,
    serie: Array.from({ length: 30 }, (_, i) => ({
      date:  new Date(Date.now() - (29 - i) * 86400e3).toISOString().slice(0, 10),
      label: new Date(Date.now() - (29 - i) * 86400e3).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }),
      amount: [0, 0, 5000, 0, 12000, 3500, 0, 8000][i % 8],
    })),
    mensuel: [
      { month: '2026-01', label: 'janv. 26', revenue: 18000, new_users: 12 },
      { month: '2026-02', label: 'févr. 26', revenue: 24500, new_users: 15 },
      { month: '2026-03', label: 'mars 26', revenue: 31000, new_users: 21 },
      { month: '2026-04', label: 'avr. 26', revenue: 27500, new_users: 17 },
    ],
    // Les cinq façons de rendre un montant : FCFA, prix store, montant non
    // transmis, mois offert, accès offert — et des achats de test écartés.
    libelleCanal: require('./lib/canaux').libelleCanal,
    canaux: {
      jours: 30, tests: 2,
      total: { ventes: 21, nouveaux: 9, fcfa: 48000 },
      canaux: [
        { canal: 'mobile_money', ventes: 12, nouveaux: 4, reabonnements: 8, fcfa: 48000, montantsInconnus: 0, store: [] },
        { canal: 'apple', ventes: 3, nouveaux: 2, reabonnements: 1, fcfa: 0, montantsInconnus: 0,
          store: [{ devise: 'USD', montant: 14.97 }, { devise: 'EUR', montant: 4.99 }] },
        { canal: 'google', ventes: 1, nouveaux: 0, reabonnements: 1, fcfa: 0, montantsInconnus: 1, store: [] },
        { canal: 'partenaire', ventes: 4, nouveaux: 3, reabonnements: 1, fcfa: 0, montantsInconnus: 0, store: [] },
        { canal: 'offert', ventes: 1, nouveaux: 0, reabonnements: 1, fcfa: 0, montantsInconnus: 0, store: [] },
      ],
    },
  }],
  ['revenus (aucun encaissement)', 'revenus', {
    ...base, page: 'revenus', jours: 7, erreur: null,
    serie: Array.from({ length: 7 }, (_, i) => ({
      date: '2026-08-0' + (i + 1), label: (i + 1) + ' août', amount: 0,
    })),
    mensuel: [],
  }],
  ['revenus (ventes par canal illisibles)', 'revenus', {
    ...base, page: 'revenus', jours: 30, erreur: null, mensuel: [], canaux: null,
    serie: [{ date: '2026-09-01', label: '1 sept.', amount: 2000 }],
  }],
  // Une lecture en echec ne doit pas se lire « 0 FCFA ».
  ['revenus (lecture impossible)', 'revenus', {
    ...base, page: 'revenus', jours: 30, serie: [], mensuel: [],
    erreur: "L'API backend ne répond pas (timeout).",
  }],

  // ── Audit ──
  // Le graphique 7 jours etait trace par Chart.js, que cette page ne chargeait
  // pas : le cadre restait vide en silence. Rendu cote serveur desormais, donc
  // testable — y compris le cas « aucune activite recente ».
  ['audit (avec données)', 'audit', {
    ...base, page: 'audit',
    data: [fakeLog], total: 1, page: 1, perPage: 30, totalPages: 1,
    ACTION_LABELS, CATEGORIES,
    filters: { action: '', admin: '', cat: '', date: '' },
    // La route produit des dates ISO et des clés de CATÉGORIE. Le jeu d'essai
    // fournissait des noms de jours et des clés d'ACTION : rien ne
    // correspondait, et le bloc « par catégorie » ne rendait donc jamais.
    chartDays:   _septDerniersJours(),
    chartCounts: [3, 5, 2, 8, 1, 4, 6],
    catCounts:   { auth: 12, user: 2, notification: 1, news: 3, pronostic: 7 },
    adminCounts: { Carlos: 3, Inconnu: 1 },
    adminList:   ['Carlos'],
    totalAll:    25,
    chaine:      { ok: true, total: 412, rupture: null },
  }],
  // Semaine sans activité : le graphique doit le dire, pas rester muet.
  ['audit (semaine vide)', 'audit', {
    ...base, page: 'audit',
    data: [fakeLog], total: 1, page: 1, perPage: 30, totalPages: 1,
    ACTION_LABELS, CATEGORIES,
    filters: { action: '', admin: '', cat: '', date: '' },
    chartDays:   _septDerniersJours(),
    chartCounts: [0, 0, 0, 0, 0, 0, 0],
    catCounts:   { auth: 358 },
    adminCounts: { Admin: 358 },
    adminList:   ['Admin'],
    totalAll:    358,
    // Chaîne rompue : la page doit le dire, avec l'entrée en cause.
    chaine:      { ok: false, total: 120, rupture: { id: 121, action: 'proof_approved', horodatage: '2026-09-24T10:00:00Z' } },
  }],
  ['audit (filtré)', 'audit', {
    ...base, page: 'audit',
    data: [], total: 0, page: 1, perPage: 30, totalPages: 0,
    ACTION_LABELS, CATEGORIES,
    filters: { action: 'user_banned', admin: 'Carlos', cat: 'users', date: '2024-01-01' },
    chartDays: [], chartCounts: [],
    catCounts: {}, adminCounts: {}, adminList: ['Carlos'], totalAll: 0,
  }],

  // ── Tutoriels ──
  // categories/levels viennent de fetchTutorialCategories/Levels côté serveur ;
  // les 6 res.render() réels les passent toujours, y compris sur le chemin d'erreur.
  ['tutoriels (liste)', 'tutoriels', {
    ...base, page: 'tutoriels',
    data: [fakeTut], total: 1, page: 1, perPage: 12, totalPages: 1,
    search: '', category: '', level: '', categories: TUT_CATEGORIES, levels: TUT_LEVELS,
    stats: { total: 1, premium: 0, free: 1, beginner: 1, intermediate: 0, advanced: 0 },
  }],
  ['tutoriels (vide)', 'tutoriels', {
    ...base, page: 'tutoriels',
    data: [], total: 0, page: 1, perPage: 12, totalPages: 0,
    search: 'xyz', category: 'valuebet', level: 'advanced',
    categories: TUT_CATEGORIES, levels: TUT_LEVELS,
    stats: { total: 0, premium: 0, free: 0, beginner: 0, intermediate: 0, advanced: 0 },
  }],

  // ── Tutoriel form ──
  ['tutoriel_form (new)', 'tutoriel_form', {
    ...base, page: 'tutoriels', tutorial: null,
    categories: TUT_CATEGORIES, levels: TUT_LEVELS,
  }],
  ['tutoriel_form (edit)', 'tutoriel_form', {
    ...base, page: 'tutoriels', tutorial: fakeTut,
    categories: TUT_CATEGORIES, levels: TUT_LEVELS,
  }],

  // ── Profil ──
  ['profile (superadmin)', 'profile', {
    ...base, page: 'profile',
    adminPerms: [],
    sub: null,
    lastLogins: [fakeLog],
    recentActivity: [fakeLog],
    statsMe: { total: 42, week: 5, today: 1, logins: 3 },
    currentIp: '127.0.0.1',
    PERMISSIONS,
    ACTION_LABELS,
  }],
  ['profile (sub-admin)', 'profile', {
    ...base, page: 'profile', isMain: false, adminRole: 'sub',
    adminPerms: ['users:read'],
    sub: fakeSub,
    lastLogins: [],
    recentActivity: [],
    statsMe: { total: 5, week: 2, today: 0, logins: 1 },
    currentIp: '192.168.1.1',
    PERMISSIONS,
    ACTION_LABELS,
  }],

  // ── Versements en attente ──
  // Écran d'argent : un administrateur y déclenche le paiement d'un parrain.
  // Il n'avait aucun cas de test.
  ['transactions (en attente)', 'transactions', {
    ...base, page: 'transactions',
    data: { data: [{ ...fakeTx, status: 'pending', processedAt: null }], total: 1 },
    search: '', method: '', methods: ['orange_money', 'moov_money', 'mtn_momo'],
    page: 1, totalPages: 1,
    localStats: { totalAmount: 25000, total: 1 },
  }],
  ['transactions (vide + filtre)', 'transactions', {
    ...base, page: 'transactions',
    data: { data: [], total: 0 },
    search: 'John', method: 'orange_money', methods: ['orange_money'],
    page: 1, totalPages: 1,
    localStats: { totalAmount: 0, total: 0 },
  }],
  // File vide SANS filtre : le cas que voit un administrateur au quotidien, et
  // le seul qui manquait. Une page vide sans explication se lit comme une page
  // en panne ; les trois branches ci-dessous sont les trois diagnostics.
  ...[
    ['aucun gain',    { parrains_avec_gains: 0, parrains_eligibles: 0, total_gains: 0,     seuil_retrait: 2000 }],
    ['sous le seuil', { parrains_avec_gains: 3, parrains_eligibles: 0, total_gains: 1750,  seuil_retrait: 2000 }],
    ['eligibles',     { parrains_avec_gains: 5, parrains_eligibles: 2, total_gains: 12400, seuil_retrait: 2000 }],
    ['contexte absent', null],
  ].map(([nom, contexte]) => [`transactions (vide — ${nom})`, 'transactions', {
    ...base, page: 'transactions',
    data: { data: [], total: 0 },
    contexte,
    search: '', method: '', methods: ['orange_money'],
    page: 1, totalPages: 1,
    localStats: { totalAmount: 0, total: 0 },
  }]),

  // ── Code promo partenaire ──
  //
  // Les trois etats degrades comptent autant que le nominal : un code vide
  // masque l'offre dans l'application, et une API muette ne doit pas produire
  // une page blanche.
  ['code promo (configure, avec statistiques)', 'code_promo', {
    ...base, page: 'code_promo',
    config: {
      valeurs: {
        PROMO_CODE: 'PRONOWIN2026', PROMO_CODE_1XBET: '',
        PROMO_CODE_MELBET: 'MELBET2026', PROMO_CODE_BETWINNER: '',
      },
      origine: {
        PROMO_CODE: 'base', PROMO_CODE_1XBET: 'env',
        PROMO_CODE_MELBET: 'base', PROMO_CODE_BETWINNER: 'env',
      },
    },
    stats: {
      periode_jours: 30, soumissions_periode: 42,
      par_statut_periode: { pending: 5, approved: 30, rejected: 7 },
      mois_offerts_total: 118, jours_par_offre: 30,
      echantillon_minimal: 10,
      plateformes: {
        '1xbet':     { soumises: 30, approuvees: 24, refusees: 4, en_attente: 2, taux_approbation: 86 },
        'melbet':    { soumises: 9,  approuvees: 6,  refusees: 2, en_attente: 1, taux_approbation: null },
        'betwinner': { soumises: 0,  approuvees: 0,  refusees: 0, en_attente: 0, taux_approbation: null },
      },
    },
    erreur: null,
  }],
  ['code promo (aucun code configure)', 'code_promo', {
    ...base, page: 'code_promo',
    config: {
      valeurs: { PROMO_CODE: '', PROMO_CODE_1XBET: '', PROMO_CODE_MELBET: '', PROMO_CODE_BETWINNER: '' },
      origine: { PROMO_CODE: 'env', PROMO_CODE_1XBET: 'env', PROMO_CODE_MELBET: 'env', PROMO_CODE_BETWINNER: 'env' },
    },
    stats: null, erreur: null,
  }],
  ['code promo (API muette)', 'code_promo', {
    ...base, page: 'code_promo', config: null, stats: null,
    erreur: 'connect ECONNREFUSED',
  }],

  // ── Consommation de l'API football ──
  //
  // Le cas tendu porte les deux alertes : épuisement projeté avant minuit,
  // et requêtes faites avec la même clé hors de ce serveur.
  ...(() => {
    const jours = (aujourdhui, mesuresDepuis) => Array.from({ length: 30 }, (_, i) => {
      const jour = new Date(Date.UTC(2026, 9, 5) - (29 - i) * 86400e3).toISOString().slice(0, 10);
      const mesure = i >= mesuresDepuis;
      const v = i === 29 ? aujourdhui : 3000 + (i % 5) * 400;
      return { jour, serveur: mesure ? v - 50 : 0, echecs: mesure ? i % 3 : 0,
               fournisseur: mesure && i > 20 ? v : null, limite: mesure && i > 20 ? 7500 : null, mesure };
    });
    const familles = [
      { famille: '/fixtures?live', appels: 14200, echecs: 3, part: 61.2 },
      { famille: '/odds', appels: 4100, echecs: 0, part: 17.7 },
      { famille: '/fixtures/lineups', appels: 2300, echecs: 1, part: 9.9 },
      { famille: '/players', appels: 1900, echecs: 0, part: 8.2 },
      { famille: '/inconnu/nouveau', appels: 700, echecs: 0, part: 3 },
    ];
    const aujourdhui = (p) => ({
      jour: '2026-10-05', remiseAZero: '2026-10-06T00:00:00.000Z', releveLe: new Date(Date.now() - 4 * 60e3).toISOString(),
      limite: 7500, echecs: 2, ...p,
    });
    const cas = (titre, donnees) => [titre, 'football', { ...base, page: 'football', erreur: null,
      libelleFamille: require('./lib/football').libelleFamille, donnees }];
    return [
      cas('football (journée normale)', {
        aujourdhui: aujourdhui({ serveur: 2950, fournisseur: 3000, restant: 4500, horsServeur: 50, projection: 5200 }),
        moyenne7j: 3800, jours: jours(3000, 10),
        familles: { aujourdhui: familles.slice(0, 3).map(f => ({ ...f, appels: Math.round(f.appels / 7) })), septJours: familles },
      }),
      cas('football (quota menacé, clé utilisée ailleurs)', {
        aujourdhui: aujourdhui({ serveur: 4200, fournisseur: 6100, restant: 1400, horsServeur: 1900, projection: 9800 }),
        moyenne7j: 4100, jours: jours(6100, 0), familles: { aujourdhui: familles, septJours: familles },
      }),
      cas('football (première mise en ligne)', {
        aujourdhui: aujourdhui({ serveur: 0, echecs: 0, fournisseur: null, limite: null, restant: null, releveLe: null,
                                horsServeur: null, projection: null }),
        moyenne7j: null, jours: jours(0, 30), familles: { aujourdhui: [], septJours: [] },
      }),
      ['football (API muette)', 'football', { ...base, page: 'football', donnees: null, erreur: 'connect ECONNREFUSED' }],
    ];
  })(),

  // ── Versions de l'application ──
  ...(() => {
    const config = { store: { min: '1.0.0', derniere: '1.0.0' }, apk: { min: '1.0.15', derniere: '1.0.19' } };
    const cas = (titre, donnees) => [titre, 'versions', { ...base, page: 'versions', erreur: null,
      jours: 30, fenetres: [7, 30, 90], donnees: { jours: 30, premiereVersionDeclaree: '1.0.18', versionMuette: '1.0.17',
        configuration: config, ...donnees } }];
    return [
      cas('versions (parc mélangé)', {
        actifs: 240, aJour: 120, enRetard: 40, enRetardPremium: 6, inconnus: 80, inconnusPremium: 12,
        references: { ios: '1.0.19', play: '1.0.19', apk: '1.0.19' },
        versions: [
          { version: '1.0.19', plateforme: 'android', canal: 'direct', famille: 'apk', membres: 70, premium: 20, aJour: true, part: 29.2 },
          { version: '1.0.19', plateforme: 'ios', canal: 'store', famille: 'ios', membres: 50, premium: 30, aJour: true, part: 20.8 },
          { version: '1.0.18', plateforme: 'android', canal: 'direct', famille: 'apk', membres: 40, premium: 6, aJour: false, part: 16.7 },
        ],
        listeEnRetard: [
          { userId: 'u1', pseudo: 'Awa', premium: true, version: '1.0.18', famille: 'apk', vuLe: '2026-10-04T10:00:00Z' },
          { userId: 'u2', pseudo: 'Issa', premium: false, version: '1.0.18', famille: 'apk', vuLe: '2026-10-01T10:00:00Z' },
        ],
      }),
      cas('versions (avant la 1.0.18)', {
        actifs: 180, aJour: 0, enRetard: 0, enRetardPremium: 0, inconnus: 180, inconnusPremium: 25,
        references: { ios: '1.0.0', play: '1.0.0', apk: '1.0.19' }, versions: [], listeEnRetard: [],
      }),
      cas('versions (aucun actif)', {
        actifs: 0, aJour: 0, enRetard: 0, enRetardPremium: 0, inconnus: 0, inconnusPremium: 0,
        references: { ios: '1.0.0', play: '1.0.0', apk: '1.0.0' }, versions: [], listeEnRetard: [],
      }),
      ['versions (API muette)', 'versions', { ...base, page: 'versions', donnees: null, erreur: 'connect ECONNREFUSED',
        jours: 30, fenetres: [7, 30, 90] }],
    ];
  })(),

  // ── Fidélité des abonnés ──
  ['fidelite (avec relances)', 'fidelite', {
    ...base, page: 'fidelite', erreur: null, jours: 90, fenetres: [30, 90, 365],
    libelleCanal: require('./lib/canaux').libelleCanal,
    donnees: {
      fenetreJours: 90, delaiJours: 7,
      global: { canal: 'global', fins: 40, renouvelees: 22, taux: 55 },
      parCanal: [
        { canal: 'mobile_money', fins: 30, renouvelees: 14, taux: 47 },
        { canal: 'apple', fins: 8, renouvelees: 7, taux: 88 },
        { canal: 'google', fins: 2, renouvelees: 1, taux: 50 },
        { canal: 'partenaire', fins: 12, renouvelees: 2, taux: 17 },
      ],
      mensuel: ['2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10'].map((mois, i) => ({
        mois, fins: [4, 6, 9, 8, 10, 3][i], renouvelees: [2, 3, 5, 5, 6, 1][i],
        taux: [50, 50, 56, 63, 60, 33][i], enCours: i === 5,
      })),
      bientot: [
        { userId: 'u1', pseudo: 'Awa', canal: 'mobile_money', finLe: new Date(Date.now() + 2 * 86400e3).toISOString(),
          paiements: 4, totalFcfa: 8000, abonneDepuis: '2026-05-02T00:00:00Z' },
        { userId: 'u2', pseudo: 'Issa', canal: 'apple', finLe: new Date(Date.now() + 6 * 86400e3).toISOString(),
          paiements: 2, totalFcfa: 0, abonneDepuis: '2026-08-10T00:00:00Z' },
      ],
      partis: [
        { userId: 'u3', pseudo: 'Moussa', canal: 'mobile_money', finLe: new Date(Date.now() - 3 * 86400e3).toISOString(),
          paiements: 1, totalFcfa: 2000, abonneDepuis: '2026-08-30T00:00:00Z' },
        { userId: 'u4', pseudo: 'Fatou', canal: 'partenaire', finLe: new Date(Date.now() - 1 * 86400e3).toISOString(),
          paiements: 0, totalFcfa: 0, abonneDepuis: '2026-09-04T00:00:00Z' },
      ],
    },
  }],
  ['fidelite (rien à relancer)', 'fidelite', {
    ...base, page: 'fidelite', erreur: null, jours: 30, fenetres: [30, 90, 365],
    libelleCanal: require('./lib/canaux').libelleCanal,
    donnees: {
      fenetreJours: 30, delaiJours: 7,
      global: { canal: 'global', fins: 0, renouvelees: 0, taux: null },
      parCanal: [], bientot: [], partis: [],
      mensuel: ['2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10'].map(mois => ({
        mois, fins: 0, renouvelees: 0, taux: null, enCours: mois === '2026-10',
      })),
    },
  }],
  ['fidelite (API muette)', 'fidelite', {
    ...base, page: 'fidelite', donnees: null, erreur: 'connect ECONNREFUSED', jours: 90, fenetres: [30, 90, 365],
  }],

  // ── Fiabilité de l'indice de confiance ──
  //
  // Le cas nominal porte les quatre verdicts, un remboursement, un marché
  // brut traduit, un marché brut inconnu et des pronostics reconstitués.
  ['fiabilite (tout l\'historique)', 'fiabilite', {
    ...base, page: 'fiabilite', erreur: null, jours: null, periodes: [30, 90, 365],
    libelleMarche: require('./lib/marches').libelleMarche,
    donnees: (() => {
      const g = (cle, n, gagnes, annonce, verdict, extra = {}) => ({
        cle, tranches: n, gagnes, rembourses: 0,
        tauxReel: n ? Math.round(gagnes / n * 100) : null, annonceMoyen: n ? annonce : null,
        ecart: n ? Math.round(gagnes / n * 100) - annonce : null,
        intervalle: n ? [Math.max(0, Math.round(gagnes / n * 100) - 15), Math.min(100, Math.round(gagnes / n * 100) + 12)] : null,
        verdict, coteMoyenne: n ? 1.72 : null, chanceCote: n ? 58 : null,
        rendement: { unites: n ? 3.4 : 0, paris: n, roi_pct: n ? 6.8 : null }, ...extra,
      });
      return {
        jours: null, echantillonMinimal: 10, reconstitues: 31,
        global: g('global', 120, 78, 72, 'trop_optimiste'),
        tranches: [
          g('1-49', 0, 0, 0, 'echantillon_faible'),
          g('50-59', 8, 5, 55, 'echantillon_faible', { rembourses: 1 }),
          g('60-69', 30, 21, 64, 'fiable'),
          g('70-79', 45, 28, 74, 'fiable'),
          g('80-89', 30, 19, 85, 'trop_optimiste', { rendement: { unites: -4.2, paris: 30, roi_pct: -14 } }),
          g('90-99', 7, 5, 90, 'echantillon_faible'),
        ],
        marches: [
          g('win1', 40, 27, 74, 'fiable'),
          g('other:Goals Over/Under', 35, 30, 66, 'trop_prudent'),
          g('over25', 20, 10, 75, 'trop_optimiste'),
          g('other:Une Cote Inconnue', 3, 2, 70, 'echantillon_faible'),
          g('other:', 2, 1, 60, 'echantillon_faible'),
        ],
        formules: [g('premium', 90, 56, 74, 'trop_optimiste'), g('gratuit', 30, 22, 66, 'fiable')],
      };
    })(),
  }],
  ['fiabilite (aucun pronostic réglé)', 'fiabilite', {
    ...base, page: 'fiabilite', erreur: null, jours: 30, periodes: [30, 90, 365],
    libelleMarche: require('./lib/marches').libelleMarche,
    donnees: {
      jours: 30, echantillonMinimal: 10, reconstitues: 0,
      global: { cle: 'global', tranches: 0, gagnes: 0, rembourses: 0, tauxReel: null, annonceMoyen: null,
                ecart: null, intervalle: null, verdict: 'echantillon_faible', coteMoyenne: null,
                chanceCote: null, rendement: { unites: 0, paris: 0, roi_pct: null } },
      tranches: [], marches: [], formules: [],
    },
  }],
  ['fiabilite (API muette)', 'fiabilite', {
    ...base, page: 'fiabilite', donnees: null, erreur: 'connect ECONNREFUSED', jours: 90,
    periodes: [30, 90, 365],
  }],

  // ── Achats App Store / Google Play ──
  //
  // Le cas nominal porte une anomalie (payé, compte resté gratuit), un compte
  // supprimé, un achat de test et une notification en échec : ce sont les
  // lignes que l'écran existe pour montrer.
  ['achats store (avec anomalie)', 'achats_store', {
    ...base, page: 'achats_store', erreur: null,
    filtres: { store: '', etat: '', tests: true, q: '', page: 1 },
    lienStore: (f) => '/admin/achats-store?page=' + f.page,
    donnees: {
      stats: {
        actifs: { apple: 12, google: 3 }, nouveaux30j: 4, renouvellements30j: 9,
        resilies: 2, impayes: 1, rembourses: 1, expires30j: 3,
        anomalies: 1, tests: 2, notificationsEnEchec: 1,
      },
      total: 120, page: 1, parPage: 50,
      abonnements: [
        { id: 'p1', store: 'apple', formule: 'mensuel', produit: 'com.pronowin.premium.monthly',
          etat: 'actif', test: false, renouvellementAuto: true,
          premierAchat: '2026-09-02T10:00:00Z', derniereMaj: '2026-10-02T10:00:00Z',
          echeance: '2026-11-02T10:00:00Z', paiements: 2, montant: '14.99 USD', transaction: '2000000712345678',
          compte: { id: 'u1', pseudo: 'Awa', email: 'awa@example.com', premium: false, supprime: false },
          anomalie: true },
        { id: 'p2', store: 'google', formule: 'annuel', produit: 'com.pronowin.premium.annual',
          etat: 'resilie', test: false, renouvellementAuto: false,
          premierAchat: '2026-03-01T10:00:00Z', derniereMaj: '2026-09-20T10:00:00Z',
          echeance: '2027-03-01T10:00:00Z', paiements: 1, montant: null, transaction: 'GPA.3344-5566-7788-99001',
          compte: { id: 'u2', pseudo: 'Issa', email: null, premium: true, supprime: false },
          anomalie: false },
        { id: 'p3', store: 'apple', formule: 'mensuel', produit: 'com.pronowin.premium.monthly',
          etat: 'rembourse', test: false, renouvellementAuto: null,
          premierAchat: '2026-08-01T10:00:00Z', derniereMaj: '2026-08-15T10:00:00Z',
          echeance: '2026-09-01T10:00:00Z', paiements: 1, montant: '14.99 USD', transaction: '2000000700000001',
          compte: { id: 'u3', pseudo: 'compte-supprime', email: null, premium: false, supprime: true },
          anomalie: false },
        { id: 'p4', store: 'apple', formule: 'autre', produit: 'com.pronowin.premium.weekly',
          etat: 'impaye', test: true, renouvellementAuto: true,
          premierAchat: '2026-10-01T10:00:00Z', derniereMaj: '2026-10-04T10:00:00Z',
          echeance: '2026-10-08T10:00:00Z', paiements: 3, montant: null, transaction: '2000000799999999',
          compte: { id: 'u4', pseudo: 'Testeur', email: 'test@example.com', premium: true, supprime: false },
          anomalie: false },
      ],
      notifications: [
        { id: 'n1', store: 'apple', statut: 'traitee', tentatives: 1, recueLe: '2026-10-04T08:00:00Z',
          traiteeLe: '2026-10-04T08:00:01Z', erreur: null, type: 'DID_RENEW' },
        { id: 'n2', store: 'google', statut: 'echec', tentatives: 3, recueLe: '2026-10-03T08:00:00Z',
          traiteeLe: null, erreur: 'Jeton Google refusé', type: 'RENEWED' },
      ],
    },
  }],
  ['achats store (aucun achat)', 'achats_store', {
    ...base, page: 'achats_store', erreur: null,
    filtres: { store: '', etat: '', tests: false, q: '', page: 1 },
    lienStore: () => '/admin/achats-store',
    donnees: {
      stats: {
        actifs: { apple: 0, google: 0 }, nouveaux30j: 0, renouvellements30j: 0,
        resilies: 0, impayes: 0, rembourses: 0, expires30j: 0,
        anomalies: 0, tests: 0, notificationsEnEchec: 0,
      },
      total: 0, page: 1, parPage: 50, abonnements: [], notifications: [],
    },
  }],
  ['achats store (recherche infructueuse)', 'achats_store', {
    ...base, page: 'achats_store', erreur: null,
    filtres: { store: 'google', etat: 'anomalie', tests: false, q: 'personne', page: 1 },
    lienStore: () => '/admin/achats-store',
    donnees: {
      stats: {
        actifs: { apple: 1, google: 0 }, nouveaux30j: 1, renouvellements30j: 0,
        resilies: 0, impayes: 0, rembourses: 0, expires30j: 0,
        anomalies: 0, tests: 0, notificationsEnEchec: 0,
      },
      total: 0, page: 1, parPage: 50, abonnements: [], notifications: [],
    },
  }],
  ['achats store (API muette)', 'achats_store', {
    ...base, page: 'achats_store', donnees: null, erreur: 'connect ECONNREFUSED',
    filtres: { store: '', etat: '', tests: false, q: '', page: 1 },
    lienStore: () => '/admin/achats-store',
  }],

  // ── Paiements Mobile Money (GeniusPay) ──
  //
  // Le cas nominal porte deux paiements bloqués « en cours » depuis cinq jours
  // (vu en production le 18 octobre 2026), un paiement accordé, un abandonné
  // et un paiement de test : les lignes que l'écran existe pour montrer.
  ['paiements mobile money (bloqués)', 'paiements_mobile_money', {
    ...base, page: 'paiements_mobile_money', erreur: null,
    filtres: { etat: '', sandbox: true, q: '', jours: 30, page: 1 },
    lienMM: (f) => '/admin/paiements-mobile-money?page=' + f.page,
    donnees: {
      stats: { jours: 30, encaisses: 1, brut: 6000, frais: 160, net: 5840, bloques: 2, montantBloque: 12000,
        enAttente: 1, abandonnes: 1, echoues: 0, tauxReussite: 50, sandbox: 1 },
      total: 5, page: 1, parPage: 50,
      paiements: [
        { id: 'g1', etat: 'en_cours', statut: 'processing', bloque: true, sandbox: false, formule: 'Mensuel',
          montant: 6000, frais: 760, net: null, moyen: null, reference: 'GP-2026-10-13-0001',
          creeLe: '2026-10-13T11:41:00Z', majLe: '2026-10-13T11:45:00Z', accordeLe: null, ageHeures: 125,
          compte: { id: 'u1', pseudo: 'Awa', email: 'awa@example.com', premium: false, supprime: false } },
        { id: 'g2', etat: 'accorde', statut: 'completed', bloque: false, sandbox: false, formule: 'Mensuel',
          montant: 6000, frais: 160, net: 5840, moyen: 'orange_money', reference: 'GP-2026-10-17-0002',
          creeLe: '2026-10-17T09:00:00Z', majLe: '2026-10-17T09:01:00Z', accordeLe: '2026-10-17T09:01:00Z', ageHeures: 33,
          compte: { id: 'u2', pseudo: 'Issa', email: null, premium: true, supprime: false } },
        { id: 'g3', etat: 'abandonne', statut: 'pending', bloque: false, sandbox: false, formule: 'Annuel',
          montant: 60000, frais: null, net: null, moyen: null, reference: 'GP-2026-10-15-0003',
          creeLe: '2026-10-15T09:00:00Z', majLe: '2026-10-15T09:00:00Z', accordeLe: null, ageHeures: 81,
          compte: { id: 'u3', pseudo: 'compte-supprime', email: null, premium: false, supprime: true } },
        { id: 'g4', etat: 'anomalie', statut: 'anomalie', bloque: true, sandbox: false, formule: 'Mensuel',
          montant: 6000, frais: null, net: null, moyen: 'moov_money', reference: 'GP-2026-10-18-0004',
          creeLe: '2026-10-18T08:00:00Z', majLe: '2026-10-18T08:05:00Z', accordeLe: null, ageHeures: 2,
          compte: { id: 'u4', pseudo: 'Moussa', email: 'moussa@example.com', premium: false, supprime: false } },
        { id: 'g5', etat: 'accorde', statut: 'completed', bloque: false, sandbox: true, formule: 'Mensuel',
          montant: 6000, frais: 0, net: 6000, moyen: 'orange_money', reference: null,
          creeLe: '2026-10-13T08:00:00Z', majLe: '2026-10-13T08:01:00Z', accordeLe: '2026-10-13T08:01:00Z', ageHeures: 130,
          compte: { id: 'u5', pseudo: 'Testeur', email: 'test@example.com', premium: true, supprime: false } },
      ],
    },
  }],
  ['paiements mobile money (aucun paiement)', 'paiements_mobile_money', {
    ...base, page: 'paiements_mobile_money', erreur: null,
    filtres: { etat: '', sandbox: false, q: '', jours: 30, page: 1 },
    lienMM: () => '/admin/paiements-mobile-money',
    donnees: {
      stats: { jours: 30, encaisses: 0, brut: 0, frais: 0, net: 0, bloques: 0, montantBloque: 0,
        enAttente: 0, abandonnes: 0, echoues: 0, tauxReussite: null, sandbox: 0 },
      total: 0, page: 1, parPage: 50, paiements: [],
    },
  }],
  ['paiements mobile money (API muette)', 'paiements_mobile_money', {
    ...base, page: 'paiements_mobile_money', donnees: null, erreur: 'connect ECONNREFUSED',
    filtres: { etat: '', sandbox: false, q: '', jours: 30, page: 1 },
    lienMM: () => '/admin/paiements-mobile-money',
  }],

  // ── Résumés de match ──
  //
  // Les trois états d'un résumé : dans le fil (le titre faux du 22 octobre
  // 2026, corrigé), sorti du fil après trois jours, retiré à la main.
  ['résumés (liste)', 'resumes', {
    ...base, page: 'resumes', erreur: null,
    filtres: { genre: 'resume', filtre: 'tous', q: '', page: 1 },
    lienResumes: (f) => '/admin/resumes?page=' + f.page,
    donnees: {
      stats: { total: 61, dansLeFil: 23, masques: 1, modifies: 1 },
      total: 3, page: 1, parPage: 30,
      resumes: [
        { id: 'r1', matchId: 'm1', genre: 'resume', ligue: 'UEFA Champions League',
          titre: 'Lask Linz s\'impose chez Sporting CP (2-3), malgré le doublé de Luis Suárez',
          titreEn: 'Lask Linz win 3-2 at Sporting CP, despite Luis Suárez scoring twice',
          resume: 'Buts — …', resumeEn: 'Goals — …', creeLe: '2026-10-22T12:22:00Z',
          masque: false, modifieLe: '2026-10-22T12:45:00Z', modifiePar: 'Carlos',
          dansLeFil: true, quitteLeFil: '2026-10-25T12:22:00Z',
          match: { domicile: 'Sporting CP', exterieur: 'Lask Linz', score: '2-3', date: '2026-10-21T19:00:00Z', pronostique: false } },
        { id: 'r2', matchId: 'm2', genre: 'resume', ligue: 'Bundesliga',
          titre: 'Bayer Leverkusen renverse SC Freiburg (2-1)', titreEn: 'Bayer Leverkusen come from behind to beat SC Freiburg 2-1',
          resume: 'Buts — …', resumeEn: 'Goals — …', creeLe: '2026-10-18T16:44:00Z',
          masque: false, modifieLe: null, modifiePar: null, dansLeFil: false, quitteLeFil: '2026-10-21T16:44:00Z',
          match: { domicile: 'Bayer Leverkusen', exterieur: 'SC Freiburg', score: '2-1', date: '2026-10-18T13:30:00Z', pronostique: true } },
        { id: 'r3', matchId: 'm3', genre: 'resume', ligue: 'Ligue 1',
          titre: 'Lens s\'impose face à Lille (1-0)', titreEn: 'Lens beat Lille 1-0',
          resume: 'Buts — …', resumeEn: 'Goals — …', creeLe: '2026-10-21T22:10:00Z',
          masque: true, modifieLe: null, modifiePar: null, dansLeFil: false, quitteLeFil: '2026-10-24T22:10:00Z',
          match: null },
      ],
    },
  }],
  ['résumés (aucun)', 'resumes', {
    ...base, page: 'resumes', erreur: null,
    filtres: { genre: 'resume', filtre: 'masques', q: 'Arsenal', page: 1 },
    lienResumes: () => '/admin/resumes',
    donnees: { stats: { total: 0, dansLeFil: 0, masques: 0, modifies: 0 }, total: 0, page: 1, parPage: 30, resumes: [] },
  }],
  ['résumés (API muette)', 'resumes', {
    ...base, page: 'resumes', donnees: null, erreur: 'connect ECONNREFUSED',
    filtres: { genre: 'resume', filtre: 'tous', q: '', page: 1 },
    lienResumes: () => '/admin/resumes',
  }],
  ['résumé (correction)', 'resume_form', {
    ...base, page: 'resumes', saisie: null,
    resume: { id: 'r1', matchId: 'm1', genre: 'resume', ligue: 'UEFA Champions League',
      titre: 'Lask Linz s\'impose chez Sporting CP (2-3), doublé de Luis Suárez',
      titreEn: 'Lask Linz win 3-2 at Sporting CP, Luis Suárez scores twice',
      resume: 'Buts — Sporting CP : Luis Suárez (30\', 70\') · Lask Linz : …\n\nPossession : 61 % – 39 %.',
      resumeEn: 'Goals — Sporting CP: Luis Suárez (30\', 70\') · Lask Linz: …', creeLe: '2026-10-22T12:22:00Z',
      masque: false, modifieLe: null, modifiePar: null, dansLeFil: true, quitteLeFil: '2026-10-25T12:22:00Z',
      match: { domicile: 'Sporting CP', exterieur: 'Lask Linz', score: '2-3', date: '2026-10-21T19:00:00Z', pronostique: false } },
  }],
  // Les combinés publiés (11 décembre 2026) : à venir avec une sélection
  // VIP, en cours avec une sélection libre à régler, perdu, retiré.
  ['combinés (liste)', 'combines', {
    ...base, page: 'combines', erreur: null, pageCourante: 1,
    donnees: { total: 3, page: 1, parPage: 30, combines: [
      { id: 'cb1', titre: 'Combiné du jour', titreEn: null, analyse: null, analyseEn: null, codeCoupon: 'K7Q2M', coteTotale: 2.59,
        premierCoupEnvoi: '2026-12-12T19:00:00Z', retire: false, auteur: 'Carlos', publieLe: '2026-12-11T10:00:00Z',
        resultat: null, etat: 'a_venir', modifiable: true,
        selections: [
          { id: 's1', source: 'pronostic', commence: false, resultat: null, rencontre: 'Arsenal – Chelsea' },
          { id: 's2', source: 'libre', commence: false, resultat: null, rencontre: 'Lens – Lille' },
        ] },
      { id: 'cb2', titre: 'Le combiné du soir', codeCoupon: 'ZZ99', coteTotale: 4.1, premierCoupEnvoi: '2026-12-11T18:00:00Z',
        retire: false, auteur: 'Carlos', publieLe: '2026-12-11T08:00:00Z', resultat: null, etat: 'en_cours', modifiable: false,
        selections: [
          { id: 's3', source: 'libre', commence: true, resultat: null, rencontre: 'Lens – Lille' },
          { id: 's4', source: 'detachee', commence: true, resultat: null, rencontre: 'PSG – Monaco' },
        ] },
      { id: 'cb3', titre: 'Combiné retiré', codeCoupon: 'AB12', coteTotale: 3, premierCoupEnvoi: '2026-12-13T18:00:00Z',
        retire: true, auteur: 'Carlos', publieLe: '2026-12-10T08:00:00Z', resultat: null, etat: 'a_venir', modifiable: true,
        selections: [{ id: 's5', source: 'libre', commence: false, resultat: null, rencontre: 'A – B' }] },
    ] },
  }],
  ['combinés (aucun)', 'combines', {
    ...base, page: 'combines', erreur: null, pageCourante: 1, donnees: { total: 0, page: 1, parPage: 30, combines: [] },
  }],
  ['combinés (API muette)', 'combines', {
    ...base, page: 'combines', donnees: null, erreur: 'connect ECONNREFUSED', pageCourante: 1,
  }],
  ['combiné (nouveau)', 'combine_form', {
    ...base, page: 'combines', erreur: null, saisie: null,
    eligibles: [
      { id: 'p1', matchId: 'm1', rencontre: 'Arsenal – Chelsea', ligue: 'Premier League', coupEnvoi: '2026-12-12T19:00:00Z',
        selection: 'Arsenal gagne', cote: 1.85, premium: false },
      { id: 'p2', matchId: 'm2', rencontre: 'Real Madrid – Barcelone', ligue: 'La Liga', coupEnvoi: '2026-12-13T20:00:00Z',
        selection: 'Les deux équipes marquent', cote: 1.62, premium: true },
    ],
  }],
  ['combiné (saisie refusée)', 'combine_form', {
    ...base, page: 'combines', erreur: null, error: 'Code coupon invalide : 3 à 40 lettres ou chiffres.',
    saisie: { titre: 'Combiné du jour', titre_en: '', analyse: '', analyse_en: '', code_coupon: 'K7 Q2', notifier: false,
      selections: [{ pronostic_id: 'p1', cote: 1.9 },
        { libre: { rencontre: 'Lens – Lille', selection: 'Plus de 1,5 but', selection_en: '', cote: 1.4, coup_envoi: '2026-12-13T15:00:00Z' } }] },
    eligibles: [{ id: 'p1', matchId: 'm1', rencontre: 'Arsenal – Chelsea', ligue: 'Premier League', coupEnvoi: '2026-12-12T19:00:00Z',
      selection: 'Arsenal gagne', cote: 1.85, premium: false }],
  }],
  ['combiné (pronostics indisponibles)', 'combine_form', {
    ...base, page: 'combines', erreur: 'connect ECONNREFUSED', saisie: null, eligibles: [],
  }],
  ['combiné (fiche à venir)', 'combine_detail', {
    ...base, page: 'combines', saisie: null,
    combine: { id: 'cb1', titre: 'Combiné du jour', titreEn: 'Acca of the day', analyse: 'Deux favoris à domicile.', analyseEn: null,
      codeCoupon: 'K7Q2M', coteTotale: 2.59, premierCoupEnvoi: '2026-12-12T19:00:00Z', retire: false, auteur: 'Carlos',
      publieLe: '2026-12-11T10:00:00Z', resultat: null, etat: 'a_venir', modifiable: true,
      selections: [
        { id: 's1', ordre: 0, rencontre: 'Arsenal – Chelsea', selection: 'Arsenal gagne', selectionEn: 'Arsenal win', cote: 1.85,
          coupEnvoi: '2026-12-12T19:00:00Z', premium: true, source: 'pronostic', pronosticId: 'p1', matchId: 'm1',
          resultatPronostic: null, resultatFixe: null, resultat: null, commence: false, statut_match: 'SCHEDULED', score: null },
        { id: 's2', ordre: 1, rencontre: 'Lens – Lille', selection: 'Plus de 1,5 but', selectionEn: null, cote: 1.4,
          coupEnvoi: '2026-12-13T15:00:00Z', premium: false, source: 'libre', pronosticId: null, matchId: null,
          resultatPronostic: null, resultatFixe: null, resultat: null, commence: false, statut_match: null, score: null },
      ] },
  }],
  ['combiné (fiche en cours, à régler)', 'combine_detail', {
    ...base, page: 'combines', saisie: null, success: 'Sélection « Lens – Lille » réglée.',
    combine: { id: 'cb2', titre: 'Le combiné du soir', titreEn: null, analyse: null, analyseEn: null,
      codeCoupon: 'ZZ99', coteTotale: 4.1, premierCoupEnvoi: '2026-12-11T18:00:00Z', retire: false, auteur: 'Carlos',
      publieLe: '2026-12-11T08:00:00Z', resultat: null, etat: 'en_cours', modifiable: false,
      selections: [
        { id: 's3', ordre: 0, rencontre: 'Lens – Lille', selection: 'Plus de 1,5 but', selectionEn: null, cote: 1.4,
          coupEnvoi: '2026-12-11T18:00:00Z', premium: false, source: 'libre', pronosticId: null, matchId: null,
          resultatPronostic: null, resultatFixe: 'WIN', resultat: 'WIN', commence: true, statut_match: null, score: null },
        { id: 's4', ordre: 1, rencontre: 'PSG – Monaco', selection: 'PSG gagne', selectionEn: 'PSG win', cote: 1.6,
          coupEnvoi: '2026-12-11T20:00:00Z', premium: false, source: 'detachee', pronosticId: null, matchId: 'm4',
          resultatPronostic: null, resultatFixe: null, resultat: null, commence: true, statut_match: 'LIVE', score: '1-0' },
        { id: 's5', ordre: 2, rencontre: 'Inter – Milan', selection: 'Inter gagne', selectionEn: 'Inter win', cote: 1.83,
          coupEnvoi: '2026-12-11T19:45:00Z', premium: false, source: 'pronostic', pronosticId: 'p5', matchId: 'm5',
          resultatPronostic: 'LOSS', resultatFixe: null, resultat: 'LOSS', commence: true, statut_match: 'FINISHED', score: '0-1' },
      ] },
  }],
  ['combiné (fiche retiré)', 'combine_detail', {
    ...base, page: 'combines', saisie: { titre: 'X', code_coupon: 'bad code' }, error: 'Code coupon invalide.',
    combine: { id: 'cb3', titre: 'Combiné retiré', titreEn: null, analyse: null, analyseEn: null,
      codeCoupon: 'AB12', coteTotale: 3, premierCoupEnvoi: '2026-12-13T18:00:00Z', retire: true, auteur: 'Carlos',
      publieLe: '2026-12-10T08:00:00Z', resultat: null, etat: 'a_venir', modifiable: true,
      selections: [] },
  }],
  // Les montantes (13 décembre 2026) : en cours avec un palier en jeu,
  // gagnée, perdue ; la fiche ; le formulaire ; un palier dans le formulaire
  // du combiné.
  ['montantes (liste)', 'montantes', {
    ...base, page: 'montantes', erreur: null,
    donnees: { montantes: [
      { id: 'mt1', titre: 'Montante de la semaine', miseDepart: 1000, objectif: 50000, capital: 2400, statut: 'en_cours',
        creeLe: '2026-12-10T08:00:00Z', auteur: 'Carlos', palierEnJeu: 3, peutAjouterPalier: false, prochainNumero: 4,
        paliers: [{ numero: 1 }, { numero: 2 }, { numero: 3 }] },
      { id: 'mt2', titre: 'Montante de novembre', miseDepart: 2000, objectif: 20000, capital: 21500, statut: 'gagnee',
        creeLe: '2026-11-10T08:00:00Z', auteur: 'Carlos', palierEnJeu: null, peutAjouterPalier: false, prochainNumero: 6,
        paliers: [{ numero: 1 }, { numero: 2 }, { numero: 3 }, { numero: 4 }, { numero: 5 }] },
      { id: 'mt3', titre: 'Montante express', miseDepart: 1000, objectif: 10000, capital: 0, statut: 'perdue',
        creeLe: '2026-12-01T08:00:00Z', auteur: 'Carlos', palierEnJeu: null, peutAjouterPalier: false, prochainNumero: 3,
        paliers: [{ numero: 1 }, { numero: 2 }, { numero: null }] },
    ] },
  }],
  ['montantes (aucune)', 'montantes', { ...base, page: 'montantes', erreur: null, donnees: { montantes: [] } }],
  ['montantes (API muette)', 'montantes', { ...base, page: 'montantes', erreur: 'connect ECONNREFUSED', donnees: null }],
  ['montante (nouvelle)', 'montante_form', { ...base, page: 'montantes', saisie: null }],
  ['montante (saisie refusée)', 'montante_form', {
    ...base, page: 'montantes', error: 'Objectif invalide : un nombre entier de FCFA, supérieur à la mise de départ.',
    saisie: { titre: 'Montante', titre_en: '', description: '', description_en: '', mise_depart: '5000', objectif: '4000' },
  }],
  ['montante (fiche, palier en jeu)', 'montante_detail', {
    ...base, page: 'montantes', success: 'Palier 3 publié : il est dans l’onglet Montante de l’application.',
    montante: { id: 'mt1', titre: 'Montante de la semaine', titreEn: null, description: 'Des favoris, un palier par jour.', descriptionEn: null,
      miseDepart: 1000, objectif: 50000, arreteeLe: null, auteur: 'Carlos', creeLe: '2026-12-10T08:00:00Z',
      statut: 'en_cours', capital: 2400, prochainNumero: 4, peutAjouterPalier: false, palierEnJeu: 3,
      paliers: [
        { id: 'p1', numero: 1, mise: 1000, capitalApres: 1500, retire: false, etat: 'gagne', coteTotale: 1.5, codeCoupon: 'AB12',
          premierCoupEnvoi: '2026-12-10T19:00:00Z', selections: [{ commence: true, source: 'pronostic', resultat: 'WIN' }] },
        { id: 'p2', numero: null, mise: null, capitalApres: null, retire: true, etat: 'a_venir', coteTotale: 1.7, codeCoupon: 'CD34',
          premierCoupEnvoi: '2026-12-11T19:00:00Z', selections: [{ commence: false, source: 'libre', resultat: null }] },
        { id: 'p3', numero: 2, mise: 1500, capitalApres: 2400, retire: false, etat: 'gagne', coteTotale: 1.6, codeCoupon: 'EF56',
          premierCoupEnvoi: '2026-12-11T20:00:00Z', selections: [{ commence: true, source: 'libre', resultat: 'WIN' }] },
        { id: 'p4', numero: 3, mise: 2400, capitalApres: null, retire: false, etat: 'en_cours', coteTotale: 1.45, codeCoupon: 'GH78',
          premierCoupEnvoi: '2026-12-13T15:00:00Z', selections: [{ commence: true, source: 'libre', resultat: null }, { commence: false, source: 'pronostic', resultat: null }] },
      ] },
  }],
  ['montante (fiche, sans palier)', 'montante_detail', {
    ...base, page: 'montantes',
    montante: { id: 'mt4', titre: 'Montante neuve', titreEn: null, description: null, descriptionEn: null,
      miseDepart: 1000, objectif: 50000, arreteeLe: null, auteur: 'Carlos', creeLe: '2026-12-13T08:00:00Z',
      statut: 'en_cours', capital: 1000, prochainNumero: 1, peutAjouterPalier: true, palierEnJeu: null, paliers: [] },
  }],
  ['montante (palier à publier)', 'combine_form', {
    ...base, page: 'montantes', erreur: null, saisie: null,
    montante: { id: 'mt4', titre: 'Montante neuve', capital: 1000, objectif: 50000, prochainNumero: 1, peutAjouterPalier: true },
    eligibles: [{ id: 'p1', matchId: 'm1', rencontre: 'Arsenal – Chelsea', ligue: 'Premier League', coupEnvoi: '2026-12-14T19:00:00Z',
      selection: 'Arsenal gagne', cote: 1.85, premium: false }],
  }],
  ['montante (palier, fiche du combiné)', 'combine_detail', {
    ...base, page: 'montantes', saisie: null,
    combine: { id: 'p4', titre: 'Palier 3', titreEn: null, analyse: null, analyseEn: null, montanteId: 'mt1', palier: 3,
      codeCoupon: 'GH78', coteTotale: 1.45, premierCoupEnvoi: '2026-12-13T15:00:00Z', retire: false, auteur: 'Carlos',
      publieLe: '2026-12-12T20:00:00Z', resultat: null, etat: 'en_cours', modifiable: false,
      selections: [
        { id: 's9', ordre: 0, rencontre: 'Lens – Lille', selection: 'Lens gagne', selectionEn: null, cote: 1.45,
          coupEnvoi: '2026-12-13T15:00:00Z', premium: false, source: 'libre', pronosticId: null, matchId: null,
          resultatPronostic: null, resultatFixe: null, resultat: null, commence: true, statut_match: null, score: null },
      ] },
  }],
  ['avant-matchs (liste)', 'resumes', {
    ...base, page: 'resumes', erreur: null,
    filtres: { genre: 'avant_match', filtre: 'dans_le_fil', q: '', page: 1 },
    lienResumes: (f) => '/admin/resumes?genre=avant_match&page=' + f.page,
    donnees: {
      genre: 'avant_match',
      stats: { total: 12, dansLeFil: 9, masques: 0, modifies: 0 },
      total: 1, page: 1, parPage: 30,
      resumes: [
        { id: 'a1', matchId: 'm9', genre: 'avant_match', ligue: 'Premier League',
          titre: 'Avant-match : Arsenal (2e) reçoit Chelsea (5e)', titreEn: 'Preview: Arsenal (2nd) host Chelsea (5th)',
          resume: 'Premier League. …', resumeEn: 'Premier League. …', creeLe: '2026-10-24T09:00:00Z',
          masque: false, modifieLe: null, modifiePar: null, dansLeFil: true, quitteLeFil: '2026-10-25T16:30:00Z',
          match: { domicile: 'Arsenal', exterieur: 'Chelsea', score: null, date: '2026-10-25T16:30:00Z', pronostique: true } },
      ],
    },
  }],
  ['avant-matchs (aucun)', 'resumes', {
    ...base, page: 'resumes', erreur: null,
    filtres: { genre: 'avant_match', filtre: 'tous', q: '', page: 1 },
    lienResumes: () => '/admin/resumes?genre=avant_match',
    donnees: { genre: 'avant_match', stats: { total: 0, dansLeFil: 0, masques: 0, modifies: 0 }, total: 0, page: 1, parPage: 30, resumes: [] },
  }],
  ['avant-match (correction)', 'resume_form', {
    ...base, page: 'resumes', saisie: null,
    resume: { id: 'a1', matchId: 'm9', genre: 'avant_match', ligue: 'Premier League',
      titre: 'Avant-match : Arsenal (2e) reçoit Chelsea (5e)', titreEn: 'Preview: Arsenal (2nd) host Chelsea (5th)',
      resume: 'Premier League. Arsenal, 2e avec 17 points, reçoit Chelsea, 5e avec 14 points.\n\nLe pronostic PronoWin de ce match est sur sa fiche.',
      resumeEn: 'Premier League. Arsenal, 2nd on 17 points, host Chelsea, 5th on 14 points.', creeLe: '2026-10-24T09:00:00Z',
      masque: false, modifieLe: null, modifiePar: null, dansLeFil: true, quitteLeFil: '2026-10-25T16:30:00Z',
      match: { domicile: 'Arsenal', exterieur: 'Chelsea', score: null, date: '2026-10-25T16:30:00Z', pronostique: true } },
  }],
  ['résumé (saisie refusée, retiré du fil)', 'resume_form', {
    ...base, page: 'resumes', error: 'Titre : ne peut pas être vide.',
    saisie: { titre: '', titre_en: 'Lens beat Lille 1-0', resume: 'Texte tapé', resume_en: 'Typed text' },
    resume: { id: 'r3', matchId: 'm3', genre: 'resume', ligue: 'Ligue 1', titre: 'Lens s\'impose face à Lille (1-0)', titreEn: 'Lens beat Lille 1-0',
      resume: 'Buts — …', resumeEn: 'Goals — …', creeLe: '2026-10-21T22:10:00Z',
      masque: true, modifieLe: '2026-10-22T09:00:00Z', modifiePar: 'Awa', dansLeFil: false, quitteLeFil: '2026-10-24T22:10:00Z',
      match: null },
  }],

  // ── Méthodes de paiement ──
  ['paiements (liste)', 'paiements', {
    ...base, page: 'paiements',
    methodes: [
      { id: 'a1', key: 'orange_money', label: 'Orange Money', phone: '22645568158', isActive: true,  sortOrder: 0 },
      { id: 'a2', key: 'moov_money',   label: 'Moov Money',   phone: '22660012181', isActive: false, sortOrder: 1 },
    ],
    erreur: null,
  }],
  ['paiements (vide)', 'paiements', {
    ...base, page: 'paiements', methodes: [], erreur: null,
  }],
  ['paiements (API muette)', 'paiements', {
    ...base, page: 'paiements', methodes: null, erreur: 'connect ECONNREFUSED',
  }],

  // ── Historique ──
  ['historique (avec données)', 'historique', {
    ...base, page: 'historique',
    data: [fakeTx], total: 1, page: 1, perPage: 20, totalPages: 1,
    search: '', status: '', method: '',
    dateFrom: '', dateTo: '', amount_min: '', amount_max: '', sortBy: 'date',
    stats: txStats,
  }],
  ['historique (vide + filtres)', 'historique', {
    ...base, page: 'historique',
    data: [], total: 0, page: 1, perPage: 20, totalPages: 0,
    search: 'John', status: 'completed', method: 'orange_money',
    dateFrom: '2024-01-01', dateTo: '2024-12-31', amount_min: '1000', amount_max: '50000', sortBy: 'amount',
    stats: txStats,
  }],

  // ── Actualités ──
  ['actualites (liste)', 'actualites', {
    ...base, page: 'actualites',
    data: [fakeArt], total: 1, page: 1, perPage: 12, totalPages: 1,
    search: '', category: '', status: '',
    stats: { total: 1, published: 1, draft: 0, pinned: 0, premium: 0, totalViews: 42 },
  }],
  ['actualites (vide)', 'actualites', {
    ...base, page: 'actualites',
    data: [], total: 0, page: 1, perPage: 12, totalPages: 0,
    search: 'xyz', category: 'promo', status: 'published',
    stats: { total: 0, published: 0, draft: 0, pinned: 0, premium: 0, totalViews: 0 },
  }],
  ['actualite_form (new)', 'actualite_form', {
    ...base, page: 'actualites', article: null, isEdit: false,
  }],
  ['actualite_form (edit)', 'actualite_form', {
    ...base, page: 'actualites', article: fakeArt, isEdit: true,
  }],

  // ── Notifications ──
  ['notifications (avec historique)', 'notifications', {
    ...base, page: 'notifications',
    SEGMENTS, history: notifHistory, histStats, searchH: '',
  }],
  ['notifications (programmées)', 'notifications', {
    ...base, page: 'notifications',
    SEGMENTS, history: notifHistory, histStats, searchH: '',
    heureLocale: require('./lib/programmation').heureLocale, valeurProgrammation: '2026-10-06T18:00',
    programmations: {
      aVenir: [
        { id: 'n1', type: 'notification', statut: 'prevue', prevueLe: '2026-10-06T18:00:00.000Z', creeePar: 'Carlos',
          charge: { segment: 'premium', title: 'Le choc de ce soir', body: 'Notre pronostic est en ligne.' } },
        { id: 'n2', type: 'notification', statut: 'en_cours', prevueLe: '2026-10-05T18:00:00.000Z', creeePar: null,
          charge: { segment: 'all', title: 'En cours d\'envoi', body: '…' } },
      ],
      passees: [
        { id: 'n3', type: 'notification', statut: 'executee', prevueLe: '2026-10-04T18:00:00.000Z',
          compteRendu: 'Envoyée à 412 membres.', charge: { segment: 'all', title: 'Bilan de la semaine', body: '…' } },
        { id: 'n4', type: 'notification', statut: 'echec', prevueLe: '2026-10-03T18:00:00.000Z',
          compteRendu: 'Non envoyée : 95 minutes de retard sur l\'heure prévue.', charge: { segment: 'free', title: 'Offre', body: '…' } },
        { id: 'n5', type: 'notification', statut: 'annulee', prevueLe: '2026-10-02T18:00:00.000Z',
          compteRendu: 'Annulée par Carlos.', charge: { segment: 'all', title: 'Doublon', body: '…' } },
      ],
    },
  }],
  ['notifications (vide)', 'notifications', {
    ...base, page: 'notifications',
    SEGMENTS, history: [],
    histStats: { total: 0, totalSent: 0, thisWeek: 0, thisMonth: 0 },
    searchH: '',
  }],
  ['notifications (recherche)', 'notifications', {
    ...base, page: 'notifications',
    SEGMENTS, history: notifHistory, histStats, searchH: 'test',
  }],

  // ── Modération des commentaires ──
  ['moderation (à traiter)', 'moderation', {
    ...base, page: 2, statut: 'en_attente', total: 25, totalPages: 2, aTraiter: 25,
    data: [{
      comment_id: 'c1', contenu: 'Quel <b>arbitre</b>, franchement', masque: true, publie_le: now,
      auteur: { id: 'u1', pseudo: 'Kofi' }, match: 'ASEC – Africa Sports',
      signalements: [
        { motif: 'insulte', detail: 'vise un joueur', statut: 'en_attente', par: 'Awa', le: now, traite_par: null, traite_le: null },
        { motif: 'inconnu', detail: null, statut: 'en_attente', par: 'Moussa', le: now, traite_par: null, traite_le: null },
      ],
    }],
  }],
  ['moderation (traités)', 'moderation', {
    ...base, page: 1, statut: 'traites', total: 1, totalPages: 1, aTraiter: 0,
    data: [{
      comment_id: 'c2', contenu: 'Avis tranché', masque: false, publie_le: now,
      auteur: { id: 'u2', pseudo: 'Ali' }, match: 'Domicile – Extérieur',
      signalements: [{ motif: 'spam', detail: null, statut: 'rejete', par: 'Awa', le: now, traite_par: 'Carlos', traite_le: now }],
    }],
  }],
  ['moderation (vide, erreur)', 'moderation', {
    ...base, page: 1, statut: 'en_attente', total: 0, totalPages: 1, aTraiter: 0, data: [],
    error: 'API injoignable',
  }],

  // ── Avis des utilisateurs ──
  ['avis (nouveaux, capture)', 'avis', {
    ...base, filtre: 'nouveaux', page: 1, total: 2, totalPages: 1, nouveaux: 2,
    data: [
      { id: 'a1', message: 'Le score <b>reste</b> à 0-0 alors que le but est marqué.', email: 'kofi@exemple.bf',
        plateforme: 'ios', versionApp: '1.0.35 (51)', traite: false, traiteLe: null, creeLe: now,
        utilisateur: { id: 'u1', pseudo: 'Kofi' }, aCapture: true,
        capture: 'https://seau.s3.amazonaws.com/avis/u1/x.png?X-Amz-Signature=abc' },
      { id: 'a2', message: 'Ajoutez la Ligue 1 burkinabè.', email: 'fan@exemple.bf',
        plateforme: 'android', versionApp: null, traite: false, traiteLe: null, creeLe: now,
        utilisateur: null, aCapture: true, capture: null },
    ],
  }],
  ['avis (traités)', 'avis', {
    ...base, filtre: 'traites', page: 2, total: 31, totalPages: 2, nouveaux: 0,
    data: [{ id: 'a3', message: 'Merci pour la mise à jour.', email: null, plateforme: null, versionApp: null,
      traite: true, traiteLe: now, creeLe: now, utilisateur: { id: 'u2', pseudo: 'Ali' }, aCapture: false, capture: null }],
  }],
  ['avis (vide, erreur)', 'avis', {
    ...base, filtre: 'nouveaux', page: 1, total: 0, totalPages: 1, nouveaux: 0, data: [],
    error: 'API injoignable',
  }],

  // ── Bannissements ──
  ['bans (actifs)', 'bans', {
    ...base, page: 'bans',
    bans: [
      { id: 'b1', userId: 'u1', pseudo: 'TricheUser', reason: 'Fraude avérée', durationDays: 30,
        bannedAt: new Date(Date.now()-86400000*3).toISOString(), bannedBy: 'Carlos',
        bannedIp: '127.0.0.1', expiresAt: new Date(Date.now()+86400000*27).toISOString(),
        active: true, unbannedAt: null, unbannedBy: null, unbanReason: null },
      { id: 'b2', userId: 'u2', pseudo: 'SpamBot', reason: 'Spam', durationDays: 0,
        bannedAt: new Date(Date.now()-86400000*10).toISOString(), bannedBy: 'Carlos',
        bannedIp: '127.0.0.1', expiresAt: null,
        active: true, unbannedAt: null, unbannedBy: null, unbanReason: null },
    ],
    total: 2, page: 1, perPage: 20, totalPages: 1,
    filter: 'active', search: '',
    stats: { active: 2, permanent: 1, temporary: 1, total: 5, expiringSoon: 0, today: 0 },
  }],
  ['bans (expiré + levé)', 'bans', {
    ...base, page: 'bans',
    bans: [
      { id: 'b3', userId: 'u3', pseudo: 'OldBan', reason: 'Test', durationDays: 1,
        bannedAt: new Date(Date.now()-86400000*5).toISOString(), bannedBy: 'Carlos',
        bannedIp: '127.0.0.1', expiresAt: new Date(Date.now()-86400000*4).toISOString(),
        active: false, unbannedAt: new Date(Date.now()-86400000*4).toISOString(),
        unbannedBy: 'Carlos', unbanReason: 'Levé manuellement' },
    ],
    total: 1, page: 1, perPage: 20, totalPages: 1,
    filter: 'expired', search: '',
    stats: { active: 2, permanent: 1, temporary: 1, total: 5, expiringSoon: 1, today: 1 },
  }],
  // Réactivation des comptes dont le ban a expiré : la bannière doit dire ce
  // qui a été fait, et signaler ce qui n'a pas pu l'être.
  ['bans (comptes réactivés)', 'bans', {
    ...base, page: 'bans',
    bans: [], total: 0, page: 1, perPage: 20, totalPages: 1,
    filter: 'active', search: '',
    stats: { active:0, permanent:0, temporary:0, total:3, expiringSoon:0, today:0 },
    settings: {},
    restauration: { restaures: [{ pseudo: 'Parieur_NV8VJ' }, { pseudo: 'Testeur' }], echecs: 0 },
    success: null, error: null,
  }],
  ['bans (réactivation impossible)', 'bans', {
    ...base, page: 'bans',
    bans: [], total: 0, page: 1, perPage: 20, totalPages: 1,
    filter: 'active', search: '',
    stats: { active:0, permanent:0, temporary:0, total:2, expiringSoon:0, today:0 },
    settings: {},
    restauration: { restaures: [], echecs: 2 },
    success: null, error: null,
  }],
  ['bans (vide + recherche)', 'bans', {
    ...base, page: 'bans',
    bans: [], total: 0, page: 1, perPage: 20, totalPages: 0,
    filter: 'all', search: 'xyz',
    stats: { active: 0, permanent: 0, temporary: 0, total: 0, expiringSoon: 0, today: 0 },
  }],

  // ── Paramètres ──
  ['settings (complet)', 'settings', {
    ...base, page: 'settings',
    settings: {
      maintenanceMode: false, maintenanceMessage: 'Maintenance en cours.',
      announcementEnabled: true, announcementText: 'Mise à jour ce soir.', announcementType: 'info',
      panelTitle: 'PronoWin Admin', timezone: 'Europe/Paris',
      sessionTimeoutMin: 60, loginMaxAttempts: 5, loginBlockMinutes: 15,
      updatedAt: new Date().toISOString(), updatedBy: 'Carlos',
    },
    sysInfo: { nodeVersion: 'v20.0.0', port: 4000, env: 'development', uptime: '2h 34min', memMb: '128 MB' },
    appConfig: {
      valeurs: {
        APP_MIN_VERSION: '1.0.0', APP_LATEST_VERSION: '1.2.0', APP_FORCE_UPDATE: 'false',
        APK_MIN_VERSION: '1.0.0', APK_LATEST_VERSION: '1.3.1', APK_FORCE_UPDATE: 'true',
        APK_URL: 'https://pronowin.com/telecharger/pronowin.apk',
        APP_UPDATE_MESSAGE: 'Nouvelle version disponible.',
        BANKROLL_PLAFOND_EXPOSITION: '15',
        COUVERTURE_SEUIL_DEFAUT: '70',
      },
      origine: {
        APP_MIN_VERSION: 'env', APP_LATEST_VERSION: 'base', APP_FORCE_UPDATE: 'env',
        APK_MIN_VERSION: 'base', APK_LATEST_VERSION: 'base', APK_FORCE_UPDATE: 'base',
        APK_URL: 'base', APP_UPDATE_MESSAGE: 'env',
      },
    }, appConfigErr: null,
    dataFiles: [
      { key: 'sub_admins',   name: 'sub_admins',   size: '4.2 Ko', count: 3 },
      { key: 'audit_log',    name: 'audit_log',     size: '18 Ko',  count: 142 },
      { key: 'notifications',name: 'notifications_history', size: '2.1 Ko', count: 9 },
      { key: 'settings',     name: 'settings',      size: '1.1 Ko', count: null },
      { key: 'bans',         name: 'bans',          size: '0.8 Ko', count: 2 },
      { key: 'actualites',   name: 'actualites',    size: '5.4 Ko', count: 7 },
    ],
  }],
  ['settings (panneau non redémarré)', 'settings', {
    ...base, page: 'settings',
    settings: {
      maintenanceMode: false, maintenanceMessage: '',
      announcementEnabled: false, announcementText: '', announcementType: 'info',
      panelTitle: 'PronoWin Admin', timezone: 'Europe/Paris',
      sessionTimeoutMin: 60, loginMaxAttempts: 5, loginBlockMinutes: 15,
      updatedAt: null, updatedBy: null,
    },
    sysInfo: { nodeVersion: 'v20.0.0', port: 4000, env: 'development', uptime: '18h', memMb: '65 MB' },
    dataFiles: [],
    // `appConfig` volontairement absent : c'est l'ancienne route en mémoire.
  }],

  ['settings (maintenance active)', 'settings', {
    ...base, page: 'settings',
    settings: {
      maintenanceMode: true, maintenanceMessage: 'Panel fermé.',
      announcementEnabled: false, announcementText: '', announcementType: 'warning',
      panelTitle: 'PronoWin Admin', timezone: 'Africa/Abidjan',
      sessionTimeoutMin: 30, loginMaxAttempts: 3, loginBlockMinutes: 30,
      updatedAt: null, updatedBy: null,
    },
    sysInfo: { nodeVersion: 'v18.16.0', port: 4000, env: 'production', uptime: '5j 12h', memMb: '256 MB' },
    // API injoignable : la section doit se dégrader, pas faire tomber la page.
    appConfig: null, appConfigErr: 'connect ECONNREFUSED 127.0.0.1:3000',
    dataFiles: [],
  }],
];

// ── Runner ─────────────────────────────────────────────────────────────────────
const opts = { views: [path.join(__dirname, 'views')] };
// Réutilisable comme module : le banc de prévisualisation sert les mêmes cas,
// ce qui évite d'entretenir deux jeux de données divergents.
if (require.main !== module) { module.exports = { views, opts }; return; }

let ok = 0, fail = 0;
const total = views.length;

views.forEach(([label, view, locals]) => {
  ejs.renderFile('views/' + view + '.ejs', locals, opts, (err, html) => {
    if (err) {
      const lines = err.message.split('\n').slice(0, 4).join(' | ');
      console.error('❌  [' + label + ']\n    ' + lines);
      fail++;
    } else {
      console.log('✅  [' + label + '] – ' + html.split('\n').length + ' lignes');
      ok++;
    }
    if (ok + fail === total) {
      console.log('\n' + '═'.repeat(58));
      if (fail === 0) {
        console.log('🎉  TOUT PASSE — ' + ok + '/' + total + ' vues OK');
      } else {
        console.log('⚠️   ' + fail + ' ECHEC(S) / ' + total + ' — ' + ok + ' OK');
      }
      console.log('═'.repeat(58));
      process.exit(fail > 0 ? 1 : 0);
    }
  });
});
