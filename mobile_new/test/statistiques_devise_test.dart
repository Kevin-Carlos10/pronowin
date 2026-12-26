import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:pronowin/core/theme/app_theme.dart';
import 'package:pronowin/features/compte/presentation/pages/stats_page.dart';
import 'package:pronowin/features/compte/presentation/providers/compte_provider.dart';

import 'aides/banc_ecran.dart';

/// « Mes statistiques » dans la devise de la bankroll (28 novembre 2026).
///
/// L'écran écrivait « F » partout, y compris pour une bankroll en euros,
/// coupait les centimes, et un profit négatif s'affichait sans son signe
/// moins — seulement en rouge.
void main() {
  setUpAll(preparerBanc);

  Future<void> monter(WidgetTester t, Map<String, dynamic> stats) async {
    t.view.physicalSize = const Size(390 * 2, 844 * 2);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    await t.pumpWidget(ProviderScope(
      overrides: [...donneesCommunes(), userStatsProvider.overrideWith((ref) async => stats)],
      child: MaterialApp(theme: AppTheme.light, home: const StatsPage()),
    ));
    await t.pump();
    await t.pump(const Duration(milliseconds: 300));
  }

  Map<String, dynamic> stats(Map<String, dynamic> extra) => {
        'pronostics_suivis': 3, 'paris_gagnes': 1, 'paris_perdus': 2, 'paris_rembourses': 0,
        'taux_reussite': 33, 'serie_gagnante': 0, 'meilleure_serie': 1, 'roi': -12.5,
        'meilleure_cote': 1.55, 'bankroll_history': const [], 'league_stats': const [],
        ...extra,
      };

  testWidgets('en euros : l\'unité, les centimes et le signe moins', (t) async {
    await monter(t, stats({'devise': 'EUR', 'profit_net': -5.5, 'total_mise': 44}));
    expect(find.text('−5,50 €'), findsOneWidget);
    expect(find.text('Misé : 44 €'), findsOneWidget);
    expect(find.textContaining(' F'), findsNothing);
  });

  testWidgets('en francs CFA : « FCFA », et le gain avec son plus', (t) async {
    await monter(t, stats({'devise': 'XOF', 'profit_net': 78500, 'total_mise': 120000}));
    expect(find.text('+79K FCFA'), findsOneWidget);
    expect(find.text('Misé : 120K FCFA'), findsOneWidget);
  });

  testWidgets('un serveur plus ancien, sans devise : FCFA', (t) async {
    await monter(t, stats({'profit_net': 1000, 'total_mise': 2000}));
    expect(find.text('+1K FCFA'), findsOneWidget);
  });
}
