import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:pronowin/core/config/sans_pari.dart';
import 'package:pronowin/core/theme/app_theme.dart';
import 'package:pronowin/features/combines/montantes.dart';
import 'package:pronowin/l10n/app_strings.dart';

/// Les montantes de l'équipe (13 décembre 2026) : mise de départ, objectif,
/// paliers-combinés avec code coupon ; suivies par tous, le code réservé au
/// Premium ; sur iPhone sans pari, ni cote ni montant.

Map<String, dynamic> _palier(int numero, {String? result, String etat = 'gagne', String? code, int mise = 1000, int? apres}) => {
  'id': 'p$numero', 'titre': 'Palier $numero', 'titre_en': 'Step $numero', 'analyse': null, 'analyse_en': null,
  'cote_totale': 1.5, 'nombre_selections': 1, 'premier_coup_envoi': '2026-12-14T19:00:00.000Z',
  'publie_le': '2026-12-13T10:00:00.000Z', 'result': result, 'etat': etat,
  'code_coupon': code, 'code_reserve_premium': code == null,
  'numero': numero, 'mise': mise, 'gain_potentiel': (mise * 1.5).round(), 'capital_apres': apres,
  'selections': [
    {'id': 's$numero', 'ordre': 0, 'rencontre': 'Lens – Lille', 'rencontre_en': 'Lens – Lille', 'selection': 'Lens gagne',
     'selection_en': 'Lens win', 'cote': 1.5, 'verrouillee': false, 'premium': false,
     'coup_envoi': '2026-12-14T19:00:00.000Z', 'result': result, 'match_id': null, 'statut_match': null,
     'score': null, 'minute': null},
  ],
};

Map<String, dynamic> _montante({String statut = 'en_cours', List<Map<String, dynamic>>? paliers}) => {
  'id': 'm1', 'titre': 'Montante de la semaine', 'titre_en': 'Weekly ladder', 'description': 'Un palier par jour.',
  'description_en': null, 'mise_depart': 1000, 'objectif': 50000, 'capital': 1500, 'statut': statut, 'progression': 0.03,
  'paliers': paliers ?? [_palier(1, result: 'WIN', apres: 1500), _palier(2, etat: 'a_venir', mise: 1500)],
};

Widget _harnais(Widget enfant, {bool sansPari = false, List<Montante>? liste}) => ProviderScope(
  overrides: [
    sansPariProvider.overrideWithValue(sansPari),
    if (liste != null) montantesProvider.overrideWith((ref) async => liste),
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

  test('la lecture : capital, palier en jeu, paliers joués', () {
    final m = Montante.depuisJson(_montante());
    expect(m.miseDepart, 1000);
    expect(m.objectif, 50000);
    expect(m.capital, 1500);
    expect(m.enCours, isTrue);
    expect(m.palierEnJeu?.numero, 2);
    expect(m.palierEnJeu?.mise, 1500);
    expect(m.palierEnJeu?.gainPotentiel, 2250);
    expect(m.paliers.first.capitalApres, 1500);
    expect(Montante.depuisJson(_montante(statut: 'perdue', paliers: [_palier(1, result: 'LOSS', etat: 'perdu', apres: 0)])).palierEnJeu, isNull);
  });

  testWidgets('la montante : progression en FCFA, palier en jeu avec sa mise, paliers joués', (tester) async {
    await tester.pumpWidget(_harnais(CarteMontante(montante: Montante.depuisJson(_montante()))));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('montante-progression-m1')), findsOneWidget);
    expect(find.textContaining('50 000 FCFA'), findsWidgets);
    expect(find.byKey(const Key('montante-palier-en-jeu-m1')), findsOneWidget);
    expect(find.textContaining('Palier 2 · mise 1 500 FCFA · gain 2 250 FCFA'), findsOneWidget);
    expect(find.byKey(const Key('combine-publie-p2')), findsOneWidget);
    expect(find.byKey(const Key('combine-code-reserve-p2')), findsOneWidget);
    expect(find.byKey(const Key('montante-palier-p1')), findsOneWidget);
  });

  testWidgets('un abonné voit le code du palier en jeu', (tester) async {
    final json = _montante(paliers: [_palier(1, etat: 'a_venir', code: 'K7Q2M')]);
    await tester.pumpWidget(_harnais(CarteMontante(montante: Montante.depuisJson(json))));
    await tester.pumpAndSettle();
    expect(find.text('K7Q2M'), findsOneWidget);
    expect(find.byKey(const Key('combine-copier-p1')), findsOneWidget);
  });

  testWidgets('sur iPhone sans pari : ni montant ni cote, la progression en pourcentage', (tester) async {
    await tester.pumpWidget(_harnais(CarteMontante(montante: Montante.depuisJson(_montante())), sansPari: true));
    await tester.pumpAndSettle();
    expect(find.textContaining('FCFA'), findsNothing);
    expect(find.text('1.50'), findsNothing);
    expect(find.text("3 % de l'objectif"), findsOneWidget);
    expect(find.text('Palier 2 en jeu'), findsOneWidget);
  });

  testWidgets('l\'accueil montre la montante en cours', (tester) async {
    await tester.pumpWidget(_harnais(const CarteMontanteAccueil(), liste: [Montante.depuisJson(_montante())]));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('carte-montante-accueil')), findsOneWidget);
    expect(find.text('Montante de la semaine'), findsOneWidget);
  });

  testWidgets('sans montante en cours, l\'accueil ne montre rien', (tester) async {
    await tester.pumpWidget(_harnais(const CarteMontanteAccueil(),
      liste: [Montante.depuisJson(_montante(statut: 'gagnee'))]));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('carte-montante-accueil')), findsNothing);
  });

  test('l\'onglet Montante de Pronos, ouvert par le lien de l\'accueil et de la notification', () {
    final page = File('lib/features/pronostics/presentation/pages/pronostics_page.dart').readAsStringSync();
    expect(page, contains('enum _PronosticsTab { all, forYou, favorites, combines, montante }'));
    expect(page, contains("Key('onglet-montante')"));
    expect(page, contains("if (onglet == 'montante') _tab = _PronosticsTab.montante;"));
    expect(page, contains('const Expanded(child: VueMontantes())'));
    final accueil = File('lib/features/accueil/presentation/pages/accueil_page.dart').readAsStringSync();
    expect(accueil, contains('const CarteMontanteAccueil()'));
    expect(accueil, contains('ref.invalidate(montantesProvider)'));
    final module = File('lib/features/combines/montantes.dart').readAsStringSync();
    expect(module, contains("context.go('/pronostics?onglet=montante')"));
  });
}
