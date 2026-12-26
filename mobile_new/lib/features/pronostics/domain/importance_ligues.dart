// ── Importance des championnats ─────────────────────────────────────────────
// Priorise les grandes compétitions dans l'affichage : sans ça, les sections
// sont triées par heure de coup d'envoi, et un petit tournoi régional (ex.
// U21, coupe amicale) peut se retrouver au-dessus de la Champions League ou
// de la Premier League simplement parce qu'il commence plus tôt.
const _topTierLeagues = {
  'uefa champions league',
  'premier league',
  'la liga',
  'serie a',
  'bundesliga',
  'ligue 1',
  'uefa europa league',
  'world cup',
  'coupe du monde',
};

const _secondTierLeagues = {
  'uefa europa conference league',
  'championship',
  'eredivisie',
  'primeira liga',
  'copa libertadores',
  'copa america',
  'euro championship',
  'major league soccer',
  'liga mx',
  'saudi pro league',
  'süper lig',
  'super lig',
  'scottish premiership',
  'brasileirão',
  'campeonato brasileiro',
};

/// 0 pour les plus grandes compétitions, puis 1, 2 et 3.
int importanceLigue(String league) {
  final l = league.toLowerCase();
  final isWomen = l.contains('women') || l.endsWith(' w');

  int tier = 2;
  if (_topTierLeagues.any((t) => l == t || l.startsWith('$t '))) {
    tier = 0;
  } else if (_secondTierLeagues.any((t) => l.contains(t))) {
    tier = 1;
  }
  if (isWomen && tier < 2) tier += 1;
  return tier;
}
