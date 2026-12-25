import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:pronowin/core/theme/app_theme.dart';
import 'package:pronowin/features/combines/combines_publies.dart';
import 'package:pronowin/features/combines/montantes.dart';
import 'package:pronowin/features/pronostics/presentation/pages/pronostics_page.dart';

import 'aides/banc_ecran.dart';

/// « Combinés » et « Montante » disparaissent quand il n'y a rien à y voir
/// (25 décembre 2026).
CombinePublie combine({required Duration depuis, String etat = 'gagne', String? result = 'WIN'}) => CombinePublie.depuisJson({
  'id': 'c1', 'titre': 'Combiné du jour', 'titre_en': 'Acca', 'cote_totale': 2.5, 'nombre_selections': 0,
  'premier_coup_envoi': DateTime.now().subtract(depuis).toUtc().toIso8601String(),
  'publie_le': DateTime.now().subtract(depuis).toUtc().toIso8601String(),
  'result': result, 'etat': etat, 'code_coupon': null, 'code_reserve_premium': true, 'selections': <Object>[],
});

Montante montante({List<CombinePublie> paliers = const [], String statut = 'en_cours'}) => Montante(
  id: 'm1', titre: 'Montante', titreEn: 'Ladder', miseDepart: 1000, objectif: 50000, capital: 1500,
  statut: statut, progression: 0.03,
  paliers: [for (final (i, c) in paliers.indexed) PalierMontante(numero: i + 1, mise: 1000, combine: c)]);

void main() {
  setUpAll(() async => preparerBanc());

  final aJouer = combine(depuis: const Duration(hours: -5), etat: 'a_venir', result: null);
  final recent = combine(depuis: const Duration(days: 3));
  final ancien = combine(depuis: const Duration(days: 11));

  test('un combiné compte s\'il est à jouer ou joué il y a moins d\'une semaine', () {
    expect(combinesVivants(null), isFalse, reason: 'réponse pas encore arrivée');
    expect(combinesVivants(const []), isFalse);
    expect(combinesVivants([ancien]), isFalse);
    expect(combinesVivants([ancien, recent]), isTrue);
    expect(combinesVivants([aJouer]), isTrue);
  });

  test('une montante compte si un palier a moins d\'une semaine, ou si elle vient d\'être lancée', () {
    expect(montantesVivantes(null), isFalse);
    expect(montantesVivantes([montante(paliers: [ancien])]), isFalse, reason: 'arrêtée depuis onze jours');
    expect(montantesVivantes([montante(paliers: [ancien, aJouer])]), isTrue);
    expect(montantesVivantes([montante()]), isTrue);
    expect(montantesVivantes([montante(statut: 'arretee')]), isFalse);
    // Gagnée avant-hier : elle se montre encore.
    expect(montantesVivantes([montante(statut: 'gagnee', paliers: [recent])]), isTrue);
  });

  Future<void> monter(WidgetTester t, {List<CombinePublie> combines = const [], List<Montante> montantes = const [], String lien = '/'}) async {
    SharedPreferences.setMockInitialValues({});
    t.view.physicalSize = const Size(1600, 1600);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    await t.pumpWidget(ProviderScope(
      overrides: [
        ...donneesCommunes(),
        combinesPubliesProvider.overrideWith((ref) async => combines),
        montantesProvider.overrideWith((ref) async => montantes),
      ],
      child: MaterialApp.router(theme: AppTheme.dark, routerConfig: GoRouter(initialLocation: lien,
        routes: [GoRoute(path: '/', builder: (_, _) => const PronosticsPage())],
        errorBuilder: (_, _) => const Scaffold()))));
    for (var i = 0; i < 12; i++) { await t.pump(const Duration(milliseconds: 100)); }
  }
  Future<void> demonter(WidgetTester t) async {
    await t.pumpWidget(const SizedBox.shrink());
    await t.pump(const Duration(minutes: 1));
  }
  final ongletCombines = find.byKey(const Key('onglet-combines'));
  final ongletMontante = find.byKey(const Key('onglet-montante'));

  testWidgets('Pronos : rien de publié, aucun des deux onglets', (t) async {
    await monter(t, montantes: [montante(paliers: [ancien])]);
    expect(ongletCombines, findsNothing);
    expect(ongletMontante, findsNothing);
    await demonter(t);
  });

  testWidgets('Pronos : ils reviennent avec la publication', (t) async {
    await monter(t, combines: [aJouer], montantes: [montante(paliers: [aJouer])]);
    expect(ongletCombines, findsOneWidget);
    expect(ongletMontante, findsOneWidget);
    await demonter(t);
  });

  testWidgets('un lien vers « Combinés » l\'ouvre même vide', (t) async {
    await monter(t, lien: '/?onglet=combines');
    expect(ongletCombines, findsOneWidget);
    expect(ongletMontante, findsNothing);
    await demonter(t);
  });

  testWidgets('la montante arrêtée depuis plus d\'une semaine quitte l\'accueil', (t) async {
    for (final (paliers, attendu) in [([ancien], findsNothing), ([ancien, aJouer], findsOneWidget)]) {
      await t.pumpWidget(ProviderScope(key: UniqueKey(),
        overrides: [montantesProvider.overrideWith((ref) async => [montante(paliers: paliers)])],
        child: MaterialApp(theme: AppTheme.dark, home: const Scaffold(body: SingleChildScrollView(child: CarteMontanteAccueil())))));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('carte-montante-accueil')), attendu);
    }
  });
}
