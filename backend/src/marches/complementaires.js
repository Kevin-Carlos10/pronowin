// Marchés 1xBet hors de l'API de cotes.
//
// L'API ne renvoie qu'une trentaine des marchés que 1xBet affiche pour un
// match. Les autres se saisissaient en texte libre : libellés bancals
// (« Équipes un gagne Au moins une mi-temps »), jamais traduits, et un
// résultat à forcer à la main. Ici, chaque marché a un nom stable (stocké en
// `market_name`, traduit par le catalogue partagé), une valeur construite
// toujours de la même façon (`market_value`, des éléments séparés par « / »
// que le moteur de libellés sait lire), et une règle de règlement.
//
//   - phase 1 : réglés avec le seul score (mi-temps et final) ;
//   - phase 2 : réglés avec les événements du match (buts et leur minute,
//     cartons, penalties) ou ses statistiques (corners, cartons jaunes),
//     lus auprès du fournisseur une fois le match terminé
//     (services/donnees_reglement.ts) ; ceux marqués `anticipe` se règlent
//     dès que leur gain est acquis, pendant le match (reglerEnDirect,
//     services/reglement_direct.ts) ;
//   - phase 3 : réglés avec les statistiques d'un joueur (buts, passes
//     décisives, tirs, fautes, cartons), de la même lecture. Un joueur qui
//     n'a pas joué : pari remboursé, comme chez 1xBet.
//
// Convention 1xBet reprise telle quelle : dans un combiné, « Oui / Non » porte
// sur la combinaison entière. « V1 et les deux équipes marquent – Non » se
// gagne dès que l'un des deux manque (cote 1,146 face à 4,45 pour « Oui »).
//
// Ce fichier est la source ; le panneau en reçoit une copie générée
// (admin-web/public/marches-complementaires.js, voir
// backend/scripts/generate-football-translations.cjs).
'use strict';

const LIGNES = [0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5];

// Les lignes proposées par sorte de total (toujours en x,5 : pas de nul
// possible sur la ligne, donc jamais de remboursement à deviner).
const LIGNES_PAR_OPTION = {
  total:         LIGNES,
  auMoins:       LIGNES,
  corners:       [5.5, 6.5, 7.5, 8.5, 9.5, 10.5, 11.5, 12.5, 13.5, 14.5],
  cornersEquipe: [1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5, 8.5, 9.5],
  cartons:       [0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5, 8.5],
  tirs:          [0.5, 1.5, 2.5, 3.5, 4.5, 5.5],
  tirsCadres:    [0.5, 1.5, 2.5, 3.5],
  fautes:        [0.5, 1.5, 2.5, 3.5],
};

// Les éléments qu'un marché demande, dans l'ordre de sa valeur.
//   equipe  : Home | Away            issue / issueMt : Home | Draw | Away
//   double  : 1X | 12 | X2           ouiNon : Yes | No
//   minute  : 10 … 80 (incluse)      nButs : 1 | 2 | 3
//   premier : Home | Neither | Away
//   total, corners, cornersEquipe, cartons : Over n | Under n
//   auMoins : Over n                 handicap : entier non nul
//   joueur  : « Nom #identifiant » du fournisseur (« John McGinn #19221 ») ;
//             le nom garde la valeur lisible, l'identifiant la rend sûre
//   tirs, tirsCadres, fautes : Over n | Under n
//
// `donnees` : ce qu'il faut en plus du score — 'evenements', 'statistiques'
// ou 'joueurs'. `anticipe` : gagné pendant le match, dès que c'est acquis.
const MARCHES = [
  // ── Phase 1 : le score suffit ──
  { nom: 'To Win Either Half',           options: ['equipe', 'ouiNon'],                    miTemps: true },
  { nom: 'Draw In Either Half',          options: ['ouiNon'],                              miTemps: true },
  { nom: 'Goal In Both Halves',          options: ['ouiNon'],                              miTemps: true },
  { nom: 'To Score In Both Halves',      options: ['equipe', 'ouiNon'],                    miTemps: true },
  { nom: 'Result/Both Teams Score',      options: ['issue', 'ouiNon'] },
  { nom: 'Double Chance/Both Teams Score', options: ['double', 'ouiNon'] },
  { nom: 'Both Teams Score/Total',       options: ['total', 'ouiNon'] },
  { nom: 'European Handicap',            options: ['issue', 'handicap'] },
  { nom: 'HT/FT/Total',                  options: ['issueMt', 'issue', 'total', 'ouiNon'], miTemps: true },
  { nom: 'To Win To Nil',                options: ['equipe', 'ouiNon'] },
  { nom: 'Either Team To Win To Nil',    options: ['ouiNon'] },
  { nom: 'Double Chance/Team Total',     options: ['double', 'equipe', 'total', 'ouiNon'] },
  { nom: 'At Least One Team To Score',   options: ['auMoins', 'ouiNon'] },
  { nom: 'At Least One Team Not To Score/Total', options: ['total', 'ouiNon'] },

  // ── Phase 2 : les buts et leur minute ──
  { nom: 'Result At Minute',             options: ['minute', 'issue'],     donnees: 'evenements' },
  { nom: 'Double Chance At Minute',      options: ['minute', 'double'],    donnees: 'evenements' },
  { nom: 'Total At Minute',              options: ['minute', 'total'],     donnees: 'evenements' },
  { nom: 'Both Teams To Score By Minute', options: ['minute', 'ouiNon'],   donnees: 'evenements' },
  { nom: 'Goal In Added Time',           options: ['ouiNon'],              donnees: 'evenements' },
  { nom: 'First To Score Goals',         options: ['nButs', 'premier'],    donnees: 'evenements' },
  { nom: 'Score First And Lose',         options: ['equipe', 'ouiNon'],    donnees: 'evenements' },
  { nom: '2Up',                          options: ['equipe'],              donnees: 'evenements', anticipe: true },
  { nom: 'Own Goal',                     options: ['ouiNon'],              donnees: 'evenements' },
  // ── Phase 2 : penalties et expulsions ──
  { nom: 'Penalty Awarded',              options: ['ouiNon'],              donnees: 'evenements' },
  { nom: 'Red Card',                     options: ['ouiNon'],              donnees: 'evenements' },
  { nom: 'Penalty Awarded Or Red Card',  options: ['ouiNon'],              donnees: 'evenements' },
  // ── Phase 2 : statistiques ──
  { nom: 'Total Corners',                options: ['corners'],             donnees: 'statistiques' },
  { nom: 'Team Total Corners',           options: ['equipe', 'cornersEquipe'], donnees: 'statistiques' },
  { nom: 'Corners 1X2',                  options: ['issue'],               donnees: 'statistiques' },
  { nom: 'Result/Total Corners',         options: ['issue', 'corners', 'ouiNon'], donnees: 'statistiques' },
  { nom: 'Total Yellow Cards',           options: ['cartons'],             donnees: 'statistiques' },

  // ── Phase 3 : un joueur ──
  { nom: 'Player To Score',              options: ['joueur', 'ouiNon'],    donnees: 'joueurs' },
  { nom: 'Player To Assist',             options: ['joueur', 'ouiNon'],    donnees: 'joueurs' },
  { nom: 'Player To Score Or Assist',    options: ['joueur', 'ouiNon'],    donnees: 'joueurs' },
  { nom: 'Player To Be Booked',          options: ['joueur', 'ouiNon'],    donnees: 'joueurs' },
  { nom: 'Player Total Shots',           options: ['joueur', 'tirs'],      donnees: 'joueurs' },
  { nom: 'Player Total Shots On Target', options: ['joueur', 'tirsCadres'], donnees: 'joueurs' },
  { nom: 'Player Fouls Drawn',           options: ['joueur', 'fautes'],    donnees: 'joueurs' },
  { nom: 'Player Fouls Committed',       options: ['joueur', 'fautes'],    donnees: 'joueurs' },
];

const MINUTES = [10, 15, 20, 30, 45, 60, 75, 80];

const JETONS = {
  equipe:  ['Home', 'Away'],
  issue:   ['Home', 'Draw', 'Away'],
  issueMt: ['Home', 'Draw', 'Away'],
  double:  ['1X', '12', 'X2'],
  ouiNon:  ['Yes', 'No'],
  minute:  MINUTES.map(String),
  nButs:   ['1', '2', '3'],
  premier: ['Home', 'Neither', 'Away'],
};

function marche(nom) { return MARCHES.find(x => x.nom === nom) ?? null; }

/** Le marché a-t-il besoin des événements ou des statistiques du match ? */
function besoinDeDonnees(nom) { return marche(nom)?.donnees ?? null; }

// ── Construire la valeur ────────────────────────────────────────────────────

function signe(n) { return (n > 0 ? '+' : '') + n; }

/**
 * La valeur stockée pour un choix du panneau, ou `null` s'il est incomplet.
 * `choix` porte une entrée par option : { equipe: 'Home', ouiNon: 'Yes',
 * total: 'Over 2.5', handicap: -1, … }.
 *
 * Handicap européen : le handicap est celui de l'équipe choisie (« Home / -1 »,
 * « Away / +1 ») ; pour le nul, celui de l'équipe à domicile (« Draw / -1 »),
 * comme l'écrit 1xBet (« X (-1) »). Écrit « équipe / handicap » plutôt que
 * « équipe handicap » : le moteur de libellés sait alors traduire
 * « Nul / -1 » dans les deux langues.
 */
function encoder(nom, choix) {
  const m = marche(nom);
  if (!m || !choix) return null;
  if (nom === 'European Handicap') {
    const h = Number(choix.handicap);
    if (!JETONS.issue.includes(choix.issue) || !Number.isInteger(h) || h === 0) return null;
    return choix.issue + ' / ' + signe(h);
  }
  const jetons = [];
  for (const o of m.options) {
    const v = choix[o];
    if (o === 'joueur') {
      const j = jetonJoueur(v);
      if (!j) return null;
      jetons.push(j);
      continue;
    }
    if (JETONS[o] ? !JETONS[o].includes(String(v)) : !lireLigne(v, o)) return null;
    jetons.push(String(v));
  }
  return jetons.join(' / ');
}

/** { id: 19221, nom: 'John McGinn' } → « John McGinn #19221 » (sans « / » ni « # » dans le nom). */
function jetonJoueur(j) {
  const id = Number(j?.id);
  const nom = String(j?.nom ?? '').replace(/[/#]/g, ' ').replace(/\s+/g, ' ').trim();
  return Number.isInteger(id) && id > 0 && nom ? nom + ' #' + id : null;
}

function lireJoueur(jeton) {
  const m = /^(.+?)\s*#(\d+)$/.exec(String(jeton ?? '').trim());
  return m ? { nom: m[1], id: Number(m[2]) } : null;
}

// ── Lire la valeur ──────────────────────────────────────────────────────────

/** « Over 2.5 » → { plus: true, ligne: 2.5 }, pour une ligne proposée par cette sorte de total. */
function lireLigne(jeton, sorte) {
  const m = /^(Over|Under) (\d+(?:\.5))$/.exec(String(jeton ?? '').trim());
  if (!m || (sorte === 'auMoins' && m[1] !== 'Over')) return null;
  const ligne = Number(m[2]);
  return (LIGNES_PAR_OPTION[sorte] ?? []).includes(ligne) ? { plus: m[1] === 'Over', ligne } : null;
}

function lire(m, valeur) {
  const jetons = String(valeur ?? '').split('/').map(s => s.trim());
  if (jetons.length !== m.options.length) return null;
  const t = {};
  for (let i = 0; i < jetons.length; i++) {
    const o = m.options[i];
    if (o === 'joueur') {
      const j = lireJoueur(jetons[i]);
      if (!j) return null;
      t.joueur = j;
    } else if (JETONS[o]) {
      if (!JETONS[o].includes(jetons[i])) return null;
      t[o] = ['minute', 'nButs'].includes(o) ? Number(jetons[i]) : jetons[i];
    } else {
      const l = lireLigne(jetons[i], o);
      if (!l) return null;
      t[o] = l;
    }
  }
  return t;
}

function lireHandicap(valeur) {
  const m = /^(Home|Draw|Away)\s*\/\s*([+-]\d+)$/.exec(String(valeur ?? '').trim());
  if (!m || Number(m[2]) === 0) return null;
  // Pour le nul, le handicap est celui de l'équipe à domicile.
  return { issue: m[1], equipe: m[1] === 'Draw' ? 'Home' : m[1], h: Number(m[2]) };
}

// ── Les données du match ────────────────────────────────────────────────────

function autre(equipe) { return equipe === 'Home' ? 'Away' : 'Home'; }

/**
 * Les buts du temps réglementaire, dans l'ordre, chacun attribué à l'équipe
 * qui en profite — ou `null` si les événements ne retombent pas exactement
 * sur le score de la mi-temps et sur le score final.
 *
 * C'est le garde-fou de ces marchés : un but absent du flux, un but annulé
 * resté dans la liste, ou un match allé en prolongation (dont le score final
 * compte les buts de la prolongation) laissent le pronostic à régler à la
 * main, au lieu d'un verdict faux.
 *
 * Pour un but contre son camp, le fournisseur ne dit pas toujours de la même
 * façon quelle équipe il nomme : les deux lectures sont essayées, et seule
 * celle qui retombe sur le score est retenue.
 */
function chronologie(donnees, ft, fh) {
  if (!donnees || donnees.prolongation || !Array.isArray(donnees.evenements)) return null;
  // Aucun événement du tout — pas un remplacement, pas un carton : le flux
  // n'est pas arrivé. Un 0-0 « sans rien » ne se distinguerait pas d'une
  // panne, et dirait « pas de penalty, pas d'expulsion » sans le savoir.
  if (donnees.evenements.length === 0) return null;
  for (const liste of lecturesDesButs(donnees.evenements)) {
    const fin = compter(liste, () => true);
    const pause = compter(liste, b => b.minute <= 45);
    if (fin.home === ft.home && fin.away === ft.away
        && (!fh || (pause.home === fh.home && pause.away === fh.away))) {
      return liste;
    }
  }
  return null;
}

/**
 * Les buts du temps réglementaire dans l'ordre, sous les deux lectures d'un
 * but contre son camp (l'équipe nommée par le fournisseur en profite, ou
 * c'est l'autre).
 */
function lecturesDesButs(evenements) {
  const buts = evenements.filter(e => e.type === 'Goal' && e.detail !== 'Missed Penalty' && e.minute <= 90);
  return ['adverse', 'meme'].map(lecture => buts
    .map(e => ({
      minute: e.minute, extra: e.extra ?? 0,
      equipe: e.detail === 'Own Goal' && lecture === 'adverse' ? autre(e.equipe) : e.equipe,
    }))
    .sort((a, b) => a.minute - b.minute || a.extra - b.extra));
}

function compter(liste, filtre) {
  const s = { home: 0, away: 0 };
  for (const b of liste.filter(filtre)) s[b.equipe === 'Home' ? 'home' : 'away']++;
  return s;
}

/** Le score à la minute n incluse (« 45 » compte le temps additionnel de la 1re mi-temps). */
function scoreA(liste, n) {
  const s = { home: 0, away: 0 };
  for (const b of liste) if (b.minute <= n) s[b.equipe === 'Home' ? 'home' : 'away']++;
  return s;
}

function evenementsReglementaires(donnees) {
  return (donnees?.evenements ?? []).filter(e => e.minute <= 90);
}
const PENALTY = e => e.type === 'Goal' && (e.detail === 'Penalty' || e.detail === 'Missed Penalty');
const ROUGE = e => e.type === 'Card' && /red card|second yellow/i.test(e.detail ?? '');

/** Une statistique des deux équipes, ou `null` si le fournisseur n'en a pas. */
function statistique(donnees, cle) {
  const s = donnees?.stats;
  if (!s || donnees.prolongation || !s.Home || !s.Away) return null;
  // Le fournisseur écrit `null` pour zéro ; une équipe sans statistiques du
  // tout, elle, n'a pas été relevée.
  return { home: s.Home[cle] ?? 0, away: s.Away[cle] ?? 0 };
}

// ── Régler ──────────────────────────────────────────────────────────────────

function gagnant(s) { return s.home > s.away ? 'Home' : s.home < s.away ? 'Away' : 'Draw'; }
function buts(s, equipe) { return equipe === 'Home' ? s.home : s.away; }
function encaisses(s, equipe) { return equipe === 'Home' ? s.away : s.home; }
function total(s) { return s.home + s.away; }
function lesDeux(s) { return s.home > 0 && s.away > 0; }
function respecte(l, n) { return l.plus ? n > l.ligne : n < l.ligne; }
function dansDouble(d, issue) {
  return { '1X': ['Home', 'Draw'], '12': ['Home', 'Away'], 'X2': ['Draw', 'Away'] }[d].includes(issue);
}

// Le verdict de chaque marché, à partir de ce qui s'est passé. Pour un marché
// à « Oui / Non », la fonction dit si l'évènement décrit a eu lieu (« Oui » le
// parie, « Non » parie le contraire) ; pour les autres, si la sélection gagne.
// `null` : les données ne permettent pas de trancher.
const VERDICTS = {
  // Phase 1
  'To Win Either Half':      (t, c) => gagnant(c.fh) === t.equipe || gagnant(c.sh) === t.equipe,
  'Draw In Either Half':     (t, c) => gagnant(c.fh) === 'Draw' || gagnant(c.sh) === 'Draw',
  'Goal In Both Halves':     (t, c) => total(c.fh) > 0 && total(c.sh) > 0,
  'To Score In Both Halves': (t, c) => buts(c.fh, t.equipe) > 0 && buts(c.sh, t.equipe) > 0,
  'Result/Both Teams Score': (t, c) => gagnant(c.ft) === t.issue && lesDeux(c.ft),
  'Double Chance/Both Teams Score': (t, c) => dansDouble(t.double, gagnant(c.ft)) && lesDeux(c.ft),
  'Both Teams Score/Total':  (t, c) => lesDeux(c.ft) && respecte(t.total, total(c.ft)),
  'HT/FT/Total':             (t, c) => gagnant(c.fh) === t.issueMt && gagnant(c.ft) === t.issue && respecte(t.total, total(c.ft)),
  'To Win To Nil':           (t, c) => gagnant(c.ft) === t.equipe && encaisses(c.ft, t.equipe) === 0,
  'Either Team To Win To Nil': (t, c) => gagnant(c.ft) !== 'Draw' && Math.min(c.ft.home, c.ft.away) === 0,
  'Double Chance/Team Total': (t, c) => dansDouble(t.double, gagnant(c.ft)) && respecte(t.total, buts(c.ft, t.equipe)),
  'At Least One Team To Score': (t, c) => Math.max(c.ft.home, c.ft.away) > t.auMoins.ligne,
  'At Least One Team Not To Score/Total': (t, c) => !lesDeux(c.ft) && respecte(t.total, total(c.ft)),

  // Phase 2 — les buts et leur minute
  'Result At Minute':        (t, c) => c.buts && gagnant(scoreA(c.buts, t.minute)) === t.issue,
  'Double Chance At Minute': (t, c) => c.buts && dansDouble(t.double, gagnant(scoreA(c.buts, t.minute))),
  'Total At Minute':         (t, c) => c.buts && respecte(t.total, total(scoreA(c.buts, t.minute))),
  'Both Teams To Score By Minute': (t, c) => c.buts && lesDeux(scoreA(c.buts, t.minute)),
  'Goal In Added Time':      (t, c) => c.buts && c.buts.some(b => b.extra > 0 && (b.minute === 45 || b.minute === 90)),
  'First To Score Goals':    (t, c) => {
    if (!c.buts) return null;
    const s = { Home: 0, Away: 0 };
    for (const b of c.buts) if (++s[b.equipe] === t.nButs) return b.equipe === t.premier;
    return t.premier === 'Neither';
  },
  'Score First And Lose':    (t, c) => c.buts && c.buts.length > 0
    && c.buts[0].equipe === t.equipe && gagnant(c.ft) === autre(t.equipe),
  // 2Up (7 décembre 2026) : gagné dès que l'équipe compte deux buts d'avance,
  // même si elle se fait rejoindre ou battre ensuite ; sinon, réglé sur le
  // résultat final. Les buts du temps réglementaire seulement, comme le score
  // qui règle les autres marchés.
  '2Up': (t, c) => c.buts && (deuxButsDAvance(c.buts, t.equipe) || gagnant(c.ft) === t.equipe),
  'Own Goal':                (t, c) => c.buts && evenementsReglementaires(c.donnees)
    .some(e => e.type === 'Goal' && e.detail === 'Own Goal'),
  'Penalty Awarded':         (t, c) => c.buts && evenementsReglementaires(c.donnees).some(PENALTY),
  'Red Card':                (t, c) => c.buts && aEuRouge(c.donnees),
  'Penalty Awarded Or Red Card': (t, c) => c.buts
    && (evenementsReglementaires(c.donnees).some(PENALTY) || aEuRouge(c.donnees)),

  // Phase 2 — statistiques
  'Total Corners':           (t, c) => { const s = statistique(c.donnees, 'corners'); return s && respecte(t.corners, total(s)); },
  'Team Total Corners':      (t, c) => { const s = statistique(c.donnees, 'corners'); return s && respecte(t.cornersEquipe, buts(s, t.equipe)); },
  'Corners 1X2':             (t, c) => { const s = statistique(c.donnees, 'corners'); return s && gagnant(s) === t.issue; },
  'Result/Total Corners':    (t, c) => { const s = statistique(c.donnees, 'corners'); return s && gagnant(c.ft) === t.issue && respecte(t.corners, total(s)); },
  'Total Yellow Cards':      (t, c) => { const s = statistique(c.donnees, 'jaunes'); return s && respecte(t.cartons, total(s)); },

  // Phase 3 — un joueur (`c.joueur` : ses statistiques, il a joué)
  'Player To Score':              (t, c) => c.joueur.buts > 0,
  'Player To Assist':             (t, c) => c.joueur.passes > 0,
  'Player To Score Or Assist':    (t, c) => c.joueur.buts > 0 || c.joueur.passes > 0,
  'Player To Be Booked':          (t, c) => c.joueur.cartons > 0,
  'Player Total Shots':           (t, c) => respecte(t.tirs, c.joueur.tirs),
  'Player Total Shots On Target': (t, c) => respecte(t.tirsCadres, c.joueur.tirsCadres),
  'Player Fouls Drawn':           (t, c) => respecte(t.fautes, c.joueur.fautesSubies),
  'Player Fouls Committed':       (t, c) => respecte(t.fautes, c.joueur.fautesCommises),
};

/** L'équipe a-t-elle compté, à un moment, deux buts d'avance ? */
function deuxButsDAvance(liste, equipe) {
  const s = { home: 0, away: 0 };
  for (const b of liste) {
    s[b.equipe === 'Home' ? 'home' : 'away']++;
    if (buts(s, equipe) - encaisses(s, equipe) >= 2) return true;
  }
  return false;
}

// Un carton rouge du temps réglementaire (deuxième jaune compris) — ou relevé
// par les statistiques, quand le flux d'événements l'aurait manqué.
function aEuRouge(donnees) {
  if (evenementsReglementaires(donnees).some(ROUGE)) return true;
  const s = statistique(donnees, 'rouges');
  return !!s && total(s) > 0;
}

/**
 * WIN / LOSS d'un pronostic sur l'un de ces marchés, ou `null` : marché qui
 * n'est pas d'ici, valeur illisible, mi-temps inconnue alors qu'il en a
 * besoin, ou données du match absentes ou incohérentes — le pronostic reste
 * alors à régler à la main, plutôt que d'être réglé sur une supposition.
 *
 * `donnees` (phases 2 et 3) : { prolongation, evenements: [{ minute, extra,
 * equipe: 'Home'|'Away', type, detail }], stats: { Home: { corners, jaunes,
 * rouges }, Away: {…} } | null, joueurs: { disponibles, liste: { [id]:
 * { minutes, buts, passes, tirs, tirsCadres, fautesSubies, fautesCommises,
 * cartons } } } } — voir services/donnees_reglement.ts.
 *
 * PUSH (remboursé) : marché d'un joueur qui n'a pas joué.
 */
function regler(nom, valeur, ft, fh, donnees) {
  const m = marche(nom);
  if (!m || !ft) return null;
  if (m.miTemps && !fh) return null;
  if (m.donnees && !donnees) return null;
  const sh = fh ? { home: ft.home - fh.home, away: ft.away - fh.away } : null;

  if (nom === 'European Handicap') {
    const h = lireHandicap(valeur);
    if (!h) return null;
    const corrige = h.equipe === 'Home'
      ? { home: ft.home + h.h, away: ft.away }
      : { home: ft.home, away: ft.away + h.h };
    return gagnant(corrige) === h.issue ? 'WIN' : 'LOSS';
  }

  const t = lire(m, valeur);
  if (!t) return null;
  const c = { ft, fh, sh, donnees, buts: m.donnees === 'evenements' ? chronologie(donnees, ft, fh) : null };
  if (m.donnees === 'joueurs') {
    // Les statistiques des joueurs comptent la prolongation : comme pour les
    // corners, on ne règle que le temps réglementaire. Sans feuille de
    // statistiques des deux équipes, rien n'est décidé.
    const j = donnees.joueurs;
    if (donnees.prolongation || !j || !j.disponibles) return null;
    const stats = j.liste?.[t.joueur.id];
    // Absent de la feuille, ou resté sur le banc : pari remboursé.
    if (!stats || !(stats.minutes > 0)) return 'PUSH';
    c.joueur = stats;
  }
  const verdict = VERDICTS[nom](t, c);
  if (verdict === null || verdict === undefined) return null;
  if (m.options.includes('ouiNon')) return verdict === (t.ouiNon === 'Yes') ? 'WIN' : 'LOSS';
  return verdict ? 'WIN' : 'LOSS';
}

// ── Régler pendant le match ─────────────────────────────────────────────────

// Ce qui est acquis avant la fin du match, pour les marchés `anticipe`.
const ACQUIS_EN_DIRECT = {
  '2Up': (t, liste) => deuxButsDAvance(liste, t.equipe),
};

// Les phases du temps réglementaire. La prolongation (ET, BT, P), un match
// interrompu (INT) ou suspendu ne règlent rien : la fin du match s'en charge.
const PHASES_REGLEMENTAIRES = ['1H', 'HT', '2H'];

/**
 * 'WIN' si le pronostic est déjà gagné pendant le match, sinon `null` : on
 * attend la suite, puis la fin du match (regler).
 *
 * `direct` : { statut: '1H' | 'HT' | '2H' | …, score: { home, away },
 * evenements: [{ minute, extra, equipe: 'Home'|'Away', type, detail }] }.
 *
 * Même garde-fou que chronologie() : les buts du flux doivent retomber
 * exactement sur le score affiché. Un but tout juste marqué et pas encore
 * dans le flux, ou retiré par la VAR mais resté dans la liste, laissent le
 * pronostic en attente. Si les deux lectures d'un but contre son camp
 * retombent sur le score, il faut qu'elles disent toutes deux « gagné ».
 */
function reglerEnDirect(nom, valeur, direct) {
  const m = marche(nom);
  if (!m || !m.anticipe || !ACQUIS_EN_DIRECT[nom] || !direct) return null;
  if (!PHASES_REGLEMENTAIRES.includes(direct.statut) || !direct.score || !Array.isArray(direct.evenements)) return null;
  const t = lire(m, valeur);
  if (!t) return null;
  const { home, away } = direct.score;
  if (!Number.isInteger(home) || !Number.isInteger(away)) return null;
  const coherentes = lecturesDesButs(direct.evenements).filter(liste => {
    const s = compter(liste, () => true);
    return s.home === home && s.away === away;
  });
  if (coherentes.length === 0) return null;
  return coherentes.every(liste => ACQUIS_EN_DIRECT[nom](t, liste)) ? 'WIN' : null;
}

/** Les noms des marchés réglés pendant le match. */
function marchesAnticipes() { return MARCHES.filter(m => m.anticipe).map(m => m.nom); }

module.exports = { MARCHES, JETONS, LIGNES, LIGNES_PAR_OPTION, MINUTES, encoder, regler, besoinDeDonnees, lireJoueur,
  reglerEnDirect, marchesAnticipes };
