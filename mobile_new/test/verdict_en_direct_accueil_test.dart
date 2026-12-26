import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

/// Un pronostic gagné pendant le match se montre gagné (8 décembre 2026).
///
/// Le 2Up est réglé dès que l'équipe compte deux buts d'avance, avant la fin
/// du match. La fiche du match disait « Pronostic gagnant » ; la carte de
/// l'accueil, qui n'affichait un verdict qu'une fois le match terminé, gardait
/// le choix en attente jusqu'au coup de sifflet final.
void main() {
  const carte = 'lib/features/accueil/presentation/pages/accueil/carte_prono.dart';

  String code(String chemin) => File(chemin)
      .readAsLinesSync()
      .where((l) => !l.trimLeft().startsWith('//'))
      .join('\n');

  test('le verdict de la carte d\'accueil se montre aussi pendant le direct', () {
    final src = code(carte);
    expect(src, contains('final verdictConnu = result != null && (isFinished || isLive);'));
    expect(src, contains('if (verdictConnu)\n              Row(children: [_ResultBadge(result: result)])'),
        reason: 'le badge du résultat ne doit plus attendre la fin du match');
    expect(src, contains("verdictConnu && result == 'WIN'"),
        reason: 'la bordure verte d\'un pronostic gagné');
    expect(src, isNot(contains('isFinished && result')),
        reason: 'un verdict connu pendant le match resterait caché');
  });
}
