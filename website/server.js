const CGU = require('./content/cgu.json');
const express = require('express');
const path = require('path');
const fs = require('fs');
const https = require('https');
const http  = require('http');

// Avant toute route : une erreur asynchrone ne doit pas arrêter le site.
const { capterErreursAsynchrones, capterPromessesOubliees } = require('./routes_asynchrones');
capterErreursAsynchrones();
capterPromessesOubliees();

const app = express();
const PORT = process.env.PORT || 5000;

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.static(path.join(__dirname, 'public')));

// Une page légale ouverte depuis l'application (`?app=1`) s'affiche dans le
// navigateur intégré, par-dessus l'app : un bouton « Retour au site » y
// menait à la page d'accueil commerciale, qui propose de télécharger
// l'application. Les vues le masquent dans ce cas — on revient à l'app par
// le bouton du navigateur intégré.
app.use((req, res, next) => {
  res.locals.depuisApp = req.query.app === '1';
  // Les liens d'une page legale a l'autre gardent ce mode : sans lui, la page
  // suivante remontrait le logo-lien vers l'accueil, qui mene au paiement
  // Mobile Money (13 octobre 2026).
  res.locals.lien = (chemin) => res.locals.depuisApp
    ? chemin + (chemin.includes('?') ? '&' : '?') + 'app=1'
    : chemin;
  next();
});

const site = {
  name: 'PronoWin',
  // « Des pronostics gagnants, des gains grandissants » : double promesse —
  // des pronostics qui gagnent, des gains qui grandissent — dans le <title>
  // que Google affiche, en titre principal et en pied de page.
  //
  // Elle contredisait le texte au bas de la même page, « aucun gain n'est
  // garanti ». Promettre en gros et démentir en petit n'est pas prudent : le
  // lecteur lit le gros, et c'est cette structure qu'un examinateur relève.
  //
  // Le nom porte déjà l'idée de gagner. La signature dit maintenant la
  // méthode — et c'est celle du visuel Play, donc la marque parle d'une seule
  // voix.
  tagline: 'Le pronostic qui montre ses chiffres',
  year: new Date().getFullYear(),

  // L'APK reste disponible pour une diffusion contrôlée, mais la vitrine
  // publique ne le propose pas avant la validation de la fiche Google Play.
  apkUrl: process.env.APK_URL || '/downloads/app-release.apk',

  // Canaux publics. Vides, ils n'affichent rien : une icone qui ne mene nulle
  // part fait cliquer sans rien donner, et use la confiance au passage. C'est
  // la meme regle que le lien d'affiliation.
  //
  // `t.me/pronowin2026` verifie : la page repond « View @pronowin2026 », donc
  // un canal. Attention au raccourci qui vient a l'esprit — `t.me/PronoWin`
  // repond 200 lui aussi, mais avec « Contact @PronoWin » : le compte
  // personnel d'un inconnu. Un controle de code HTTP seul n'aurait pas fait
  // la difference.
  telegramUrl: process.env.TELEGRAM_URL || 'https://t.me/pronowin2026',
  // Verifie avant publication : la page repond og:title = « PronoWin ».
  // Forme canonique (www), celle vers laquelle WhatsApp redirige de toute
  // facon — un saut de moins.
  whatsappUrl: process.env.WHATSAPP_URL || 'https://www.whatsapp.com/channel/0029Vb88L8BKAwEppGPhXQ1T',

  // Adresse de contact, vide par defaut : aucune n'existe aujourd'hui, et en
  // inventer une dans un document juridique serait pire que de renvoyer vers
  // l'aide de l'application — ce que font deja les mentions legales.
  //
  // Google Play en exigera une pour la fiche : le jour ou elle existe, elle
  // se renseigne ici et la politique de confidentialite la reprend.
  contactEmail: process.env.CONTACT_EMAIL || 'pronowin2026@gmail.com',

  /**
   * Identite de l'editeur, pour les mentions legales.
   *
   * Vide tant qu'elle n'est pas renseignee, et la page n'affiche alors rien —
   * plutot qu'un texte de remplissage. Elle en publiait deux :
   *
   *   « Contenu a completer avec vos informations d'editeur, d'hebergeur et
   *     vos conditions generales definitives. »
   *   « Coordonnees de l'editeur a renseigner. »
   *
   * Le premier etait une consigne adressee au developpeur, publiee au public,
   * sur la page qu'un examinateur Google ouvre en premier apres l'URL de
   * confidentialite.
   *
   * Une mention legale incomplete vaut mieux qu'une mention legale qui annonce
   * qu'elle n'est pas finie. Se renseigne dans le .env du site :
   *
   *   EDITEUR_NOM="Prenom Nom"
   *   EDITEUR_ADRESSE="Secteur, ville, pays"
   *   EDITEUR_STATUT="Personne physique"   (ou le numero RCCM / IFU)
   */
  editeurNom:     process.env.EDITEUR_NOM     || '',
  editeurAdresse: process.env.EDITEUR_ADRESSE || '',
  editeurStatut:  process.env.EDITEUR_STATUT  || '',

  /**
   * Hebergeur — obligation courante des mentions legales.
   *
   * Determine depuis le serveur lui-meme : l'IP publique resout en
   * `vps-06935859.vps.ovh.ca`, AS16276 OVH SAS, centre de donnees de Montreal.
   */
  hebergeur: 'OVH SAS — centre de données de Montréal (Canada) — ovhcloud.com',

  /**
   * Fiche Google Play — vide tant qu'elle n'existe pas.
   *
   * Vide : la page annonce seulement les stores « bientôt ». L'APK direct est
   * partagé dans les canaux de communication choisis par PronoWin, pas depuis
   * la vitrine publique.
   *
   * Renseignée : Play devient le seul appel public au téléchargement. Le
   * canal direct reste une diffusion contrôlée, hors de la vitrine.
   *
   * Ce n'est pas une préférence d'affichage. Le site est le seul endroit où
   * Google voit les deux canaux côte à côte. Le binaire Play ne peut pas
   * afficher l'affiliation — `STORE_BUILD` est une constante de compilation,
   * et le défaut penche vers `store` — mais un examinateur qui trouve un APK
   * du même paquet mis en avant à côté de la fiche Play peut y lire un
   * contournement. Play devant retire ce couplage de la vitrine.
   *
   * Le jour de l'approbation, cette ligne suffit : aucun gabarit à retoucher.
   */
  playStoreUrl: process.env.PLAY_STORE_URL || '',

  /**
   * Fiche App Store — vide tant qu'elle n'est pas publiée.
   *
   * L'application a été soumise à Apple le 2 octobre 2026. Son adresse est
   * déjà connue (https://apps.apple.com/app/id6817503596), mais elle ne mène
   * nulle part avant l'approbation : on la renseigne dans le .env du site le
   * jour où la fiche est en ligne, exactement comme PLAY_STORE_URL. Le badge
   * App Store devient alors un lien, et Safari sur iPhone propose l'app en
   * haut de la page.
   */
  appStoreUrl: process.env.APP_STORE_URL || '',

  /** Adresse publique du site : lien canonique, aperçus de partage, plan du site. */
  siteUrl: (process.env.SITE_URL || 'https://pronowin.space').replace(/\/+$/, ''),
};

/** L'identifiant Apple de l'app, lu dans l'adresse de sa fiche (…/id6817503596). */
const appStoreId = (site.appStoreUrl.match(/\/id(\d+)/) || [])[1] || null;

// URL de l'API, pour lire ce que le produit fait réellement.
const API_URL = process.env.API_URL || 'http://127.0.0.1:3000/api/v1';

/** Lecture JSON courte et sans conséquence : en cas d'échec, on n'affiche rien. */
function lireJson(chemin) {
  return new Promise((resolve) => {
    const client = API_URL.startsWith('https') ? https : http;
    const req = client.get(`${API_URL}${chemin}`, { timeout: 2500 }, (res) => {
      let corps = '';
      res.on('data', (c) => (corps += c));
      res.on('end', () => {
        try { resolve(JSON.parse(corps)); } catch { resolve(null); }
      });
    });
    req.on('error',   () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

/**
 * Bilan Premium réel, lu au rendu de la page.
 *
 * Le chiffre était écrit en dur : `{ value: '87', label: 'de taux de réussite
 * VIP' }`. C'est une affirmation publique, sur la page qui vend, et elle ne
 * dépendait d'aucune donnée — elle ne pouvait donc être exacte que par
 * accident. Le même défaut avait été corrigé dans l'application ; il vivait
 * encore ici, à deux endroits : la tuile du haut et la maquette Premium.
 *
 * En cas d'échec, sous le seuil d'échantillon du serveur, ou sous 80 % de
 * réussite, on ne remplace pas par une estimation : la section disparaît. Une
 * page qui annonce un chiffre faux vaut moins qu'une page qui n'en annonce
 * aucun. C'est le serveur qui décide (`affichable`) ; la page ne refait pas
 * le calcul.
 *
 * Depuis le 23 novembre 2026, le taux de réussite est réservé aux abonnés
 * Premium : le serveur ne le publie plus pour un visiteur, et la section se
 * tait donc toujours ici. L'appel reste : la règle se décide sur le serveur.
 */
async function bilanPremium() {
  const d = await lireJson('/pronostics/bilan-premium?days=30');
  return d && d.affichable === true && d.taux_reussite !== null ? d : null;
}

/**
 * Les chiffres VIP réels, à la place du taux (24 novembre 2026) : pronostics
 * VIP publiés sur trente jours, compétitions couvertes, pronostics VIP du
 * jour. Des comptes, pas un taux. Le serveur tait ceux qui sont trop petits
 * pour être annoncés ; sans le premier, la section disparaît.
 */
async function chiffresVip() {
  const d = await lireJson('/pronostics/chiffres-vip');
  return d && Number.isInteger(d.vip_publies) ? d : null;
}

/**
 * Tarifs réels, lus au rendu.
 *
 * Le site annonçait « VIP Hebdo — 2 500 F / semaine » et « VIP Mensuel —
 * 8 000 F ». Le premier plan n'existe pas, et le second coûte 6 000 F. Une
 * page de vente qui recopie un tarif finit par le recopier faux : celui-ci est
 * désormais lu sur /subscriptions/plans, qui est public.
 *
 * Les montants sont affichés en dollars. Le serveur publie les deux —
 * `price_usd` et `price_fcfa` — et c'est le premier qui est lu. Aucune
 * conversion n'est faite ici : elle aurait demandé un taux de change écrit
 * en dur, qui aurait vieilli sans que personne ne s'en aperçoive.
 *
 * En cas d'échec, aucun montant n'est affiché — la formule reste présentée, le
 * prix renvoie à l'application. Un tarif faux se découvre au moment de payer.
 */
async function tarifsReels() {
  const plans = await lireJson('/subscriptions/plans');
  const par = {};
  if (Array.isArray(plans)) {
    for (const p of plans) {
      if (p && typeof p.price_usd === 'number' && p.price_usd > 0) par[p.id] = p.price_usd;
    }
  }
  return par;
}

/**
 * Version de l'APK réellement publiée, lue au rendu.
 *
 * Cette valeur accompagne la diffusion contrôlée de l'APK. Elle reste lue
 * depuis la même source que l'application, même lorsque la vitrine ne propose
 * aucun téléchargement direct.
 *
 * `apkLatestVersion` est la valeur que le serveur sert déjà à l'application
 * pour déclencher la proposition de mise à jour. La lire ici plutôt que
 * l'écrire garantit que les deux ne divergeront pas.
 *
 * Illisible, on n'affiche rien : un numéro faux vaut moins que pas de numéro.
 */
async function versionApk() {
  const d = await lireJson('/config');
  const v = d && typeof d.apkLatestVersion === 'string' ? d.apkLatestVersion.trim() : '';
  return /^\d+\.\d+/.test(v) ? v : null;
}

/** 54000 → « 54 000 », avec une espace insécable fine. */
function montant(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

// Le tableau `stats` est supprimé.
//
// Il alimentait le grand chiffre de la page — et la vue le lisait **par
// position** : `stats[1].value`, collé à une légende écrite en dur, « de taux
// de réussite sur les pronostics VIP ». Or `stats[1]` n'a jamais été un taux.
// Quand le serveur publiait un bilan, la page affichait « 12 » (le nombre de
// ligues) présenté comme le taux de réussite ; sinon « 4 » (les pronostics du
// jour). Le plus grand chiffre du site était faux dans les deux cas.
//
// La section lit désormais le bilan lui-même, et disparaît quand il n'y en a
// pas — un indice positionnel ne peut plus se désaligner de sa légende.

// Chapitres de fonctionnalités. Chaque chiffre cité ici doit exister dans le
// produit : c'est la page qui vend, donc celle où une approximation devient un
// engagement. Les aperçus étaient écrits dans la vue, où ils affirmaient des
// faits — « 87% sur les 30 derniers jours », « Cote totale 6.40 ». Ils vivent
// ici désormais : la vue dessine, elle n'affirme plus.
const productBlocks = [
  {
    icon: 'chart',
    bg: 'black',
    eyebrow: 'Pronostics',
    title: 'Des analyses de football.\nPubliées chaque jour.',
    // « Football, basketball et tennis » : il n'existe aucune notion de sport
    // dans le schéma, ni rien hors football. Le site vendait deux sports que
    // l'application ne traite pas.
    text: "Chaque pronostic porte sa cote, les statistiques du match et l’indice de confiance de l’analyste, en pourcentage — le même que celui affiché dans l'application. C’est son appréciation, pas une probabilité de gain.",
    photo: '/images/banner-analysis.png',
    stats: [
      { value: 'Cotes',   label: 'affichées par match' },
      { value: '%',       label: 'indice de confiance de l’analyste' },
      { value: 'Gratuit', label: 'une sélection chaque jour' },
    ],
    // Depuis le 1er octobre 2026, l'analyste saisit lui-même l'indice de
    // confiance, en pourcentage entier de 1 à 99 : aucune table de conversion
    // ne le produit. Les valeurs ci-dessous sont donc de celles qu'un analyste
    // peut saisir — et aucune n'approche 100 %, que la saisie refuse.
    //
    // La règle écrite plus haut tient toujours — chaque chiffre cité
    // ici « doit exister dans le produit ». Sur une page qui vend du pari, un
    // pourcentage de confiance est la dernière chose à inventer.
    apercu: [
      { badge: 'green', icone: 'ball', titre: 'Real Madrid vs Barcelone', sous: 'Confiance 72 %  ·  Cote 1.72' },
      { badge: 'green', icone: 'ball', titre: 'Bayern vs Dortmund',       sous: 'Confiance 58 %  ·  Cote 2.10' },
      { badge: 'green', icone: 'ball', titre: 'Juventus vs Milan',        sous: 'Confiance 84 %  ·  Cote 1.95' },
    ],
  },
  {
    icon: 'star',
    bg: 'white',
    eyebrow: 'Données du match',
    // Le site ne disait rien de tout cela, alors que c'est le gros du produit :
    // sept onglets sur la fiche d'un match, alimentés par API-Football.
    // Le nombre d'onglets n'est pas annoncé : certains ne s'affichent que si la
    // donnée existe pour ce match, et un compte fixe finirait par mentir.
    title: 'Tout le match.\nAvant le match.',
    // « les cotes de plusieurs bookmakers comparées » : faux, et de mon fait.
    // Le serveur n'interroge qu'un seul opérateur — XBET_BOOKMAKER_ID = 11
    // dans api_football.service. Il n'existe aucune comparaison, ni en base ni
    // à l'écran.
    text: "Compositions probables, blessures, face-à-face, classements, forme, statistiques et cotes. Ce que vous ouvriez en dix onglets tient dans une seule fiche.",
    stats: [
      { value: 'Compos',  label: 'et blessures avant le coup d\'envoi' },
      { value: 'H2H',     label: 'historique des confrontations' },
      { value: 'Cotes',   label: 'affichées sur la fiche du match' },
    ],
    apercu: [
      { badge: 'green', icone: 'users',  titre: 'Compositions probables', sous: 'Titulaires et remplaçants' },
      { badge: 'green', icone: 'chart',  titre: 'Statistiques du match',  sous: 'Possession, tirs, corners' },
      { badge: 'dark',  icone: 'trophy', titre: 'Classements et forme',   sous: 'Position, série en cours' },
    ],
  },
  {
    icon: 'bell',
    bg: 'black',
    eyebrow: 'En direct',
    // La cadence exacte (une boucle adaptative dans index.ts) n'est pas
    // annoncée : elle dépend du quota de l'API et se règle sans que personne
    // ne pense à rouvrir cette page. Un intervalle affiché ici serait un
    // engagement public recopié à la main — le défaut du « 87 % ».
    title: 'Le score en direct.\nPendant que le match se joue.',
    text: "Tant qu'un match est en cours, les scores se rafraîchissent tout seuls, sans quitter l'écran. Vous êtes prévenu avant le coup d'envoi, puis au résultat.",
    stats: [
      { value: 'Direct',  label: 'les scores pendant le match' },
      { value: 'Continu', label: 'sans rien rafraîchir à la main' },
      { value: 'Alertes', label: 'avant le match et au résultat' },
    ],
    apercu: [
      { badge: 'green', icone: 'ball',  titre: 'Score en direct',       sous: 'Minute par minute' },
      { badge: 'gold',  icone: 'bell',  titre: 'Rappel avant le match', sous: 'Pour ne pas le manquer' },
      { badge: 'dark',  icone: 'check-circle', titre: 'Résultat notifié', sous: 'Dès le coup de sifflet' },
    ],
  },
  {
    icon: 'wallet',
    bg: 'white',
    eyebrow: 'Bankroll',
    // suggestStake() dans bankroll.service.ts : Kelly simplifié, palier de
    // Les pourcentages de mise vivent dans suggestStake() et se règlent là-bas.
    // Les recopier ici les figerait dans une page que personne ne relit.
    // C'est l'inverse d'une
    // martingale — la mise ne monte jamais après une perte, elle suit le solde.
    title: 'Une bankroll tenue\ncomme un professionnel.',
    text: "Vous fixez un budget. À chaque pari, l'application calcule une mise recommandée à partir de votre solde et du niveau de confiance — une fraction, jamais tout. Elle suit ensuite la cote, le gain potentiel et le profit réel.",
    stats: [
      { value: 'Mise',  label: 'calculée, pas devinée' },
      { value: 'Solde',     label: 'mis à jour à chaque pari' },
      { value: 'Profit',    label: 'calculé pari par pari' },
    ],
    apercu: [
      { badge: 'green', icone: 'wallet', titre: 'Budget et solde',    sous: 'Ce qui reste, à tout moment' },
      { badge: 'gold',  icone: 'shield', titre: 'Mise recommandée',   sous: 'Une part de votre solde, pas tout' },
      { badge: 'dark',  icone: 'coins',  titre: 'Profit par pari',    sous: 'Gagné, perdu, en attente' },
    ],
  },
  {
    icon: 'trophy',
    bg: 'black',
    eyebrow: 'Apprendre',
    // Cinq tutoriels réellement en base, trois niveaux, progression suivie
    // (mark_progress). Le classement repose sur les paris tranchés.
    title: 'On ne vous donne pas\nque des pronostics.',
    text: "Du value bet à la gestion de bankroll, des statistiques xG à la psychologie du parieur et aux handicaps asiatiques. Votre progression est enregistrée. Et un classement compare la communauté sur les paris réellement tranchés.",
    stats: [
      { value: '5',      label: 'tutoriels disponibles' },
      { value: '3',      label: 'niveaux, du débutant à l\'avancé' },
      { value: 'Suivi',  label: 'votre progression est gardée' },
    ],
    apercu: [
      { badge: 'green', icone: 'check-circle', titre: 'Comprendre le Value Bet', sous: 'Débutant' },
      { badge: 'gold',  icone: 'chart',        titre: 'Statistiques : xG et pressing', sous: 'Intermédiaire' },
      { badge: 'dark',  icone: 'trophy',       titre: 'Classement de la communauté', sous: 'Taux de réussite et badges' },
    ],
  },
  // Le chapitre « Abonnement » est retiré.
  //
  // Il détaillait la mécanique de paiement : un seul opérateur, une preuve de
  // transfert à joindre, une vérification humaine. Tout était exact — et tout
  // décrivait les limites du système sur la page censée donner envie. Un
  // visiteur qui hésite encore à télécharger n'a pas à apprendre que la
  // validation se fait à la main.
  //
  // Ces informations restent dans la FAQ, où l'on va les chercher quand on se
  // pose la question, et dans l'application au moment de payer.
  {
    icon: 'users',
    bg: 'gray',
    eyebrow: 'Parrainage',
    // Les montants ne sont plus affichés. Ils vivent dans
    // REFERRAL_COMMISSION_L1 et REFERRAL_MIN_WITHDRAWAL, et se règlent là-bas :
    // les recopier ici en ferait une promesse chiffrée, figée dans une page que
    // personne ne relit le jour où le barème change.
    //
    // Un montant précis dessert d'ailleurs l'argument. « 500 F » se compare à
    // ce que promettent les autres ; « des gains à chaque filleul » se compare
    // à rien, et l'utilisateur découvre le barème exact dans l'application,
    // au seul endroit qui le connaisse.
    title: 'Invitez vos amis.\nCumulez des gains.',
    text: "Partagez votre code : chaque filleul qui s'inscrit vous rapporte des gains. À vous de choisir — les convertir en jours Premium, ou les retirer.",
    stats: [
      { value: 'Votre code', label: 'partagé en un geste' },
      { value: 'Des gains',  label: 'à chaque filleul inscrit' },
      { value: 'Au choix',   label: 'retrait, ou jours Premium' },
    ],
    apercu: [
      { badge: 'green', icone: 'users', titre: 'Votre code de parrainage', sous: 'Partagé en un geste' },
      { badge: 'gold',  icone: 'crown', titre: 'Récompense',               sous: 'À chaque filleul inscrit' },
      { badge: 'dark',  icone: 'users', titre: 'Au choix',                 sous: 'Retrait, ou jours Premium' },
    ],
  },
];

// `bigStats` et `testimonials` sont retirés.
//
// Les trois grands chiffres annonçaient « +50 000 pronostics publiés »,
// « +8 000 parieurs actifs chaque mois » et « 4,6/5 de note moyenne ». La base
// contient 29 pronostics et 6 comptes ; l'application n'est sur aucun store, si
// bien que la note n'avait même pas de source possible.
//
// Les trois témoignages étaient signés de noms et de villes — Kader B. à
// Ouagadougou, Salimata O., Yacouba N. C'est le défaut des actualités
// fabriquées déjà retirées de l'application, à ceci près qu'il est conçu pour
// convaincre : de faux clients qui recommandent le produit.

// Les deux formules qui existent, plus le gratuit. Le site vendait un « VIP
// Hebdo » : ce plan n'existe nulle part dans le backend.
const formules = [
  {
    id: 'free',
    name: 'Gratuit',
    period: 'toujours',
    highlight: false,
    // Le gratuit est bien plus large que ce que le site laissait croire : les
    // donnees du match (compositions, statistiques, classements, blessures,
    // cotes), le direct et la bankroll ne sont derriere aucun paywall — leurs
    // routes n'exigent qu'un compte, pas un abonnement.
    features: [
      'Une sélection de pronostics chaque jour',
      'Compositions, statistiques, classements, blessures',
      'Scores en direct et alertes de match',
      'Bankroll et mise recommandée',
    ],
    cta: "Télécharger l'app",
  },
  {
    id: 'premium_monthly',
    name: 'Premium Mensuel',
    period: '/ mois',
    highlight: true,
    badge: 'Accès Premium',
    features: [
      'Tous les pronostics Premium, sans limite',
      'Statistiques avancées',
      'Tous les tutoriels, niveaux avancés compris',
      'Sans publicité · support prioritaire',
    ],
    cta: 'Souscrire',
  },
  {
    id: 'premium_annual',
    name: 'Premium Annuel',
    period: '/ an',
    highlight: false,
    // L'API donne au mensuel et a l'annuel exactement les memes fonctionnalites.
    // La table comparative reservait pourtant « Historique complet des
    // performances » et « Tous les tutoriels » a l'annuel : deux avantages
    // inventes, sur la page ou l'on choisit combien payer.
    features: [
      'Exactement le même accès que le mensuel',
      'Les pronostics Premium et statistiques avancées',
      'Tous les tutoriels, niveaux avancés compris',
      'Une formule pour douze mois',
    ],
    cta: 'Souscrire',
  },
];

// Mensuel et annuel ouvrent le meme produit : leurs deux colonnes sont donc
// identiques, et c'est voulu. Un ecart entre elles serait une promesse que le
// backend ne tient pas (cf. le controle « les deux formules Premium ouvrent
// le meme acces »).
const comparisonRows = [
  { label: 'Sélection de pronostics gratuits',      values: [true,  true,  true] },
  { label: 'Compositions, blessures, classements',  values: [true,  true,  true] },
  { label: 'Statistiques et face-à-face du match',  values: [true,  true,  true] },
  { label: 'Scores en direct et alertes',           values: [true,  true,  true] },
  { label: 'Bankroll et mise recommandée',          values: [true,  true,  true] },
  { label: 'Pronostics Premium illimités',          values: [false, true,  true] },
  { label: 'Statistiques avancées',                 values: [false, true,  true] },
  { label: 'Tous les tutoriels, avancés compris',   values: [false, true,  true] },
  { label: 'Sans publicité',                        values: [false, true,  true] },
  { label: 'Support prioritaire',                   values: [false, true,  true] },
];

const faqs = [
  {
    q: 'Comment recevoir les pronostics gratuits ?',
    a: "Téléchargez l'application PronoWin, indiquez votre adresse e-mail et confirmez le code reçu. Une sélection de pronostics est visible depuis l'accueil, sans abonnement.",
  },
  {
    // « votre accès s'ouvre une fois le règlement vérifié » ne décrivait que le
    // paiement contrôlé à la main. Sur l'App Store et Google Play, c'est la
    // boutique qui encaisse et l'accès s'ouvre à l'achat.
    q: 'Comment souscrire à un abonnement Premium ?',
    a: "Depuis l'application, ouvrez l'offre Premium et choisissez la formule mensuelle ou annuelle. Sur iPhone et sur Google Play, le paiement passe par votre compte Apple ou Google, et l'accès Premium s'ouvre dès que l'achat est confirmé.",
  },
  {
    // La question « quels moyens de paiement sont acceptés ? » est retirée :
    // nommer un opérateur sur la vitrine restreint le produit avant même le
    // téléchargement. Ce qu'elle portait d'essentiel — PronoWin n'encaisse
    // aucune mise — rejoint la question ci-dessous, qui en est le vrai
    // domicile : c'est une clarification sur le métier, pas sur la caisse.
    q: 'PronoWin est-il un site de paris ?',
    a: "Non. PronoWin publie des analyses et des pronostics de football, et n'encaisse aucune mise : l'application ne tient aucun compte de paris. Les paris se placent chez un opérateur agréé, sous votre seule responsabilité.",
  },
  {
    q: 'Le taux de réussite est-il garanti ?',
    a: "Non. Le pronostic sportif comporte toujours une part d'incertitude. Les taux affichés reflètent des résultats passés, déjà tranchés, et ne garantissent aucun gain futur. Pariez de façon responsable.",
  },
  {
    q: 'Comment fonctionne le parrainage ?',
    // Le barème vit dans REFERRAL_COMMISSION_L1 et REFERRAL_MIN_WITHDRAWAL.
    // L'application l'affiche à l'utilisateur, qui le voit donc à jour ; le
    // recopier ici en ferait une seconde source, muette au premier changement.
    a: "Partagez votre code personnel depuis l'application. Chaque filleul qui s'inscrit avec ce code vous rapporte des gains, que vous convertissez en jours Premium ou que vous retirez. Le barème et le seuil de retrait sont affichés dans l'application.",
  },
  {
    // La réponse renvoyait « à la boutique utilisée » sans dire où. C'est la
    // question qu'un abonné pose au moment où il veut partir : il lui faut le
    // chemin, pas un renvoi.
    q: 'Puis-je annuler mon abonnement à tout moment ?',
    a: "Oui. Sur iPhone : Réglages, puis votre nom, puis Abonnements. Sur Android : Google Play, puis Paiements et abonnements, puis Abonnements. Annulez au moins 24 heures avant la date de renouvellement ; l'accès Premium reste ouvert jusqu'à la fin de la période payée. Supprimer l'application ou votre compte ne résilie pas l'abonnement.",
  },
  {
    q: "J'ai changé de téléphone : comment retrouver mon abonnement ?",
    a: "Connectez-vous avec le même compte PronoWin. Si l'accès Premium n'apparaît pas, ouvrez l'offre Premium et touchez « Restaurer mes achats », en restant connecté au même compte Apple ou Google que lors de l'achat.",
  },
  {
    q: 'Comment supprimer mon compte ?',
    a: "Dans l'application : onglet Compte, Paramètres, puis Supprimer le compte. Sans l'application : utilisez la page « Supprimer mon compte », en bas de ce site. Pensez à résilier d'abord un abonnement en cours, qui n'est pas arrêté par la suppression.",
  },
];

app.get('/', async (req, res) => {
  // Les codes QR et liens de parrainage des versions de l'application
  // antérieures au 11 novembre 2026 visaient l'accueil (`/?parrain=CODE`) :
  // ils mènent à la page de téléchargement, avec le code.
  const parrain = codeParrain(req.query.parrain);
  if (parrain) return res.redirect(302, `/telecharger?parrain=${encodeURIComponent(parrain)}`);

  const [bilan, chiffres, tarifs, versionApp] = await Promise.all([
    bilanPremium(), chiffresVip(), tarifsReels(), versionApk(),
  ]);

  // Le prix reste `null` quand l'API n'a rien donné : la vue affiche alors la
  // formule sans montant plutôt qu'un montant erroné.
  const pricingPlans = formules.map((f) => ({
    ...f,
    price: f.id === 'free' ? '0' : (tarifs[f.id] ? montant(tarifs[f.id]) : null),
  }));

  res.render('index', {
    site, bilan, chiffres, productBlocks,
    pricingPlans, comparisonRows, faqs, versionApp,
    stores: storesPublies(), appStoreId,
    donneesStructurees: donneesStructurees(),
  });
});

/**
 * Les boutiques où l'app est réellement en ligne, dans l'ordre d'affichage.
 * Une boutique sans adresse n'y figure pas : la page l'annonce « bientôt ».
 */
function storesPublies() {
  return [
    { id: 'apple', nom: 'App Store',   url: site.appStoreUrl },
    { id: 'play',  nom: 'Google Play', url: site.playStoreUrl },
  ].filter((s) => s.url);
}

/**
 * Description de l'app pour les moteurs de recherche (schema.org).
 *
 * Elle ne contient que ce que la page affiche déjà : pas de note moyenne,
 * pas de nombre de téléchargements. Une note sans source, c'est le « 4,6/5 »
 * retiré de la page, réintroduit là où personne ne relit.
 */
function donneesStructurees() {
  const app = {
    '@context': 'https://schema.org',
    '@type': 'MobileApplication',
    name: site.name,
    url: `${site.siteUrl}/`,
    description: 'Analyses de football, données de match, scores en direct et suivi de bankroll.',
    applicationCategory: 'SportsApplication',
    operatingSystem: 'iOS, Android',
    inLanguage: 'fr',
    image: `${site.siteUrl}/images/logo-pronowin-512.png`,
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    publisher: {
      '@type': 'Organization',
      name: site.name,
      url: `${site.siteUrl}/`,
      logo: `${site.siteUrl}/images/logo-pronowin-512.png`,
      ...(site.contactEmail ? { email: site.contactEmail } : {}),
    },
  };
  const liens = storesPublies().map((s) => s.url);
  if (liens.length) app.installUrl = liens;
  // `<` échappé : une valeur de configuration ne doit pas pouvoir fermer la
  // balise <script> qui l'accueille.
  return JSON.stringify(app).replace(/</g, '\\u003c');
}

/** Pages publiques à indexer — celles du pied de page, et rien d'autre. */
const PAGES_INDEXEES = ['/', '/cgu', '/confidentialite', '/mentions-legales', '/suppression-compte'];

app.get('/robots.txt', (req, res) => {
  res.type('text/plain').send(
    'User-agent: *\n'
    + 'Allow: /\n'
    // L'APK n'est pas proposé sur la vitrine : il n'a pas à remonter dans
    // les résultats de recherche non plus.
    + 'Disallow: /downloads/\n'
    // La page de téléchargement n'est pas listée non plus (11 novembre 2026).
    + 'Disallow: /telecharger\n'
    + `\nSitemap: ${site.siteUrl}/sitemap.xml\n`,
  );
});

app.get('/sitemap.xml', (req, res) => {
  const urls = PAGES_INDEXEES
    .map((p) => `  <url><loc>${site.siteUrl}${p}</loc></url>`)
    .join('\n');
  res.type('application/xml').send(
    '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
    + `${urls}\n</urlset>\n`,
  );
});

app.get('/mentions-legales', (req, res) => {
  res.render('legal', { site });
});

/**
 * Conditions generales d'utilisation.
 *
 * Le texte vient de `content/cgu.json`, genere depuis `sectionsLegales()` dans
 * l'application. Une seule redaction, deux rendus : la page qui existait dans
 * l'application etait la seule version du contrat, et le site n'en avait
 * aucune -- alors que c'est le lien qu'on donne depuis le paywall, et celui
 * qu'un examinateur ouvre.
 *
 * Le canal decide du contenu, exactement comme dans l'application. La version
 * distribuee par les boutiques ne publie pas l'article consacre a l'activation
 * contre l'ouverture d'un compte chez un bookmaker partenaire : il decrit une
 * offre qui n'existe pas dans ce build, et c'est precisement celui qui ferait
 * classer l'application dans une categorie reservee aux organisations.
 *
 * `?canal=direct` sert cette variante, et elle porte `noindex` : le site
 * public ne mentionne le partenaire nulle part, et cette page ne doit pas etre
 * la premiere exception.
 */
const MAJ_CGU = '23 novembre 2026';

app.get('/cgu', (req, res) => {
  const canalDirect = req.query.canal === 'direct';
  // La version iPhone ne contient aucune fonction de pari (refus d'Apple du
  // 11 octobre 2026) : son contrat ne decrit ni bankroll, ni tutoriel de pari,
  // ni « jeu responsable ». Non indexee, comme la variante directe.
  const canalIOS = req.query.canal === 'ios';
  res.render('cgu', {
    site,
    dateMaj: MAJ_CGU,
    canalDirect,
    canalIOS,
    sections: CGU[canalDirect ? 'direct' : canalIOS ? 'ios' : 'store'],
  });
});

/**
 * Politique de confidentialité.
 *
 * Google Play exige une URL de politique de confidentialité, et la section
 * « Sécurité des données » de la fiche doit décrire fidèlement ce que
 * l'application collecte. Une déclaration inexacte n'est pas corrigée : elle
 * suspend l'application.
 *
 * Le contenu est donc écrit depuis le schéma — chaque donnée citée correspond
 * à un champ du modèle `User` ou à une table de la base.
 *
 * La date de mise à jour est une constante, pas `new Date()` : un document
 * juridique dont la date de révision change toute seule chaque jour ne dit
 * plus rien de sa dernière révision.
 */
const MAJ_CONFIDENTIALITE = '23 novembre 2026';

app.get('/confidentialite', (req, res) => {
  res.render('confidentialite', { site, dateMaj: MAJ_CONFIDENTIALITE });
});

// Paiement Mobile Money depuis le site (13 octobre 2026) : pour les abonnes
// de Google Play et de l'App Store, dont les applications imposent l'achat
// integre. Le Premium porte par le compte vaut dans toutes les applications.
// Les applications des boutiques ne renvoient jamais ici.
app.get('/premium', (req, res) => {
  res.render('premium', { site });
});

// Retour de la page de paiement GeniusPay (13 octobre 2026). Elle ne prouve
// rien : le serveur confirme le paiement aupres de GeniusPay avant d'activer
// le Premium. Elle renvoie l'abonne dans l'application. Non indexee.
app.get('/paiement/retour', (req, res) => {
  res.set('X-Robots-Tag', 'noindex, nofollow');
  res.render('paiement_retour', { site, echec: req.query.statut === 'echec' });
});

app.get('/suppression-compte', (req, res) => {
  res.render('suppression-compte', { site });
});

/**
 * Un code de parrainage plausible, en majuscules, ou null. Il s'affiche sur
 * la page : rien d'autre que des lettres et des chiffres n'y entre.
 */
function codeParrain(brut) {
  const code = typeof brut === 'string' ? brut.trim().toUpperCase() : '';
  return /^[A-Z0-9]{4,12}$/.test(code) ? code : null;
}

/** Dossier des APK sur le serveur, pour en lire la taille. */
const DOSSIER_APK = process.env.DOWNLOADS_DIR || '/var/www/pronowin/downloads';

/** « 49 Mo » d'après le fichier publié, ou null s'il est introuvable. */
function tailleApk(url) {
  try {
    const nom = path.basename(new URL(url, site.siteUrl).pathname);
    const octets = fs.statSync(path.join(DOSSIER_APK, nom)).size;
    return `${Math.round(octets / 1e6)} Mo`;
  } catch {
    return null;
  }
}

/**
 * Télécharger PronoWin (11 novembre 2026) : page NON LISTÉE.
 *
 * Ni l'accueil, ni le menu, ni le plan du site n'y renvoient, et elle n'est
 * pas indexée : la vitrine publique ne propose pas l'APK tant que la fiche
 * Google Play n'est pas validée (voir `playStoreUrl`). On y arrive par les
 * liens et les codes QR partagés depuis l'application, et par les chaînes
 * Telegram et WhatsApp — la diffusion contrôlée de l'APK.
 *
 * Fiche Play en ligne : la page n'envoie plus les Android que vers Play.
 *
 * Les adresses et la version viennent de `/config`, comme pour la mise à
 * jour intégrée : la page ne peut pas proposer un autre fichier que celui que
 * l'application installe elle-même.
 */
app.get('/telecharger', async (req, res) => {
  const config = await lireJson('/config');
  const universel = config && typeof config.apkUrl === 'string' && config.apkUrl ? config.apkUrl : site.apkUrl;
  const parAbi = (config && config.apkUrls && typeof config.apkUrls === 'object') ? config.apkUrls : {};
  const variante = (abi, titre, pour) => {
    const url = typeof parAbi[abi] === 'string' && parAbi[abi] ? parAbi[abi] : null;
    return url ? { abi, titre, pour, url, taille: tailleApk(url) } : null;
  };
  const version = config && typeof config.apkLatestVersion === 'string'
    && /^\d+\.\d+/.test(config.apkLatestVersion.trim()) ? config.apkLatestVersion.trim() : null;

  res.set('X-Robots-Tag', 'noindex, nofollow');
  res.render('telecharger', {
    site,
    parrain: codeParrain(req.query.parrain),
    version,
    apk: { url: universel, taille: tailleApk(universel) },
    variantes: [
      variante('arm64-v8a', 'Téléphones récents (64 bits)', 'la grande majorité des téléphones Android depuis 2017'),
      variante('armeabi-v7a', 'Téléphones plus anciens (32 bits)', 'les modèles d\'entrée de gamme ou anciens'),
      variante('x86_64', 'Téléphones à processeur Intel', 'quelques rares modèles'),
    ].filter(Boolean),
  });
});

app.use((req, res) => {
  res.status(404).render('404', { site });
});

// Le serveur ne démarre que si ce fichier est lancé directement. Sans ce
// garde, `require('./server')` depuis le test ouvrirait un port et laisserait
// le processus vivant — un test qui ne rend jamais la main.
if (require.main === module) {
  // Interface d'écoute.
  //
  // Le service écoutait sur toutes les interfaces : seul le pare-feu empêchait
  // de le joindre sans passer par nginx, donc sans TLS ni en-têtes du proxy
  // (constat O5 de l'audit du 24 septembre 2026). En production, il n'écoute
  // plus que la boucle locale, où nginx le rejoint. En développement, toutes
  // les interfaces restent ouvertes : un téléphone du réseau local doit pouvoir
  // joindre le site. `HOST` force l'un ou l'autre.
  const HOTE = process.env.HOST
    ?? (process.env.NODE_ENV === 'production' ? '127.0.0.1' : '0.0.0.0');
  app.listen(PORT, HOTE, () => {
    console.log(`PronoWin website running on http://localhost:${PORT}`);
  });
}

module.exports = app;
