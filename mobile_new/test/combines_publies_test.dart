import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:pronowin/core/config/sans_pari.dart';
import 'package:pronowin/core/theme/app_theme.dart';
import 'package:pronowin/features/combines/combines_publies.dart';
import 'package:pronowin/l10n/app_strings.dart';

/// Les combinés publiés par l'équipe, avec le code coupon 1xBet
/// (11 décembre 2026) : visibles par tous, le code réservé au Premium — le
/// serveur ne l'envoie qu'aux abonnés, l'écran dit seulement s'il est là.

Map<String, dynamic> _json({String? code, bool reserve = true, bool verrouillee = false, String etat = 'a_venir'}) => {
  'id': 'c1', 'titre': 'Combiné du jour', 'titre_en': 'Acca of the day', 'analyse': 'Deux favoris.', 'analyse_en': null,
  'cote_totale': verrouillee ? null : 2.59, 'nombre_selections': 2, 'premier_coup_envoi': '2026-12-12T19:00:00.000Z',
  'publie_le': '2026-12-11T10:00:00.000Z', 'result': null, 'etat': etat,
  'code_coupon': code, 'code_reserve_premium': reserve,
  'selections': [
    {'id': 's1', 'ordre': 0, 'rencontre': 'Arsenal – Chelsea', 'rencontre_en': 'Arsenal – Chelsea',
     'selection': verrouillee ? null : 'Arsenal gagne', 'selection_en': verrouillee ? null : 'Arsenal win',
     'cote': verrouillee ? null : 1.85, 'verrouillee': verrouillee, 'premium': verrouillee,
     'coup_envoi': '2026-12-12T19:00:00.000Z', 'result': null, 'match_id': 'm1', 'statut_match': 'SCHEDULED',
     'score': null, 'minute': null},
    {'id': 's2', 'ordre': 1, 'rencontre': 'Lens – Lille', 'rencontre_en': 'Lens – Lille', 'selection': 'Plus de 1,5 but',
     'selection_en': 'Plus de 1,5 but', 'cote': 1.4, 'verrouillee': false, 'premium': false,
     'coup_envoi': '2026-12-13T15:00:00.000Z', 'result': null, 'match_id': null, 'statut_match': null,
     'score': null, 'minute': null},
  ],
};

Widget _harnais(Widget enfant, {bool sansPari = false, List<CombinePublie>? liste}) => ProviderScope(
  overrides: [
    sansPariProvider.overrideWithValue(sansPari),
    if (liste != null) combinesPubliesProvider.overrideWith((ref) async => liste),
  ],
  child: MaterialApp(
    locale: const Locale('fr'),
    supportedLocales: AppStrings.supportedLocales,
    localizationsDelegates: const [
      AppStrings.delegate,
      GlobalMaterialLocalizations.delegate,
      GlobalWidgetsLocalizations.delegate,
      GlobalCupertinoLocalizations.delegate,
    ],
    theme: AppTheme.dark,
    home: Scaffold(body: SingleChildScrollView(child: enfant)),
  ),
);

void main() {
  setUpAll(() async => initializeDateFormatting('fr'));

  test('la lecture : code présent pour un abonné, absent sinon ; sélection verrouillée', () {
    final abonne = CombinePublie.depuisJson(_json(code: 'K7Q2M', reserve: false));
    expect(abonne.codeCoupon, 'K7Q2M');
    expect(abonne.codeReservePremium, isFalse);
    expect(abonne.coteTotale, 2.59);
    expect(abonne.aVenir, isTrue);
    expect(abonne.selections.first.matchId, 'm1');
    final gratuit = CombinePublie.depuisJson(_json(verrouillee: true));
    expect(gratuit.codeCoupon, isNull);
    expect(gratuit.codeReservePremium, isTrue);
    expect(gratuit.coteTotale, isNull);
    expect(gratuit.selections.first.verrouillee, isTrue);
    expect(gratuit.selections.first.selection, isNull);
    expect(CombinePublie.depuisJson(_json(etat: 'gagne')).regle, isTrue);
  });

  testWidgets('un abonné voit le code et peut le copier', (tester) async {
    await tester.pumpWidget(_harnais(CarteCombinePublie(combine: CombinePublie.depuisJson(_json(code: 'K7Q2M', reserve: false)))));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('combine-code-c1')), findsOneWidget);
    expect(find.text('K7Q2M'), findsOneWidget);
    expect(find.byKey(const Key('combine-copier-c1')), findsOneWidget);
    expect(find.byKey(const Key('combine-code-reserve-c1')), findsNothing);
    expect(find.text('2.59'), findsOneWidget);
    expect(find.text('Arsenal gagne'), findsOneWidget);
  });

  testWidgets('un gratuit voit les sélections et la cote, pas le code', (tester) async {
    await tester.pumpWidget(_harnais(CarteCombinePublie(combine: CombinePublie.depuisJson(_json()))));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('combine-code-reserve-c1')), findsOneWidget);
    expect(find.byKey(const Key('combine-debloquer-c1')), findsOneWidget);
    expect(find.byKey(const Key('combine-copier-c1')), findsNothing);
    expect(find.text('Arsenal gagne'), findsOneWidget);
    expect(find.text('2.59'), findsOneWidget);
  });

  testWidgets('une sélection Premium reste cachée au gratuit, la cote totale aussi', (tester) async {
    await tester.pumpWidget(_harnais(CarteCombinePublie(combine: CombinePublie.depuisJson(_json(verrouillee: true)))));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('combine-selection-verrouillee-s1')), findsOneWidget);
    expect(find.text('Arsenal gagne'), findsNothing);
    expect(find.text('réservée Premium'), findsOneWidget);
  });

  testWidgets('sur iPhone sans pari, aucune cote ; le code reste (comme le code promo)', (tester) async {
    await tester.pumpWidget(_harnais(CarteCombinePublie(combine: CombinePublie.depuisJson(_json(code: 'K7Q2M', reserve: false))),
      sansPari: true));
    await tester.pumpAndSettle();
    expect(find.text('2.59'), findsNothing);
    expect(find.text('1.85'), findsNothing);
    expect(find.byKey(const Key('combine-cote-c1')), findsNothing);
    expect(find.text('K7Q2M'), findsOneWidget);
  });

  testWidgets('l\'accueil montre le prochain combiné à jouer', (tester) async {
    await tester.pumpWidget(_harnais(const CarteCombineDuJour(),
      liste: [CombinePublie.depuisJson(_json(etat: 'gagne')), CombinePublie.depuisJson(_json())]));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('carte-combine-du-jour')), findsOneWidget);
    expect(find.text('Combiné du jour'), findsOneWidget);
  });

  testWidgets('sans combiné à jouer, l\'accueil ne montre rien', (tester) async {
    await tester.pumpWidget(_harnais(const CarteCombineDuJour(), liste: [CombinePublie.depuisJson(_json(etat: 'perdu'))]));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('carte-combine-du-jour')), findsNothing);
  });

  test('l\'onglet Combinés de Pronos, ouvert par le lien de l\'accueil et de la notification', () {
    final page = File('lib/features/pronostics/presentation/pages/pronostics_page.dart').readAsStringSync();
    expect(page, contains("enum _PronosticsTab { all, forYou, favorites, combines }"));
    expect(page, contains("Key('onglet-combines')"));
    expect(page, contains("queryParameters['onglet']"));
    expect(page, contains('const Expanded(child: VueCombinesPublies())'));
    final accueil = File('lib/features/accueil/presentation/pages/accueil_page.dart').readAsStringSync();
    expect(accueil, contains('const CarteCombineDuJour()'));
    expect(accueil, contains('ref.invalidate(combinesPubliesProvider)'));
    final module = File('lib/features/combines/combines_publies.dart').readAsStringSync();
    expect(module, contains("context.go('/pronostics?onglet=combines')"));
    expect(module, contains('BookmakerAffiliation.mention'));
  });
}
