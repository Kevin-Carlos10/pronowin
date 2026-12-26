import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:pronowin/core/network/dio_client.dart';
import 'package:pronowin/core/theme/app_theme.dart';
import 'package:pronowin/features/pronostics/data/models/match_model.dart';
import 'package:pronowin/features/pronostics/domain/entities/match_entity.dart';
import 'package:pronowin/features/pronostics/presentation/pages/pronostics_page.dart';
import 'package:pronowin/features/pronostics/presentation/widgets/jour_sans_prono.dart';
import 'package:pronowin/l10n/app_strings.dart';

import 'aides/banc_ecran.dart';

/// Un jour sans pronostic montre ce qui vient (26 décembre 2026).
///
/// Les 23, 24 et 25 décembre, l'onglet Pronos affichait un ballon et « Revenez
/// plus tard ! » ; le 27, huit matchs et pas un mot sur l'absence de pronostic.

DateTime jour(int n, [int heure = 15]) {
  final d = DateTime.now();
  return DateTime(d.year, d.month, d.day + n, heure);
}

String iso(DateTime d) => '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

/// Encore à venir aujourd'hui, à quelque heure que le test tourne.
DateTime tantot() {
  final d = DateTime.now();
  return d.add(DateTime(d.year, d.month, d.day + 1).difference(d) ~/ 2);
}

Map<String, dynamic> match(String id, DateTime quand, {String ligue = 'Premier League', String? prono}) => {
  ...pronoApi(id),
  'league': ligue, 'league_country': ligue, 'home_team': 'Dom$id', 'away_team': 'Ext$id',
  'match_date': quand.toUtc().toIso8601String(),
  'has_pronostic': prono != null, 'is_premium': prono == 'premium', 'locked': prono == 'premium',
  if (prono == null) ...{'prediction_type': null, 'prediction_label': null, 'odds_recommended': null,
    'confidence_score': null, 'analyst_note': null},
};

/// Le serveur, avec ses filtres : jour, semaine, statut, pronostics seuls.
class _Serveur implements HttpClientAdapter {
  final List<Map<String, dynamic>> matchs;
  final List<Map<String, dynamic>> demandes = [];
  bool enPanne = false;
  _Serveur(this.matchs);

  static String _jour(Map<String, dynamic> m) => iso(DateTime.parse(m['match_date'] as String).toLocal());

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? s, Future<void>? a) async {
    final q = o.queryParameters;
    Object? corps;
    if (o.path == '/pronostics') {
      demandes.add(q);
      if (enPanne && q['date_filter'] == 'week') return ResponseBody.fromString('{}', 500);
      final liste = matchs.where((m) =>
        (q['date_filter'] == 'week' || _jour(m) == q['date_filter'])
        && (q['has_pronostic'] != 'true' || m['has_pronostic'] == true)
        && (q['status'] == null || m['status'] == q['status'])).toList();
      corps = {'data': liste, 'nextCursor': null, 'hasMore': false};
    } else if (o.path == '/pronostics/day-summary') {
      final duJour = matchs.where((m) => _jour(m) == q['date_filter']).toList();
      corps = {'total': duJour.length, 'withPronostic': duJour.where((m) => m['has_pronostic'] == true).length, 'live': 0};
    } else if (o.path == '/pronostics/counts-by-day') {
      final n = <String, int>{};
      for (final m in matchs) { n[_jour(m)] = (n[_jour(m)] ?? 0) + 1; }
      corps = n;
    }
    return ResponseBody.fromString(jsonEncode(corps ?? {'message': 'absent'}), corps == null ? 404 : 200,
      headers: {Headers.contentTypeHeader: [Headers.jsonContentType]});
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  setUpAll(() async => preparerBanc());

  Future<void> avancer(WidgetTester t, [int n = 12]) async {
    for (var i = 0; i < n; i++) { await t.pump(const Duration(milliseconds: 100)); }
  }

  Future<void> monter(WidgetTester t, _Serveur serveur) async {
    SharedPreferences.setMockInitialValues({'pseudo_nudge_dismissed': true});
    t.view.physicalSize = const Size(390 * 2, 1500 * 2);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    await t.pumpWidget(ProviderScope(
      overrides: [...donneesCommunes(), dioProvider.overrideWithValue(Dio()..httpClientAdapter = serveur)],
      child: MaterialApp.router(
        theme: AppTheme.dark,
        locale: const Locale('fr'),
        supportedLocales: AppStrings.supportedLocales,
        localizationsDelegates: const [AppStrings.delegate, GlobalMaterialLocalizations.delegate,
          GlobalWidgetsLocalizations.delegate, GlobalCupertinoLocalizations.delegate],
        routerConfig: GoRouter(routes: [
          GoRoute(path: '/', builder: (_, _) => const PronosticsPage()),
          GoRoute(path: '/pronostics/:id', builder: (_, s) => Scaffold(body: Text('fiche ${s.pathParameters['id']}'))),
        ]))));
    await avancer(t);
  }

  Future<void> demonter(WidgetTester t) async {
    await t.pumpWidget(const SizedBox.shrink());
    await t.pump(const Duration(minutes: 1));
  }

  final ecranVide = find.byKey(const Key('jour-sans-prono'));
  final avis = find.byKey(const Key('avis-sans-prono'));

  testWidgets('aucun match aujourd\'hui : le prochain prono et les prochains matchs', (t) async {
    await monter(t, _Serveur([
      match('1', jour(1, 12), ligue: 'Jupiler Pro League'),
      match('2', jour(1, 15), prono: 'gratuit'),
      match('3', jour(1, 18)),
      match('4', jour(2, 15)),
    ]));
    expect(ecranVide, findsOneWidget);
    expect(find.text("Pas de match aujourd'hui"), findsOneWidget);
    expect(find.textContaining('Revenez plus tard'), findsNothing);
    expect(find.text('Prochain pronostic'), findsOneWidget);
    expect(find.text('Dom2'), findsOneWidget, reason: 'le prono ne se répète pas dans les matchs');
    // La Premier League avant la Belgique, qui joue pourtant plus tôt.
    expect(t.getTopLeft(find.text('Dom3')).dy, lessThan(t.getTopLeft(find.text('Dom1')).dy));
    expect(find.text('Dom4'), findsNothing, reason: 'le premier jour joué seulement');
    await demonter(t);
  });

  testWidgets('« Voir les 3 matchs » mène au jour, la bande des dates avec', (t) async {
    final serveur = _Serveur([
      match('1', jour(1, 12)), match('2', jour(1, 15), prono: 'gratuit'), match('3', jour(1, 18))]);
    await monter(t, serveur);
    expect(find.text('Voir les 3 matchs'), findsOneWidget);
    await t.tap(find.byKey(const Key('sans-prono-voir-jour')));
    await avancer(t);
    expect(serveur.demandes.last['date_filter'], iso(jour(1)));
    expect(ecranVide, findsNothing);
    expect(find.text('Dom1'), findsOneWidget);
    expect(avis, findsNothing, reason: 'ce jour a un pronostic');
    await demonter(t);
  });

  testWidgets('tirer vers le bas relit la suite', (t) async {
    final serveur = _Serveur([]);
    await monter(t, serveur);
    expect(find.text("Choisis un autre jour en haut de l'écran."), findsOneWidget);
    expect(find.text('Prochain pronostic'), findsNothing);
    serveur.matchs.add(match('9', jour(1), prono: 'gratuit'));
    await t.drag(ecranVide, const Offset(0, 400));
    await avancer(t, 20);
    expect(find.text('Dom9'), findsOneWidget);
    await demonter(t);
  });

  testWidgets('la suite illisible : l\'écran reste, sans rien inventer', (t) async {
    await monter(t, _Serveur([match('1', jour(1))])..enPanne = true);
    expect(ecranVide, findsOneWidget);
    expect(find.text('En attendant, voici les prochains matchs.'), findsNothing);
    expect(find.text('Dom1'), findsNothing);
    await demonter(t);
  });

  testWidgets('des matchs, aucun prono : le dire, et mener au prochain', (t) async {
    await monter(t, _Serveur([match('1', tantot()), match('5', jour(1), prono: 'premium')]));
    expect(avis, findsOneWidget);
    expect(find.text("Pas de pronostic aujourd'hui"), findsOneWidget);
    expect(find.text('Dom1'), findsOneWidget, reason: 'les matchs du jour restent là');
    expect(find.text('Prochain pronostic (Premium)'), findsOneWidget);
    await t.tap(find.byKey(const Key('avis-prochain-prono')));
    await avancer(t);
    expect(find.text('fiche 5'), findsOneWidget);
    await demonter(t);
  });

  testWidgets('un prono dans la journée : pas d\'avis', (t) async {
    await monter(t, _Serveur([match('1', tantot()), match('2', tantot(), prono: 'gratuit')]));
    expect(avis, findsNothing);
    await demonter(t);
  });

  testWidgets('journée finie sans prono : pas d\'avis, il n\'y a plus rien à attendre', (t) async {
    final d = DateTime.now();
    await monter(t, _Serveur([{...match('1', DateTime(d.year, d.month, d.day)), 'status': 'finished', 'home_score': 1, 'away_score': 0}]));
    expect(find.text('Dom1'), findsOneWidget);
    expect(avis, findsNothing);
    await demonter(t);
  });

  testWidgets('« 0 prono » : la suite, et le retour à tous les matchs du jour', (t) async {
    await monter(t, _Serveur([match('1', tantot()), match('2', tantot()), match('5', jour(1), prono: 'gratuit')]));
    await t.tap(find.text('0 prono'));
    await avancer(t);
    expect(ecranVide, findsOneWidget);
    expect(find.text("Pas de pronostic aujourd'hui"), findsOneWidget);
    expect(find.text('Dom5'), findsOneWidget);
    await t.tap(find.text('Voir les 2 matchs du jour'));
    await avancer(t);
    expect(ecranVide, findsNothing);
    expect(find.text('Dom1'), findsOneWidget);
    await demonter(t);
  });

  testWidgets('un filtre sans résultat garde son propre message', (t) async {
    await monter(t, _Serveur([match('1', tantot())]));
    await t.tap(find.text('Terminés').first);
    await avancer(t);
    expect(find.text('Aucun match pour ce filtre'), findsOneWidget);
    expect(ecranVide, findsNothing);
    await t.tap(find.text('Effacer le filtre'));
    await avancer(t);
    expect(find.text('Dom1'), findsOneWidget);
    await demonter(t);
  });

  testWidgets('un jour passé sans match : pas de « suite » dessous', (t) async {
    final serveur = _Serveur([match('1', tantot()), match('2', jour(1), prono: 'gratuit')]);
    await t.pumpWidget(ProviderScope(
      overrides: [...donneesCommunes(), dioProvider.overrideWithValue(Dio()..httpClientAdapter = serveur)],
      child: MaterialApp(theme: AppTheme.dark, home: Scaffold(body: JourSansProno(
        date: jour(-1), estPremium: false, onVoirJour: (_) {}, onRefresh: () async {}, nombreDeMatchs: (_) => null)))));
    await avancer(t);
    expect(find.text('Pas de match ce jour-là'), findsOneWidget);
    expect(find.text('Dom1'), findsNothing);
    expect(find.text('Dom2'), findsNothing);
    await demonter(t);
  });

  test('un jour futur vide : la suite est après lui, à défaut ce qui se joue avant', () {
    final liste = [match('1', jour(1)), match('2', jour(4)), match('3', jour(3), prono: 'gratuit')]
        .map((j) => MatchModel.fromJson(j) as MatchEntity).toList()..sort((a, b) => a.matchDate.compareTo(b.matchDate));
    List<String> ids(DateTime d) => [for (final m in matchsDuProchainJour(liste, d)) m.id];
    expect(ids(jour(0, 1)), ['1']);
    expect(ids(jour(2, 1)), ['3']);
    expect(ids(jour(5, 1)), ['1']);
    expect([for (final m in prochainsPronostics(liste, jour(3))) m.id], isEmpty, reason: 'le jour même n\'est pas « prochain »');
  });

  for (final echelle in [1.0, 1.8]) {
    testWidgets('tient à 320 px, texte ${(echelle * 100).round()} %', (t) async {
      final longs = {'home_team': 'Borussia Mönchengladbach', 'away_team': 'Real Sociedad de Fútbol'};
      for (final matchs in [
        [{...match('1', jour(1)), ...longs}, {...match('2', jour(1), prono: 'premium'), ...longs}],
        [{...match('1', tantot()), ...longs}, {...match('2', jour(1), prono: 'premium'), ...longs}],
      ]) {
        final r = await mesurerEcran(t, ecran: const PronosticsPage(), theme: AppTheme.light, echelle: echelle, largeur: 320,
          surcharges: [dioProvider.overrideWithValue(Dio()..httpClientAdapter = _Serveur(matchs))]);
        expect(r.debordements, isEmpty);
        expect(r.autres, isEmpty);
      }
    });
  }
}
