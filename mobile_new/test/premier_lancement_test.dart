import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:pronowin/core/router/app_router.dart' show onboardingDoneProvider;
import 'package:pronowin/core/services/analyse_usage.dart';
import 'package:pronowin/core/services/reglages_systeme.dart';
import 'package:pronowin/core/theme/app_theme.dart';
import 'package:pronowin/features/auth/presentation/providers/auth_provider.dart';
import 'package:pronowin/features/onboarding/data/equipes_proposees.dart';
import 'package:pronowin/features/onboarding/presentation/pages/premier_lancement_page.dart';
import 'package:pronowin/features/pronostics/presentation/providers/recherche_provider.dart';
import 'package:pronowin/l10n/app_strings.dart';
import 'package:pronowin/shared/providers/favoris_provider.dart';

import 'aides/banc_ecran.dart';

/// Le premier lancement (25 décembre 2026) : bienvenue, tes équipes, tes
/// alertes. Six écrans de texte menaient à un accueil identique pour tous.
void main() {
  setUpAll(() async => preparerBanc());

  late int demandes;
  late bool reponse;
  final mesures = <(String, Map<String, Object>)>[];
  final lireEtat = ReglagesSysteme.lireEtat;
  final demander = ReglagesSysteme.demander;

  setUp(() {
    SharedPreferences.setMockInitialValues({});
    demandes = 0;
    reponse = true;
    mesures.clear();
    ReglagesSysteme.lireEtat = () async => EtatNotifications.aDemander;
    ReglagesSysteme.demander = () async { demandes++; return reponse; };
    AnalyseUsage.espion = (nom, p) => mesures.add((nom, p));
  });
  tearDown(() {
    ReglagesSysteme.lireEtat = lireEtat;
    ReglagesSysteme.demander = demander;
    AnalyseUsage.espion = null;
  });

  Future<ProviderContainer> monter(WidgetTester t, {bool connecte = false, List<Override> plus = const []}) async {
    t.view.physicalSize = const Size(720, 1600);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    await t.pumpWidget(ProviderScope(
      overrides: [
        ...donneesCommunes(favoris: FavorisNotifier.new),
        if (!connecte) authProvider.overrideWith(_Invite.new),
        ...plus,
      ],
      child: MaterialApp.router(theme: AppTheme.dark, routerConfig: GoRouter(routes: [
        GoRoute(path: '/', builder: (_, _) => const PremierLancementPage()),
        GoRoute(path: '/home', builder: (_, _) => const Scaffold(body: Text('ACCUEIL'))),
        GoRoute(path: '/auth/email', builder: (_, s) => Scaffold(
          appBar: AppBar(), body: Text('CONNEXION ${s.uri.queryParameters['from']}'))),
      ])),
    ));
    await t.pumpAndSettle();
    return ProviderScope.containerOf(t.element(find.byType(PremierLancementPage)));
  }

  final suite = find.byKey(const Key('premier-lancement-suite'));
  final passer = find.byKey(const Key('premier-lancement-passer'));
  Future<void> appuyer(WidgetTester t, Finder f) async { await t.tap(f); await t.pumpAndSettle(); }
  Finder equipe(int id) => find.byKey(Key('choix-equipe-$id'));

  testWidgets('deux équipes, les alertes, puis le compte par-dessus l\'accueil', (t) async {
    final c = await monter(t);
    await appuyer(t, suite);
    expect(find.text('Quelles équipes suis-tu ?'), findsOneWidget);
    // Rien de choisi : le bouton le dit, et ne mène nulle part.
    expect(t.widget<ElevatedButton>(suite).onPressed, isNull);
    await appuyer(t, equipe(541));
    expect(find.text('Suivre cette équipe'), findsOneWidget);
    await appuyer(t, equipe(1502));
    await appuyer(t, equipe(42));
    await appuyer(t, equipe(42)); // un second appui retire
    expect(find.text('Suivre ces 2 équipes'), findsOneWidget);
    await appuyer(t, suite);

    expect(find.byKey(const Key('alertes-equipes')), findsOneWidget);
    // La promesse dit ce qui demande un compte.
    expect(find.text('Avec un compte gratuit, à créer juste après.'), findsOneWidget);
    expect(demandes, 0, reason: 'la question du téléphone attend « Activer les alertes »');
    await appuyer(t, suite);

    expect(demandes, 1);
    expect(find.text('CONNEXION /home'), findsOneWidget);
    expect(c.read(onboardingDoneProvider), isTrue);
    expect((await SharedPreferences.getInstance()).getBool('onboarding_done'), isTrue);
    // La croix de l'écran de connexion ramène à l'accueil.
    await appuyer(t, find.byType(BackButton));
    expect(find.text('ACCUEIL'), findsOneWidget);
    expect(c.read(favorisProvider).value!.equipes.map((e) => e.id), [541, 1502]);
    expect(mesures.map((m) => m.$1), ['equipes_choisies', 'alertes_premier_lancement']);
    expect(mesures.first.$2, {'nombre': 2});
  });

  testWidgets('notifications refusées : l\'accueil, sans demander un compte pour rien', (t) async {
    reponse = false;
    await monter(t);
    await appuyer(t, suite);
    await appuyer(t, equipe(541));
    await appuyer(t, suite);
    await appuyer(t, suite);
    expect(demandes, 1);
    expect(find.text('ACCUEIL'), findsOneWidget);
  });

  testWidgets('« Passer » les équipes : seuls les pronostics sont promis, aucun compte demandé', (t) async {
    final c = await monter(t);
    await appuyer(t, suite);
    await appuyer(t, equipe(541));
    await appuyer(t, passer);
    expect(find.byKey(const Key('alertes-equipes')), findsNothing);
    expect(find.text('Les nouveaux pronostics et leurs résultats'), findsOneWidget);
    await appuyer(t, suite);
    expect(find.text('ACCUEIL'), findsOneWidget);
    expect(c.read(favorisProvider).value!.equipes, isEmpty);
  });

  testWidgets('« Plus tard » : ni question du téléphone, ni compte ; l\'accueil ne la repose pas aussitôt', (t) async {
    await monter(t);
    await appuyer(t, suite);
    await appuyer(t, equipe(541));
    await appuyer(t, suite);
    await appuyer(t, passer);
    expect(demandes, 0);
    expect(find.text('ACCUEIL'), findsOneWidget);
    expect((await SharedPreferences.getInstance()).getKeys(), contains(startsWith('notif')));
  });

  testWidgets('déjà autorisées (Android 12 et moins) : le compte est proposé, pas la question', (t) async {
    ReglagesSysteme.lireEtat = () async => EtatNotifications.autorisees;
    await monter(t);
    await appuyer(t, suite);
    await appuyer(t, equipe(541));
    await appuyer(t, suite);
    expect(find.text('Créer mon compte gratuit'), findsOneWidget);
    await appuyer(t, suite);
    expect(demandes, 0);
    expect(find.text('CONNEXION /home'), findsOneWidget);
  });

  testWidgets('déjà autorisées et déjà un compte : l\'accueil directement', (t) async {
    ReglagesSysteme.lireEtat = () async => EtatNotifications.autorisees;
    await monter(t, connecte: true);
    await appuyer(t, suite);
    await appuyer(t, equipe(541));
    await appuyer(t, suite);
    expect(find.text('ACCUEIL'), findsOneWidget);
  });

  testWidgets('une équipe trouvée par la recherche se choisit et reste en tête de la grille', (t) async {
    await monter(t, plus: [
      rechercheEquipesJoueursProvider.overrideWith((ref, terme) async => ResultatsRecherche(
        equipes: [if (terme == 'asec') const EquipeTrouvee(id: 9001, nom: 'ASEC Mimosas')])),
    ]);
    await appuyer(t, suite);
    final champ = find.byKey(const Key('premier-lancement-recherche'));
    await t.enterText(champ, 'zzzz');
    await t.pumpAndSettle();
    expect(find.byKey(const Key('premier-lancement-aucune')), findsOneWidget);
    await t.enterText(champ, 'asec');
    await t.pumpAndSettle();
    await appuyer(t, equipe(9001));
    await t.enterText(champ, '');
    await t.pumpAndSettle();
    expect(equipe(9001), findsOneWidget);
    expect(t.getTopLeft(equipe(9001)).dy, lessThanOrEqualTo(t.getTopLeft(equipe(1502)).dy));
    expect(find.text('Suivre cette équipe'), findsOneWidget);
  });

  testWidgets('le retour du téléphone recule d\'une étape, le choix reste', (t) async {
    await monter(t);
    await appuyer(t, suite);
    await appuyer(t, equipe(541));
    await appuyer(t, suite);
    await t.binding.handlePopRoute();
    await t.pumpAndSettle();
    expect(find.text('Suivre cette équipe'), findsOneWidget);
    await appuyer(t, find.byKey(const Key('premier-lancement-retour')));
    expect(find.text('Commencer'), findsOneWidget);
  });

  // ─── Rien ne déborde, texte agrandi compris ───────────────────────────────
  for (final (nom, theme) in [('sombre', AppTheme.dark), ('clair', AppTheme.light)]) {
    for (final echelle in [1.0, 1.6, 2.0]) {
      testWidgets('les trois écrans tiennent : $nom, texte × $echelle', (t) async {
        for (var etape = 0; etape < 3; etape++) {
          final r = await mesurerEcran(t, theme: theme, echelle: echelle,
            ecran: _Ouvert(etape: etape),
            // L'étape voulue est bien à l'écran.
            verifier: () => expect(find.text(const ['Commencer', 'Quelles équipes suis-tu ?', 'Ne rate rien'][etape]), findsOneWidget),
            surcharges: [authProvider.overrideWith(_Invite.new), favorisProvider.overrideWith(FavorisNotifier.new)]);
          expect(r.debordements, isEmpty, reason: 'étape $etape');
          expect(r.autres, isEmpty, reason: 'étape $etape');
        }
      });
    }
  }

  // ─── Les promesses et la liste ────────────────────────────────────────────
  test('ni communauté, ni « tous les pronostics » : rien que le gratuit n\'ait', () {
    final code = File('lib/features/onboarding/presentation/pages/premier_lancement_page.dart').readAsLinesSync()
        .where((l) => !l.trimLeft().startsWith('//')).join('\n').toLowerCase();
    expect(code, isNot(contains('communaut')));
    expect(code, isNot(contains('tous les pronostics')));
  });

  test('la liste : le Burkina d\'abord, aucun doublon, l\'écusson de chaque équipe', () {
    AppStrings.setCurrentLanguage('fr');
    final e = equipesProposees();
    expect(e.first.id, 1502);
    expect(e.map((x) => x.id).toSet(), hasLength(e.length));
    expect(e.every((x) => x.logo == 'https://media.api-sports.io/football/teams/${x.id}.png'), isTrue);
    expect(e.singleWhere((x) => x.id == 1501).nom, "Côte d'Ivoire");
  });
}

/// Un visiteur sans compte.
class _Invite extends AuthNotifier {
  _Invite(Ref ref)
      : super(ref.watch(sendOtpUseCaseProvider), ref.watch(verifyOtpUseCaseProvider), ref.watch(authRepositoryProvider)) {
    state = AuthInitial();
  }
}

/// La page amenée à une étape, pour la mesurer.
class _Ouvert extends StatefulWidget {
  final int etape;
  const _Ouvert({required this.etape});
  @override
  State<_Ouvert> createState() => _OuvertState();
}

class _OuvertState extends State<_Ouvert> {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      for (var i = 0; i < widget.etape; i++) {
        if (i == 1) _toucher(const Key('choix-equipe-1502'));
        await Future<void>.delayed(const Duration(milliseconds: 60));
        _toucher(const Key('premier-lancement-suite'));
        await Future<void>.delayed(const Duration(milliseconds: 240));
      }
    });
  }

  void _toucher(Key cle) {
    void visiter(Element e) {
      final w = e.widget;
      if (w.key == cle) {
        if (w is InkWell) w.onTap?.call();
        if (w is ElevatedButton) w.onPressed?.call();
        return;
      }
      e.visitChildren(visiter);
    }
    if (mounted) (context as Element).visitChildren(visiter);
  }

  @override
  Widget build(BuildContext context) => const PremierLancementPage();
}
