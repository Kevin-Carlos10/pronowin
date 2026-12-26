import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pronowin/core/config/distribution_channel.dart';
import 'package:pronowin/core/network/dio_client.dart';
import 'package:pronowin/core/theme/app_theme.dart';
import 'package:pronowin/features/abonnement/data/iap_service.dart';
import 'package:pronowin/features/abonnement/data/paiement_a_reprendre.dart';
import 'package:pronowin/features/abonnement/presentation/pages/activer_premium_page.dart';
import 'package:pronowin/features/abonnement/presentation/providers/iap_provider.dart';
import 'package:pronowin/features/abonnement/presentation/providers/subscription_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'aides/banc_ecran.dart';

/// Reprendre un paiement laissé en plan (25 décembre 2026).
///
/// Treize membres sur dix-sept repartaient de la page de paiement sans choisir
/// de moyen, et l'écran cachait le bouton « Payer » pendant dix minutes.
class _Serveur implements HttpClientAdapter {
  final requetes = <String>[];
  String statut = 'pending';
  bool inconnu = false;
  bool coupe = false;
  int _n = 0;

  /// Les questions posées sur un paiement, sans les autres lectures de la page
  /// (la liste des opérateurs n'en est pas une).
  Iterable<String> get paiements =>
      requetes.where((r) => r.contains('geniuspay') && !r.endsWith('/moyens'));
  int get ouvertures => requetes.where((r) => r.startsWith('POST')).length;

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? s, Future<void>? a) async {
    requetes.add('${o.method} ${o.path}');
    if (coupe) throw DioException.connectionError(requestOptions: o, reason: 'réseau coupé');
    Map<String, dynamic>? corps;
    if (o.method == 'POST' && o.path == '/subscriptions/geniuspay') {
      _n++;
      final annuel = (o.data as Map)['plan'] == 'premium_annual';
      corps = {'id': 'p$_n', 'reference': 'MTX-$_n', 'montant': annuel ? 54000 : 6000,
        'plan': (o.data as Map)['plan'], 'checkout_url': 'https://pay.genius.ci/checkout/MTX-$_n'};
    } else if (o.path.startsWith('/subscriptions/geniuspay/') && !inconnu) {
      corps = {'id': o.path.split('/').last, 'statut': statut, 'premium_active': statut == 'completed',
        'expire_le': statut == 'completed' ? '2027-01-25T10:00:00.000Z' : null};
    }
    return ResponseBody.fromString(jsonEncode(corps ?? {'message': 'hors sujet'}), corps == null ? 404 : 200,
        headers: {Headers.contentTypeHeader: [Headers.jsonContentType]});
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  late List<String> pages;
  late bool navigateur;

  // La vraie police : avec celle de test, un débordement ne se mesure pas.
  setUpAll(() async => preparerBanc());

  setUp(() {
    pages = [];
    navigateur = true;
    SharedPreferences.setMockInitialValues({});
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(
      const MethodChannel('plugins.flutter.io/url_launcher'), (appel) async {
        if (appel.method == 'launch' && navigateur) pages.add((appel.arguments as Map)['url'] as String);
        return navigateur;
      });
  });
  tearDown(() => debugDefaultTargetPlatformOverride = null);

  Future<void> garder({Duration age = const Duration(hours: 2), String plan = 'premium_annual'}) async {
    await PaiementAReprendre(
      id: 'ancien', lien: Uri.parse('https://pay.genius.ci/checkout/ANCIEN'), plan: plan,
      montant: plan == 'premium_annual' ? 54000 : 6000, ouvertLe: DateTime.now().subtract(age)).garder();
  }

  Future<bool> garde() async =>
      (await SharedPreferences.getInstance()).getString('paiement_a_reprendre') != null;

  Future<void> patienter(WidgetTester t) async {
    for (var i = 0; i < 4; i++) {
      await t.pump(const Duration(milliseconds: 200));
      t.takeException(); // filet « profil incomplet » : Firebase absent
    }
  }

  Future<void> monter(WidgetTester t, _Serveur serveur,
      {Size taille = const Size(450, 1200), double echelle = 1, bool store = false,
       TargetPlatform plateforme = TargetPlatform.android}) async {
    debugDefaultTargetPlatformOverride = plateforme;
    t.view.physicalSize = taille * 2;
    t.view.devicePixelRatio = 2;
    t.platformDispatcher.textScaleFactorTestValue = echelle;
    addTearDown(t.view.reset);
    addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
    await t.pumpWidget(ProviderScope(
      overrides: [
        currentSubscriptionProvider.overrideWith((ref) async => <String, dynamic>{
          'plan': 'free', 'paiement_geniuspay': true, 'promo_code': 'CODE77',
          'premium_price_monthly_usd': 10, 'premium_price_annual_usd': 90,
          'premium_price_monthly_fcfa': 6000, 'premium_price_annual_fcfa': 54000,
        }),
        isStoreBuildProvider.overrideWithValue(store),
        compteConnecte(),
        iapReadyProvider.overrideWith((ref) async => true),
        iapProductsProvider.overrideWithValue(const []),
        iapServiceProvider.overrideWithValue(IapService(Dio())),
        submitProofProvider.overrideWith((ref) => SubmitProofNotifier(Dio())),
        dioProvider.overrideWithValue(Dio()..httpClientAdapter = serveur),
      ],
      child: MaterialApp(theme: AppTheme.dark, home: const ActiverPremiumPage()),
    ));
    await t.pump();
    t.takeException();
    await patienter(t);
  }

  Future<void> fin(WidgetTester t) async {
    await t.pumpWidget(const SizedBox.shrink());
    await t.pump(const Duration(seconds: 6));
    debugDefaultTargetPlatformOverride = null;
  }

  /// Quitte l'application pour la page de paiement, puis y revient.
  Future<void> allerRetour(WidgetTester t) async {
    for (final e in const [AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused,
        AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed]) {
      t.binding.handleAppLifecycleStateChanged(e);
    }
    await patienter(t);
  }

  Future<void> payer(WidgetTester t) async {
    await t.tap(find.text('Passer au mensuel'));
    await patienter(t);
    await t.tap(find.textContaining('Payer 6'));
    await patienter(t);
  }

  Future<void> toucher(WidgetTester t, String cle) async {
    await t.ensureVisible(find.byKey(Key(cle)));
    await t.pump();
    await t.tap(find.byKey(Key(cle)));
    await patienter(t);
  }

  testWidgets('revenu sans payer : le bouton rouvre le même paiement, sans en créer un autre', (t) async {
    final serveur = _Serveur();
    await monter(t, serveur);
    await payer(t);
    expect(find.text('En attente de la confirmation du paiement…'), findsOneWidget);
    expect(find.byKey(const Key('reprendre-paiement')), findsOneWidget);

    await allerRetour(t);
    expect(find.text('Ton paiement n\'est pas terminé'), findsOneWidget);
    expect(find.textContaining('Premium mensuel · 6'), findsOneWidget);

    await toucher(t, 'reprendre-paiement');
    expect(pages, ['https://pay.genius.ci/checkout/MTX-1', 'https://pay.genius.ci/checkout/MTX-1']);
    expect(serveur.ouvertures, 1);
    await fin(t);
  });

  testWidgets('un moyen choisi : on attend l\'opérateur, sans dire que rien n\'est payé', (t) async {
    final serveur = _Serveur();
    await monter(t, serveur);
    await payer(t);
    serveur.statut = 'processing';
    await allerRetour(t);
    expect(find.text('Ton paiement n\'est pas terminé'), findsNothing);
    expect(find.text('En attente de la confirmation du paiement…'), findsOneWidget);

    // Un nouveau paiement s'ajouterait au premier : on prévient.
    await toucher(t, 'nouveau-paiement');
    expect(find.text('Faire un nouveau paiement ?'), findsOneWidget);
    await t.tap(find.text('Patienter'));
    await patienter(t);
    expect(find.byKey(const Key('paiement-a-reprendre')), findsOneWidget);
    await toucher(t, 'nouveau-paiement');
    await toucher(t, 'confirmer-nouveau-paiement');
    expect(find.byKey(const Key('paiement-a-reprendre')), findsNothing);
    expect(find.textContaining('Payer 6'), findsOneWidget);
    expect(await garde(), isFalse);
    await fin(t);
  });

  testWidgets('payé au retour : le Premium est confirmé et plus rien n\'est à reprendre', (t) async {
    final serveur = _Serveur();
    await monter(t, serveur);
    await payer(t);
    expect(await garde(), isTrue);
    serveur.statut = 'completed';
    await allerRetour(t);
    await patienter(t);
    expect(find.text('Premium activé !'), findsOneWidget);
    expect(await garde(), isFalse);
    await fin(t);
  });

  testWidgets('« vérifier maintenant » répond toujours', (t) async {
    final serveur = _Serveur();
    await monter(t, serveur);
    await payer(t);
    await allerRetour(t);
    await toucher(t, 'verifier-paiement');
    expect(find.text('Pas encore de confirmation. Cela peut prendre quelques minutes.'), findsOneWidget);
    await fin(t);
  });

  testWidgets('après dix minutes, le paiement reste à reprendre', (t) async {
    final serveur = _Serveur();
    await monter(t, serveur);
    await payer(t);
    for (var i = 0; i < 152; i++) {
      await t.pump(const Duration(seconds: 4));
    }
    final questions = serveur.requetes.length;
    await t.pump(const Duration(seconds: 40));
    expect(serveur.requetes.length, questions, reason: 'l\'écran a cessé d\'interroger');
    expect(find.text('Ton paiement n\'est pas terminé'), findsOneWidget);
    expect(find.byKey(const Key('reprendre-paiement')), findsOneWidget);
    await fin(t);
  });

  testWidgets('la page ne s\'ouvre pas : on garde le paiement pour réessayer', (t) async {
    final serveur = _Serveur();
    navigateur = false;
    await monter(t, serveur);
    await payer(t);
    expect(find.byKey(const Key('reprendre-paiement')), findsOneWidget);
    navigateur = true;
    await toucher(t, 'reprendre-paiement');
    expect(pages, ['https://pay.genius.ci/checkout/MTX-1']);
    expect(serveur.ouvertures, 1);
    await fin(t);
  });

  testWidgets('de retour plus tard, l\'offre propose d\'abord le paiement laissé en plan', (t) async {
    await garder();
    final serveur = _Serveur();
    await monter(t, serveur);
    expect(find.text('Ton paiement n\'est pas terminé'), findsOneWidget);
    expect(find.textContaining(RegExp(r'Premium annuel · 54\D?000 FCFA')), findsOneWidget);
    await toucher(t, 'reprendre-paiement');
    expect(pages, ['https://pay.genius.ci/checkout/ANCIEN']);
    expect(serveur.ouvertures, 0);
    await fin(t);
  });

  testWidgets('un lien de plus de 24 heures n\'est plus proposé', (t) async {
    await garder(age: const Duration(hours: 24));
    final serveur = _Serveur();
    await monter(t, serveur);
    expect(find.byKey(const Key('paiement-a-reprendre')), findsNothing);
    expect(serveur.paiements, isEmpty);
    expect(await garde(), isFalse);
    await fin(t);
  });

  for (final (nom, statut, inconnu) in [
    ('expiré', 'expired', false), ('déjà payé', 'completed', false), ('d\'un autre compte', 'pending', true),
  ]) {
    testWidgets('un paiement $nom n\'est pas proposé, et il est oublié', (t) async {
      await garder();
      final serveur = _Serveur()..statut = statut..inconnu = inconnu;
      await monter(t, serveur);
      expect(find.byKey(const Key('paiement-a-reprendre')), findsNothing);
      expect(await garde(), isFalse);
      await fin(t);
    });
  }

  testWidgets('sans réseau, rien ne s\'affiche mais le paiement est gardé', (t) async {
    await garder();
    final serveur = _Serveur()..coupe = true;
    await monter(t, serveur);
    expect(find.byKey(const Key('paiement-a-reprendre')), findsNothing);
    expect(await garde(), isTrue);
    await fin(t);
  });

  testWidgets('iPhone : jamais de paiement hors App Store', (t) async {
    await garder();
    final serveur = _Serveur();
    await monter(t, serveur, store: true, plateforme: TargetPlatform.iOS);
    expect(find.byKey(const Key('paiement-a-reprendre')), findsNothing);
    expect(serveur.paiements, isEmpty);
    await fin(t);
  });

  testWidgets('petit écran, texte agrandi : rien ne déborde sur la page', (t) async {
    await garder();
    final debordements = <String>[];
    final avant = FlutterError.onError;
    FlutterError.onError = (d) {
      if (d.exceptionAsString().contains('overflowed')) debordements.add(d.toString());
    };
    await monter(t, _Serveur(), taille: const Size(320, 640), echelle: 1.8);
    for (var i = 0; i < 14; i++) {
      await t.drag(find.byType(ListView).first, const Offset(0, -300));
      await t.pump(const Duration(milliseconds: 300));
    }
    FlutterError.onError = avant;
    expect(debordements, isEmpty);
    await fin(t);
  });
}
