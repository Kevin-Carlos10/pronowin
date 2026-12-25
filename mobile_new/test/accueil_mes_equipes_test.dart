import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:pronowin/core/theme/app_theme.dart';
import 'package:pronowin/features/accueil/presentation/pages/accueil_page.dart';
import 'package:pronowin/features/auth/presentation/providers/auth_provider.dart';
import 'package:pronowin/features/pronostics/domain/entities/match_entity.dart';
import 'package:pronowin/features/pronostics/presentation/providers/pronostics_provider.dart';
import 'package:pronowin/l10n/app_strings.dart';
import 'package:pronowin/shared/providers/favoris_provider.dart';

import 'aides/banc_ecran.dart';

/// Les matchs des équipes choisies au premier lancement, en tête de l'accueil
/// (25 décembre 2026).
void main() {
  setUpAll(() async => preparerBanc());

  const real = EquipeSuivie(id: 541, nom: 'Real Madrid', logo: 'https://media.api-sports.io/football/teams/541.png');
  const coteDIvoire = EquipeSuivie(id: 1501, nom: "Côte d'Ivoire", logo: 'https://media.api-sports.io/football/teams/1501.png');

  MatchEntity match(String id, String dom, int idDom, String ext, int idExt, Duration dans) => MatchEntity(
    id: id, league: 'La Liga', leagueCountry: 'PD', homeTeam: dom, awayTeam: ext,
    homeTeamLogo: 'https://media.api-sports.io/football/teams/$idDom.png',
    awayTeamLogo: 'https://media.api-sports.io/football/teams/$idExt.png',
    matchDate: DateTime.now().add(dans), status: MatchStatus.upcoming,
    predictionType: PredictionType.win1, predictionLabel: '', oddsRecommended: 0, oddsHome: 0, oddsDraw: 0, oddsAway: 0,
    confidenceScore: 0, isPremium: false, homeFormPoints: 0, awayFormPoints: 0, hasPronostic: false);

  final termes = <String>[];
  Future<void> monter(WidgetTester t, {required List<EquipeSuivie> equipes, List<MatchEntity> matchs = const [], bool invite = false,
      void Function(String)? ouvert, bool enPanne = false}) async {
    SharedPreferences.setMockInitialValues({'pseudo_nudge_dismissed': true});
    termes.clear();
    t.view.physicalSize = const Size(780, 3600);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    await t.pumpWidget(ProviderScope(
      overrides: [
        ...donneesCommunes(favoris: () => _Suivies(equipes)),
        if (invite) authProvider.overrideWith(_Invite.new),
        rechercheMatchsProvider.overrideWith((ref, terme) async {
          termes.add(terme);
          if (enPanne) throw Exception('hors ligne');
          return matchs;
        }),
      ],
      child: MaterialApp.router(
        theme: AppTheme.dark, locale: const Locale('fr'), supportedLocales: AppStrings.supportedLocales,
        localizationsDelegates: const [AppStrings.delegate, GlobalMaterialLocalizations.delegate,
          GlobalWidgetsLocalizations.delegate, GlobalCupertinoLocalizations.delegate],
        routerConfig: GoRouter(routes: [
          GoRoute(path: '/', builder: (_, _) => const AccueilPage()),
          for (final p in ['/pronostics', '/auth/email'])
            GoRoute(path: p, builder: (_, s) { ouvert?.call('${s.uri}'); return const Scaffold(); }),
        ], errorBuilder: (_, _) => const Scaffold())),
    ));
    for (var i = 0; i < 25; i++) { await t.pump(const Duration(milliseconds: 100)); }
  }
  Future<void> demonter(WidgetTester t) async {
    await t.pumpWidget(const SizedBox.shrink());
    await t.pump(const Duration(minutes: 1));
  }
  final bloc = find.byKey(const Key('accueil-mes-equipes'));

  testWidgets('leurs prochains matchs, trois au plus, le plus proche d\'abord', (t) async {
    String? lien;
    await monter(t, equipes: [real], ouvert: (l) => lien = l, matchs: [
      for (var j = 5; j >= 1; j--) match('m$j', 'Real Madrid', 541, 'Adversaire $j', 900 + j, Duration(days: j)),
    ]);
    expect(bloc, findsOneWidget);
    for (final (nom, attendu) in [('Adversaire 1', findsOneWidget), ('Adversaire 3', findsOneWidget), ('Adversaire 4', findsNothing)]) {
      expect(find.descendant(of: bloc, matching: find.text(nom)), attendu);
    }
    expect(find.byKey(const Key('mes-equipes-compte')), findsNothing, reason: 'déjà un compte');
    await t.tap(find.descendant(of: bloc, matching: find.text('Voir tout')));
    await t.pump(const Duration(milliseconds: 400));
    expect(lien, '/pronostics?onglet=suivis');
    await demonter(t);
  });

  testWidgets('aucun match dans les jours qui viennent : le bloc le dit', (t) async {
    await monter(t, equipes: [real]);
    expect(find.byKey(const Key('mes-equipes-sans-match')), findsOneWidget);
    expect(find.text('Pas de match prévu dans les prochains jours.'), findsOneWidget);
    await demonter(t);
  });

  testWidgets('hors ligne : les écussons, sans affirmer qu\'il n\'y a pas de match', (t) async {
    await monter(t, equipes: [real], enPanne: true);
    expect(find.byKey(const Key('mes-equipes-sans-match')), findsOneWidget);
    expect(find.text('Pas de match prévu dans les prochains jours.'), findsNothing);
    await demonter(t);
  });

  testWidgets('sans compte : l\'invitation à en créer un pour les alertes', (t) async {
    String? lien;
    await monter(t, equipes: [real], invite: true, ouvert: (l) => lien = l,
      matchs: [match('m1', 'Real Madrid', 541, 'Sevilla', 536, const Duration(days: 1))]);
    await t.tap(find.byKey(const Key('mes-equipes-compte')));
    await t.pump(const Duration(milliseconds: 400));
    expect(lien, startsWith('/auth/email?from='));
    await demonter(t);
  });

  testWidgets('aucune équipe suivie : pas de bloc', (t) async {
    await monter(t, equipes: const []);
    expect(bloc, findsNothing);
    await demonter(t);
  });

  testWidgets('une sélection se cherche sous son nom d\'origine, celui du serveur', (t) async {
    await monter(t, equipes: [coteDIvoire]);
    expect(termes, contains('Ivory Coast'));
    expect(termes, isNot(contains("Côte d'Ivoire")));
    await demonter(t);
  });
}

class _Suivies extends FavorisNotifier {
  final List<EquipeSuivie> equipes;
  _Suivies(this.equipes);
  @override
  Future<EtatFavoris> build() async => EtatFavoris(equipes: equipes);
}

class _Invite extends AuthNotifier {
  _Invite(Ref ref)
      : super(ref.watch(sendOtpUseCaseProvider), ref.watch(verifyOtpUseCaseProvider), ref.watch(authRepositoryProvider)) {
    state = AuthInitial();
  }
}
