import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:pronowin/core/config/sans_pari.dart';
import 'package:pronowin/core/network/dio_client.dart';
import 'package:pronowin/core/theme/app_theme.dart';
import 'package:pronowin/features/bankroll/presentation/pages/combines_pages.dart';
import 'package:pronowin/features/bankroll/presentation/providers/bankroll_provider.dart';
import 'package:pronowin/features/bankroll/presentation/providers/coupon_provider.dart';
import 'package:pronowin/features/bankroll/presentation/widgets/bouton_coupon.dart';
import 'package:pronowin/features/bankroll/presentation/widgets/coupon_flottant.dart';

import 'aides/banc_ecran.dart';

/// Le coupon combiné, rempli depuis la fiche d'un match (28 novembre 2026).
///
/// Un combiné ne se composait que dans la page « Nouveau combiné », et
/// seulement avec les pronostics principaux. Le coupon est désormais commun :
/// la fiche d'un match y ajoute ses pronostics, autres pronostics compris, et
/// la page le reprend.
class _Serveur implements HttpClientAdapter {
  final List<({String chemin, Map<String, dynamic> corps})> requetes = [];

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? corps, Future<void>? annulation) async {
    final brut = corps == null ? '' : utf8.decode(await corps.expand((o) => o).toList());
    requetes.add((chemin: options.path, corps: brut.isEmpty ? <String, dynamic>{} : jsonDecode(brut) as Map<String, dynamic>));
    final reponse = options.path.endsWith('/apercu')
        ? {'mise': 1500, 'note_retenue': 3, 'cote_totale': 3.7, 'gain_potentiel': 5550, 'devise': 'XOF', 'solde': 100000}
        : options.path == '/bankroll/combines' ? {'id': 'c9', 'current_balance': 98500} : <String, dynamic>{};
    return ResponseBody.fromString(jsonEncode(reponse), 200,
        headers: {Headers.contentTypeHeader: [Headers.jsonContentType]});
  }

  @override
  void close({bool force = false}) {}
}

SelectionCoupon _sel(String id, {String? match, double cote = 2}) => SelectionCoupon(
    pronosticId: id, matchId: match ?? id, rencontre: 'Dom $id – Ext $id', selection: 'Victoire Dom $id', cote: cote);

void main() {
  setUpAll(preparerBanc);

  group('les règles du coupon', () {
    test('ajouter, retirer, remplacer dans un même match, et pas plus de dix', () {
      final conteneur = ProviderContainer();
      addTearDown(conteneur.dispose);
      final c = conteneur.read(couponProvider.notifier);
      List<SelectionCoupon> etat() => conteneur.read(couponProvider);
      expect(c.basculer(_sel('m1')), AjoutCoupon.ajoutee);
      expect(c.basculer(_sel('m1')), AjoutCoupon.retiree);
      expect(etat(), isEmpty);

      c.basculer(_sel('m1'));
      // Un autre pronostic du même match remplace le premier : le serveur
      // refuserait les deux.
      expect(c.basculer(_sel('p-autre', match: 'm1', cote: 3)), AjoutCoupon.remplacee);
      expect(etat().single.pronosticId, 'p-autre');

      for (var i = 2; i <= couponMax; i++) {
        c.basculer(_sel('m$i'));
      }
      expect(etat().length, couponMax);
      expect(c.basculer(_sel('m99')), AjoutCoupon.plein);
      expect(etat().length, couponMax);
    });
  });

  testWidgets('la fiche : « Ajouter au coupon », puis « Dans le coupon »', (t) async {
    SharedPreferences.setMockInitialValues({});
    late WidgetRef refTest;
    await t.pumpWidget(ProviderScope(
      overrides: donneesCommunes(),
      child: MaterialApp.router(theme: AppTheme.light, routerConfig: GoRouter(routes: [
        GoRoute(path: '/', builder: (_, _) => Scaffold(body: Center(child: Consumer(builder: (_, ref, _) {
          refTest = ref;
          return BoutonCoupon(selection: _sel('m1'));
        })))),
      ])),
    ));
    expect(find.text('Ajouter au coupon'), findsOneWidget);
    await t.tap(find.byKey(const Key('coupon-m1')));
    await t.pump();
    expect(find.text('Dans le coupon (1)'), findsOneWidget);
    expect(find.text('Ajoutée au coupon. Encore une sélection pour un combiné.'), findsOneWidget);
    expect(find.text('Voir le coupon'), findsOneWidget);
    expect(refTest.read(couponProvider).single.pronosticId, 'm1');
    await t.pump(const Duration(seconds: 5));
  });

  testWidgets('la page « Nouveau combiné » reprend le coupon, et le vide une fois validé', (t) async {
    SharedPreferences.setMockInitialValues({});
    t.view.physicalSize = const Size(1170, 2532);
    t.view.devicePixelRatio = 3;
    addTearDown(t.view.reset);
    final serveur = _Serveur();
    late WidgetRef refTest;
    final coupon = CouponNotifier()
      ..basculer(_sel('m1', cote: 1.85))
      ..basculer(_sel('p-autre', match: 'm2', cote: 2));
    await t.pumpWidget(ProviderScope(
      overrides: [
        ...donneesCommunes(),
        dioProvider.overrideWithValue(Dio(BaseOptions(baseUrl: 'https://api.banc.invalid'))..httpClientAdapter = serveur),
        sansPariProvider.overrideWithValue(false),
        couponProvider.overrideWith((ref) => coupon),
        bankrollProvider.overrideWith((ref) async => BankrollData(
            id: 'br', totalBudget: 100000, currentBalance: 100000, currency: 'XOF', bets: const [])),
        pronosticsCombinablesProvider.overrideWith((ref) async => const []),
      ],
      child: MaterialApp.router(theme: AppTheme.light, routerConfig: GoRouter(
        initialLocation: '/bankroll/combine/nouveau',
        routes: [
          GoRoute(path: '/bankroll/combine/nouveau', builder: (_, _) => Consumer(builder: (_, ref, _) {
            refTest = ref;
            return const NouveauCombinePage();
          })),
          GoRoute(path: '/bankroll/combine/:id', builder: (_, _) => const Scaffold(body: Text('détail'))),
        ],
      )),
    ));
    for (var i = 0; i < 6; i++) { await t.pump(const Duration(milliseconds: 50)); }

    // Le coupon est là, et sa mise demandée sans rien toucher.
    expect(find.text('Ton coupon (2/10)'), findsOneWidget);
    expect(t.widget<Text>(find.byKey(const Key('combine-mise'))).data, contains('Mise 1'));

    await t.tap(find.byKey(const Key('combine-valider')));
    for (var i = 0; i < 6; i++) { await t.pump(const Duration(milliseconds: 50)); }
    final envoi = serveur.requetes.singleWhere((r) => r.chemin == '/bankroll/combines');
    expect(envoi.corps['selections'], [{'pronostic_id': 'm1'}, {'pronostic_id': 'p-autre'}]);
    expect(refTest.read(couponProvider), isEmpty);
    await t.pump(const Duration(seconds: 5));
  });

  testWidgets('le bouton « Coupon (N) » : absent coupon vide, puis mène au coupon', (t) async {
    late WidgetRef refTest;
    await t.pumpWidget(ProviderScope(
      overrides: [sansPariProvider.overrideWithValue(false)],
      child: MaterialApp.router(theme: AppTheme.light, routerConfig: GoRouter(routes: [
        GoRoute(path: '/', builder: (_, _) => Scaffold(body: Center(child: Consumer(builder: (_, ref, _) {
          refTest = ref;
          return const CouponFlottant();
        })))),
        GoRoute(path: '/bankroll/combine/nouveau', builder: (_, _) => const Scaffold(body: Text('page coupon'))),
      ])),
    ));
    expect(find.byKey(const Key('coupon-flottant')), findsNothing);
    refTest.read(couponProvider.notifier)
      ..basculer(_sel('m1'))
      ..basculer(_sel('m2'));
    // L'apparition est animée : une image pour la lancer, puis sa durée.
    await t.pump();
    await t.pump(const Duration(milliseconds: 300));
    expect(find.byKey(const Key('coupon-flottant')), findsOneWidget);
    expect(find.text('2'), findsOneWidget);
    await t.tap(find.byKey(const Key('coupon-flottant')));
    await t.pumpAndSettle();
    expect(find.text('page coupon'), findsOneWidget);
  });
}
