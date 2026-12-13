import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import 'package:pronowin/core/config/sans_pari.dart';
import 'package:pronowin/core/theme/app_theme.dart';
import 'package:pronowin/features/bankroll/presentation/pages/bankroll_page.dart';
import 'package:pronowin/features/bankroll/presentation/pages/combines_pages.dart';
import 'package:pronowin/features/bankroll/presentation/providers/bankroll_provider.dart';
import 'package:pronowin/features/bankroll/presentation/providers/coupon_provider.dart';

import 'aides/banc_ecran.dart';

/// Les paris en tickets (28 novembre 2026), sur le modèle de l'historique des
/// paris des opérateurs : type, date et état en tête ; événements ; cote,
/// mise et retour. Paris simples et combinés dans une seule liste.
void main() {
  setUpAll(preparerBanc);

  final maintenant = DateTime.now();
  String iso(DateTime d) => d.toUtc().toIso8601String();

  Map<String, dynamic> pari(String id, {required DateTime pose, String status = 'upcoming', String? result, double? profit,
          int? dom, int? ext}) => {
        'id': id, 'pronostic_id': 'p$id', 'staked_amount': 1000, 'suggested_amount': 1000,
        'odds_used': 1.8, 'potential_gain': 1800, 'result': result, 'profit': profit,
        'created_at': iso(pose), 'settled_at': result == null ? null : iso(pose),
        'match': {'id': 'm$id', 'home_team': 'Dom $id', 'away_team': 'Ext $id', 'league': 'Ligue 1',
          'match_date': iso(maintenant.add(const Duration(hours: 3))), 'status': status,
          'home_score': dom, 'away_score': ext, 'elapsed': status == 'live' ? 63 : null},
        'prediction_label': 'Victoire Dom $id', 'confidence_score': 4,
      };

  Map<String, dynamic> selection(String id, {required DateTime date, String status = 'upcoming', String? result}) => {
        'id': 's$id', 'ordre': 0, 'pronostic_id': 'p$id', 'libre': false, 'cote': 1.5, 'note': 4,
        'result': result, 'annulee': false, 'prediction_label': 'Plus de 2,5 buts',
        'match': {'id': 'm$id', 'home_team': 'A $id', 'away_team': 'B $id', 'match_date': iso(date), 'status': status},
      };

  BankrollData donnees() => BankrollData.fromJson({
        'id': 'br', 'total_budget': 100000, 'current_balance': 97500, 'currency': 'XOF', 'paris_affiches': 2,
        'bets': [
          pari('1', pose: maintenant.subtract(const Duration(hours: 5)), status: 'live', dom: 0, ext: 1),
          pari('2', pose: maintenant.subtract(const Duration(days: 1)), status: 'finished', result: 'WIN', profit: 800, dom: 2, ext: 0),
        ],
        'combines': [
          {
            'id': 'c1', 'staked_amount': 500, 'odds_used': 2.25, 'potential_gain': 1125, 'note_retenue': 4,
            'result': null, 'profit': null, 'created_at': iso(maintenant.subtract(const Duration(hours: 2))),
            'couverture_enregistree': null,
            'selections': [
              selection('a', date: maintenant.subtract(const Duration(hours: 1)), status: 'finished', result: 'WIN'),
              selection('b', date: maintenant.add(const Duration(hours: 4))),
            ],
          },
        ],
      });

  Future<WidgetRef> monter(WidgetTester t, String route) async {
    t.view.physicalSize = const Size(1170, 2532);
    t.view.devicePixelRatio = 3;
    addTearDown(t.view.reset);
    late WidgetRef refTest;
    final d = donnees();
    await t.pumpWidget(ProviderScope(
      overrides: [...donneesCommunes(), sansPariProvider.overrideWithValue(false),
        bankrollProvider.overrideWith((ref) async => d),
        couvertureCombineProvider('c1').overrideWith((ref) async => {'disponible': false, 'raison': 'pas_encore'})],
      child: MaterialApp.router(theme: AppTheme.light, routerConfig: GoRouter(initialLocation: route, routes: [
        GoRoute(path: '/bankroll', builder: (_, _) => Consumer(builder: (_, ref, _) { refTest = ref; return const BankrollPage(); })),
        GoRoute(path: '/bankroll/combine/nouveau', builder: (_, _) => const Scaffold(body: Text('coupon'))),
        GoRoute(path: '/bankroll/combine/:id', builder: (_, s) => Consumer(builder: (_, ref, _) {
          refTest = ref; return CombineDetailPage(id: s.pathParameters['id']!); })),
      ])),
    ));
    for (var i = 0; i < 10; i++) { await t.pump(const Duration(milliseconds: 100)); }
    return refTest;
  }

  testWidgets('une seule liste, du plus récent au plus ancien ; le direct se voit', (t) async {
    await monter(t, '/bankroll');
    await t.scrollUntilVisible(find.byKey(const Key('pari-2')), 300, scrollable: find.byType(Scrollable).first);
    double y(String k) => t.getTopLeft(find.byKey(Key(k))).dy;
    // Le combiné (il y a 2 h) passe devant le pari d'il y a 5 h ; le pari
    // d'hier ferme la marche.
    expect(y('combine-c1') < y('pari-1'), isTrue);
    expect(y('pari-1') < y('pari-2'), isTrue);
    expect(find.descendant(of: find.byKey(const Key('pari-1')), matching: find.text("En direct · 63'")), findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('pari-2')), matching: find.text('Gagné')), findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('combine-c1')), matching: find.text('2 sélections · 1 sur 2 terminées')),
        findsOneWidget);
    await t.pumpWidget(const SizedBox.shrink());
    await t.pump(const Duration(minutes: 1));
  });

  testWidgets('le filtre « Combinés » ne garde que les combinés', (t) async {
    await monter(t, '/bankroll');
    final onglet = find.text('Combinés').last;
    await t.scrollUntilVisible(onglet, 300, scrollable: find.byType(Scrollable).first);
    await t.tap(onglet);
    for (var i = 0; i < 5; i++) { await t.pump(const Duration(milliseconds: 100)); }
    expect(find.byKey(const Key('combine-c1')), findsOneWidget);
    expect(find.byKey(const Key('pari-1')), findsNothing);
    expect(find.byKey(const Key('pari-2')), findsNothing);
    await t.pumpWidget(const SizedBox.shrink());
    await t.pump(const Duration(minutes: 1));
  });

  testWidgets('un combiné : « Reprendre dans le coupon » ne reprend que ce qui reste à jouer', (t) async {
    final ref = await monter(t, '/bankroll/combine/c1');
    final bouton = find.byKey(const Key('combine-reprendre'));
    await t.scrollUntilVisible(bouton, 200, scrollable: find.byType(Scrollable).first);
    expect(find.text('Reprendre dans le coupon (1)'), findsOneWidget);
    await t.tap(bouton);
    for (var i = 0; i < 5; i++) { await t.pump(const Duration(milliseconds: 100)); }
    expect(ref.read(couponProvider).map((s) => s.pronosticId), ['pb']);
    expect(find.text('coupon'), findsOneWidget);
    await t.pumpWidget(const SizedBox.shrink());
    await t.pump(const Duration(minutes: 1));
  });

  testWidgets('le bilan de la période : paris, misé, résultat net ; 7 j, 30 j, tout', (t) async {
    await monter(t, '/bankroll');
    final bilan = find.byKey(const Key('bankroll-bilan-periode'));
    await t.scrollUntilVisible(bilan, 300, scrollable: find.byType(Scrollable).first);
    String texte() => find.descendant(of: bilan, matching: find.byType(Text)).evaluate()
        .map((e) => (e.widget as Text).data ?? '').join(' | ');
    // 30 jours : deux paris et le combiné, 2 500 misés, +800 sur le pari gagné.
    expect(texte(), contains('3'));
    expect(texte(), contains('2 500 FCFA'));
    expect(texte(), contains('+800 FCFA'));
    // 7 jours : pareil ici, tout est récent ; « Tout » aussi.
    await t.tap(find.byKey(const Key('bilan-periode-tout')));
    await t.pump();
    expect(texte(), contains('+800 FCFA'));
    expect(find.byKey(const Key('bilan-periode-partiel')), findsNothing);
    await t.pumpWidget(const SizedBox.shrink());
    await t.pump(const Duration(minutes: 1));
  });
}
