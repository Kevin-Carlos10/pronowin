import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:pronowin/features/pronostics/data/models/match_model.dart';
import 'package:pronowin/features/pronostics/presentation/widgets/minute_direct.dart';

import 'aides/banc_ecran.dart';

/// La mi-temps sur les cartes (28 novembre 2026).
///
/// Vidéo du 28 novembre : pendant la mi-temps d'Al-Hazem – Al-Nassr, la fiche
/// disait « MI-TEMPS », Sofascore « HT », mais la carte de l'accueil, la liste
/// et les matchs suivis affichaient « 45' » — le serveur ne gardait que la
/// minute. Il garde désormais la phase, et les cartes la lisent.
void main() {
  setUpAll(preparerBanc);

  Future<String> libelle(WidgetTester t, int? minute, String? phase) async {
    late String texte;
    await t.pumpWidget(MaterialApp(home: Builder(builder: (context) {
      texte = libelleMinuteDirect(context, minute, phase: phase);
      return const SizedBox();
    })));
    return texte;
  }

  testWidgets('les pauses ne sont pas des minutes', (t) async {
    expect(await libelle(t, 45, 'HT'), 'MT');
    expect(await libelle(t, 105, 'BT'), 'Pause');
    expect(await libelle(t, 120, 'P'), 'TAB');
    // En jeu : la minute, comme avant.
    expect(await libelle(t, 45, '1H'), "45'");
    expect(await libelle(t, 67, null), "67'");
  });

  test('la phase voyage avec le match, autres pronostics compris', () {
    final m = MatchModel.fromJson({
      'id': 'm1', 'home_team': 'Al-Hazem', 'away_team': 'Al-Nassr', 'league': 'Pro League',
      'match_date': '2026-11-28T12:15:00.000Z', 'status': 'live', 'home_score': 0, 'away_score': 1,
      'elapsed': 45, 'phase': 'HT', 'has_pronostic': true, 'prediction_type': 'over25',
      'prediction_label': 'Plus de 2,5 buts', 'odds_recommended': 1.28, 'confidence_score': 4,
    });
    expect(m.phase, 'HT');
    expect(MatchModel.fromJson(m.toJson()).phase, 'HT');
    expect(phaseDirect({'phase': 'HT', 'elapsed': 45}), 'HT');
  });
}
