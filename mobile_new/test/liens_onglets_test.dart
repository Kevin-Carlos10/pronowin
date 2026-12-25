import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:pronowin/core/router/ecoute_liens.dart';
import 'package:pronowin/core/theme/app_theme.dart';
import 'package:pronowin/features/combines/combines_publies.dart';
import 'package:pronowin/features/combines/montantes.dart';
import 'package:pronowin/features/pronostics/domain/entities/match_entity.dart';
import 'package:pronowin/features/pronostics/presentation/pages/pronostics_page.dart';
import 'package:pronowin/features/pronostics/presentation/providers/pronostics_provider.dart';
import 'package:pronowin/l10n/app_strings.dart';
import 'package:pronowin/shared/providers/favoris_provider.dart';
import 'package:pronowin/shared/widgets/main_scaffold.dart';

import 'aides/banc_ecran.dart';

/// Un lien suivi deux fois de suite agit deux fois (25 décembre 2026) : après
/// un retour à l'accueil par la barre du bas, « Voir tout », la carte Combinés
/// ou une notification restaient sans effet.
class _Page extends StatefulWidget {
  final List<String> recus;
  const _Page(this.recus);
  @override
  State<_Page> createState() => _PageState();
}

class _PageState extends State<_Page> with EcouteLiens {
  @override
  void lienSuivi(Uri uri) => widget.recus.add('$uri');
  @override
  Widget build(BuildContext context) => const SizedBox();
}

void main() {
  setUpAll(() async => preparerBanc());

  testWidgets('chaque lien compte, même identique ; une relecture du routeur, non', (t) async {
    final recus = <String>[];
    final session = ValueNotifier(0);
    addTearDown(session.dispose);
    final routeur = GoRouter(initialLocation: '/a', refreshListenable: session, routes: [
      GoRoute(path: '/a', builder: (_, _) => _Page(recus)),
    ]);
    addTearDown(routeur.dispose);
    await t.pumpWidget(MaterialApp.router(routerConfig: routeur));
    expect(recus, isEmpty, reason: 'l\'ouverture n\'est pas un lien suivi');
    routeur.go('/a?x=1');
    await t.pumpAndSettle();
    routeur.go('/a?x=1');
    await t.pumpAndSettle();
    expect(recus, ['/a?x=1', '/a?x=1']);
    session.value++; // une connexion
    await t.pumpAndSettle();
    session.value++;
    await t.pumpAndSettle();
    expect(recus, hasLength(2));
  });

  const real = EquipeSuivie(id: 541, nom: 'Real Madrid', logo: 'https://media.api-sports.io/football/teams/541.png');

  testWidgets('accueil → Suivis → accueil par la barre → Suivis à nouveau', (t) async {
    SharedPreferences.setMockInitialValues({'pseudo_nudge_dismissed': true});
    t.view.physicalSize = const Size(780, 1688);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    final routeur = GoRouter(initialLocation: '/home', routes: [
      GoRoute(path: '/home', builder: (_, _) => const MainScaffold(initialIndex: 0)),
      GoRoute(path: '/pronostics', builder: (_, _) => const MainScaffold(initialIndex: 1)),
    ], errorBuilder: (_, _) => const Scaffold());
    addTearDown(routeur.dispose);
    await t.pumpWidget(ProviderScope(
      overrides: [
        ...donneesCommunes(favoris: () => _Suivies([real])),
        combinesPubliesProvider.overrideWith((ref) async => const []),
        montantesProvider.overrideWith((ref) async => const []),
        rechercheMatchsProvider.overrideWith((ref, terme) async => const <MatchEntity>[]),
        // Sans compte, le serveur refuse les matchs suivis.
        favorisMatchsProvider.overrideWith((ref) async {
          final o = RequestOptions(path: '/favorites');
          throw DioException(requestOptions: o, response: Response(requestOptions: o, statusCode: 401));
        }),
      ],
      child: MaterialApp.router(theme: AppTheme.dark, locale: const Locale('fr'),
        supportedLocales: AppStrings.supportedLocales,
        localizationsDelegates: const [AppStrings.delegate, GlobalMaterialLocalizations.delegate,
          GlobalWidgetsLocalizations.delegate, GlobalCupertinoLocalizations.delegate],
        routerConfig: routeur)));
    Future<void> poser() async { for (var i = 0; i < 15; i++) { await t.pump(const Duration(milliseconds: 100)); } }
    await poser();

    final suivis = find.byKey(const Key('vue-suivis-equipes'));
    routeur.go('/pronostics?onglet=suivis');
    await poser();
    // Les équipes choisies se lisent sans compte.
    expect(suivis.hitTestable(), findsOneWidget);
    expect(find.byKey(const Key('equipe-suivie-541')), findsOneWidget);
    expect(find.text('Connecte-toi pour suivre tes matchs'), findsNothing);

    await t.tap(find.byIcon(Icons.home_outlined));
    await poser();
    expect(suivis.hitTestable(), findsNothing, reason: 'retour à l\'accueil');
    expect(find.byType(PronosticsPage).hitTestable(), findsNothing);

    routeur.go('/pronostics?onglet=suivis');
    await poser();
    expect(suivis.hitTestable(), findsOneWidget, reason: 'le même lien, une seconde fois');

    await t.pumpWidget(const SizedBox.shrink());
    await t.pump(const Duration(minutes: 1));
  });
}

class _Suivies extends FavorisNotifier {
  final List<EquipeSuivie> equipes;
  _Suivies(this.equipes);
  @override
  Future<EtatFavoris> build() async => EtatFavoris(equipes: equipes);
}
