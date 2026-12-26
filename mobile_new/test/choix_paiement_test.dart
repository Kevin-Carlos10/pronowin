import 'dart:convert';

import 'package:country_picker/country_picker.dart';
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
import 'package:pronowin/features/abonnement/presentation/pages/activer_premium_page.dart';
import 'package:pronowin/features/abonnement/presentation/providers/iap_provider.dart';
import 'package:pronowin/features/abonnement/presentation/providers/subscription_provider.dart';
import 'package:pronowin/shared/widgets/country_pill_selector.dart';
import 'package:pronowin/shared/widgets/pw_button.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'aides/banc_ecran.dart';

/// Choisir son pays et son opérateur avant de payer (26 décembre 2026).
///
/// L'écran ne propose que ce que le serveur sait ouvrir, dit tout de suite
/// quand rien n'est proposé dans un pays, et n'empêche jamais de payer quand
/// la liste ne vient pas.
class _Serveur implements HttpClientAdapter {
  final requetes = <String>[];
  Map<String, dynamic>? demande;
  bool sansListe = false;
  bool repli = false;
  bool surTelephone = false;

  static const _pays = [
    {'pays': 'BF', 'indicatif': '226', 'longueurs': [8], 'moyens': [
      {'code': 'orange_money', 'nom': 'Orange Money'}, {'code': 'moov_money', 'nom': 'Moov Money'}]},
    {'pays': 'CM', 'indicatif': '237', 'longueurs': [9], 'moyens': [
      {'code': 'mtn_money', 'nom': 'MTN Mobile Money'}, {'code': 'orange_money', 'nom': 'Orange Money'}]},
    {'pays': 'BJ', 'indicatif': '229', 'longueurs': [8, 10], 'moyens': [
      {'code': 'mtn_money', 'nom': 'MTN Mobile Money'}, {'code': 'moov_money', 'nom': 'Moov Money'}]},
    {'pays': 'ML', 'indicatif': '223', 'longueurs': [8], 'moyens': [
      {'code': 'orange_money', 'nom': 'Orange Money'}]},
  ];

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? s, Future<void>? a) async {
    requetes.add('${o.method} ${o.path}');
    Object? corps;
    if (o.path == '/subscriptions/geniuspay/moyens') {
      if (!sansListe) corps = {'pays': _pays};
    } else if (o.method == 'POST' && o.path == '/subscriptions/geniuspay') {
      demande = Map<String, dynamic>.from(o.data as Map);
      corps = {'id': 'p1', 'reference': 'MTX-1', 'montant': 6000, 'plan': 'premium_monthly', 'repli': repli,
        'checkout_url': surTelephone ? null : 'https://operateur.example/payer'};
    } else if (o.path == '/subscriptions/geniuspay/p1') {
      corps = {'id': 'p1', 'statut': 'pending', 'premium_active': false};
    }
    return ResponseBody.fromString(jsonEncode(corps ?? {'message': 'hors sujet'}), corps == null ? 404 : 200,
        headers: {Headers.contentTypeHeader: [Headers.jsonContentType]});
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  late List<String> pages;

  setUpAll(() async => preparerBanc());
  setUp(() {
    pages = [];
    SharedPreferences.setMockInitialValues({});
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(
      const MethodChannel('plugins.flutter.io/url_launcher'), (appel) async {
        if (appel.method == 'launch') pages.add((appel.arguments as Map)['url'] as String);
        return true;
      });
  });
  tearDown(() => debugDefaultTargetPlatformOverride = null);

  Future<void> patienter(WidgetTester t) async {
    for (var i = 0; i < 4; i++) {
      await t.pump(const Duration(milliseconds: 200));
    }
  }

  Future<void> monter(WidgetTester t, _Serveur serveur,
      {Size taille = const Size(400, 1200), double echelle = 1, bool store = false, ThemeData? theme, String? renouveler,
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
        iapReadyProvider.overrideWith((ref) async => true),
        iapProductsProvider.overrideWithValue(const []),
        iapServiceProvider.overrideWithValue(IapService(Dio())),
        submitProofProvider.overrideWith((ref) => SubmitProofNotifier(Dio())),
        compteConnecte(), // +226 70 00 00 00
        dioProvider.overrideWithValue(Dio()..httpClientAdapter = serveur),
      ],
      child: MaterialApp(theme: theme ?? AppTheme.dark, home: ActiverPremiumPage(renouveler: renouveler)),
    ));
    await patienter(t);
  }

  Future<void> versPaiement(WidgetTester t) async {
    await t.ensureVisible(find.text('Passer au mensuel'));
    await t.pump();
    await t.tap(find.text('Passer au mensuel'));
    await patienter(t);
  }

  Future<void> fin(WidgetTester t) async {
    await t.pumpWidget(const SizedBox.shrink());
    await t.pump(const Duration(seconds: 6));
    debugDefaultTargetPlatformOverride = null;
  }

  Future<void> toucher(WidgetTester t, String cle) async {
    await t.ensureVisible(find.byKey(Key(cle)));
    await t.pump();
    await t.tap(find.byKey(Key(cle)));
    await patienter(t);
  }

  Future<void> choisirPays(WidgetTester t, String code) async {
    t.widget<CountryPillSelector>(find.byType(CountryPillSelector)).onSelect(CountryService().findByCode(code)!);
    await t.pump();
  }

  PwButton bouton(WidgetTester t) => t.widget<PwButton>(find.byKey(const Key('payer-geniuspay')));

  testWidgets('Burkina : le numéro du compte est là, l\'opérateur se choisit, puis on paie chez lui', (t) async {
    final serveur = _Serveur();
    await monter(t, serveur);
    await versPaiement(t);
    expect(find.text('+226'), findsOneWidget);
    expect(find.text('70000000'), findsOneWidget);
    expect(find.text('Orange Money'), findsOneWidget);
    expect(find.text('Moov Money'), findsOneWidget);
    expect(find.text('MTN Mobile Money'), findsNothing);

    // Rien n'est choisi d'office quand il y a deux opérateurs.
    expect(bouton(t).label, 'Choisis ton opérateur');
    expect(bouton(t).onPressed, isNull);

    await toucher(t, 'operateur-moov_money');
    expect(find.textContaining('Payer 6'), findsOneWidget);
    await toucher(t, 'payer-geniuspay');
    expect(serveur.demande, {'plan': 'premium_monthly', 'pays': 'BF', 'telephone': '+22670000000', 'moyen': 'moov_money'});
    expect(pages, ['https://operateur.example/payer']);
    expect(find.byKey(const Key('paiement-a-reprendre')), findsOneWidget);
    await fin(t);
  });

  testWidgets('changer de pays change les opérateurs et oublie le choix', (t) async {
    final serveur = _Serveur();
    await monter(t, serveur);
    await versPaiement(t);
    await toucher(t, 'operateur-orange_money');
    await choisirPays(t, 'CM');
    expect(find.text('MTN Mobile Money'), findsOneWidget);
    expect(find.text('Moov Money'), findsNothing);
    expect(bouton(t).onPressed, isNull);

    // Le numéro du Burkina ne vaut rien au Cameroun : le champ est vide.
    expect(find.text('70000000'), findsNothing);
    await t.enterText(find.byKey(const Key('numero-qui-paie')), '67012345');
    await toucher(t, 'operateur-orange_money');
    await toucher(t, 'payer-geniuspay');
    expect(find.text('Un numéro de ce pays compte 9 chiffres, sans l\'indicatif.'), findsOneWidget);
    expect(serveur.demande, isNull);

    await t.enterText(find.byKey(const Key('numero-qui-paie')), '670123456');
    await t.pump();
    expect(find.byKey(const Key('erreur-numero')), findsNothing);
    await toucher(t, 'payer-geniuspay');
    expect(serveur.demande, containsPair('telephone', '+237670123456'));
    expect(serveur.demande, containsPair('pays', 'CM'));
    await fin(t);
  });

  testWidgets('de retour dans son pays, le numéro du compte revient', (t) async {
    await monter(t, _Serveur());
    await versPaiement(t);
    await choisirPays(t, 'SN');
    expect(find.text('70000000'), findsNothing);
    await choisirPays(t, 'BF');
    expect(find.text('70000000'), findsOneWidget);
    await fin(t);
  });

  testWidgets('deux longueurs possibles au Bénin : la phrase le dit', (t) async {
    await monter(t, _Serveur());
    await versPaiement(t);
    await choisirPays(t, 'BJ');
    await t.enterText(find.byKey(const Key('numero-qui-paie')), '97000');
    await toucher(t, 'operateur-mtn_money');
    await toucher(t, 'payer-geniuspay');
    expect(find.text('Un numéro de ce pays compte 8 ou 10 chiffres, sans l\'indicatif.'), findsOneWidget);
    await fin(t);
  });

  testWidgets('un seul opérateur dans le pays : il est déjà choisi', (t) async {
    final serveur = _Serveur();
    await monter(t, serveur);
    await versPaiement(t);
    await choisirPays(t, 'ML');
    expect(bouton(t).onPressed, isNotNull);
    await t.enterText(find.byKey(const Key('numero-qui-paie')), '70123456');
    await toucher(t, 'payer-geniuspay');
    expect(serveur.demande, containsPair('moyen', 'orange_money'));
    await fin(t);
  });

  testWidgets('aucun opérateur dans le pays : c\'est dit avant de payer', (t) async {
    final serveur = _Serveur();
    await monter(t, serveur);
    await versPaiement(t);
    await choisirPays(t, 'NG');
    expect(find.byKey(const Key('pas-d-operateur')), findsOneWidget);
    expect(find.textContaining('Nigeria'), findsOneWidget);
    expect(bouton(t).label, 'Voir la page de paiement');
    await toucher(t, 'payer-geniuspay');
    expect(serveur.demande, containsPair('pays', 'NG'));
    expect(serveur.demande, isNot(contains('moyen')));
    expect(pages, hasLength(1));
    await fin(t);
  });

  testWidgets('opérateur refusé : on prévient, puis la page GeniusPay s\'ouvre', (t) async {
    final serveur = _Serveur()..repli = true;
    await monter(t, serveur);
    await versPaiement(t);
    await toucher(t, 'operateur-orange_money');
    await toucher(t, 'payer-geniuspay');
    expect(find.text('Orange Money n\'est pas disponible'), findsOneWidget);
    expect(pages, isEmpty);
    await toucher(t, 'continuer-geniuspay');
    expect(pages, hasLength(1));
    await fin(t);
  });

  testWidgets('demande envoyée sur le téléphone : rien à ouvrir, rien à reprendre', (t) async {
    final serveur = _Serveur()..surTelephone = true;
    await monter(t, serveur);
    await versPaiement(t);
    await toucher(t, 'operateur-orange_money');
    await toucher(t, 'payer-geniuspay');
    expect(pages, isEmpty);
    expect(find.textContaining('Une demande de paiement arrive sur ton téléphone'), findsOneWidget);
    expect(find.byKey(const Key('reprendre-paiement')), findsNothing);
    expect(find.byKey(const Key('verifier-paiement')), findsOneWidget);
    // Gardé sur le téléphone, même sans lien à rouvrir.
    expect((await SharedPreferences.getInstance()).getString('paiement_a_reprendre'), contains('"id":"p1"'));
    await t.pump(const Duration(seconds: 5));
    expect(serveur.requetes, contains('GET /subscriptions/geniuspay/p1'));
    await fin(t);
  });

  testWidgets('liste illisible : le bouton « Payer » reste, comme avant', (t) async {
    final serveur = _Serveur()..sansListe = true;
    await monter(t, serveur);
    await versPaiement(t);
    expect(find.byKey(const Key('numero-qui-paie')), findsNothing);
    expect(find.byKey(const Key('pas-d-operateur')), findsNothing);
    await toucher(t, 'payer-geniuspay');
    expect(serveur.demande, {'plan': 'premium_monthly'});
    expect(pages, hasLength(1));
    await fin(t);
  });

  testWidgets('iPhone : ni liste, ni opérateur, ni paiement hors App Store', (t) async {
    final serveur = _Serveur();
    await monter(t, serveur, store: true, plateforme: TargetPlatform.iOS);
    expect(serveur.requetes.where((r) => r.contains('geniuspay')), isEmpty);
    expect(find.textContaining('Mobile Money'), findsNothing);
    await fin(t);
  });

  for (final (nom, theme) in [('sombre', AppTheme.dark), ('clair', AppTheme.light)]) {
    testWidgets('petit écran, texte agrandi, thème $nom : rien ne déborde', (t) async {
      final debordements = <String>[];
      final avant = FlutterError.onError;
      FlutterError.onError = (d) {
        d.exceptionAsString().contains('overflowed')
            ? debordements.add(d.toString().split('\n').take(12).join('\n'))
            : avant?.call(d);
      };
      try {
        // Droit à l'étape de paiement, comme le rappel de renouvellement.
        await monter(t, _Serveur(), taille: const Size(320, 640), echelle: 1.8, theme: theme,
            renouveler: 'premium_monthly');
        for (final pays in ['CM', 'NG', 'BF']) {
          await choisirPays(t, pays);
          for (var i = 0; i < 3; i++) {
            await t.drag(find.byType(ListView).first, const Offset(0, -250));
            await t.pump(const Duration(milliseconds: 100));
          }
          await t.drag(find.byType(ListView).first, const Offset(0, 1500));
          await t.pump(const Duration(milliseconds: 300));
        }
      } finally {
        // Rendu avant toute assertion : sinon le banc entier reste détourné.
        FlutterError.onError = avant;
      }
      expect(find.byKey(const Key('choix-paiement')), findsOneWidget);
      expect(debordements, isEmpty);
      await fin(t);
    });
  }
}
