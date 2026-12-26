import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:pronowin/core/network/dio_client.dart';
import 'package:pronowin/features/auth/presentation/providers/auth_provider.dart';
import 'package:pronowin/shared/providers/favoris_provider.dart';

import 'aides/banc_ecran.dart';

/// Les équipes choisies avant d'avoir un compte (premier lancement, 25
/// décembre 2026) : gardées sur le téléphone, puis rattachées au compte.
class _Serveur implements HttpClientAdapter {
  Map<String, dynamic> suivis = {'ligues': <Object>[], 'equipes': <Object>[]};
  final appels = <String>[];
  bool enPanne = false;

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? s, Future<void>? a) async {
    appels.add('${o.method} ${o.path}');
    Object? corps;
    if (!enPanne) {
      if (o.path == '/favorites') corps = <Object>[];
      if (o.path == '/favorites/suivis') {
        if (o.method == 'PUT') suivis = {...suivis, ...Map<String, dynamic>.from(o.data as Map)};
        corps = suivis;
      }
    }
    return ResponseBody.fromString(jsonEncode(corps ?? {'message': 'absent'}), corps == null ? 503 : 200,
        headers: {Headers.contentTypeHeader: [Headers.jsonContentType]});
  }

  @override
  void close({bool force = false}) {}

  List<int> get equipes => [for (final e in suivis['equipes'] as List) (e as Map)['id'] as int];
}

class _Compte extends AuthNotifier {
  _Compte(Ref ref)
      : super(ref.watch(sendOtpUseCaseProvider), ref.watch(verifyOtpUseCaseProvider), ref.watch(authRepositoryProvider)) {
    state = AuthInitial();
  }
  void connecter() => state = AuthAuthenticated(utilisateurGratuit);
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(() async => preparerBanc());

  const real = EquipeSuivie(id: 541, nom: 'Real Madrid', logo: 'r.png');
  const burkina = EquipeSuivie(id: 1502, nom: 'Burkina Faso', logo: 'b.png');
  const arsenal = EquipeSuivie(id: 42, nom: 'Arsenal', logo: 'a.png');

  Future<ProviderContainer> conteneur(_Serveur serveur) async {
    final c = ProviderContainer(overrides: [
      ...donneesCommunes(favoris: FavorisNotifier.new),
      authProvider.overrideWith(_Compte.new),
      dioProvider.overrideWithValue(Dio()..httpClientAdapter = serveur),
    ]);
    addTearDown(c.dispose);
    c.listen(favorisProvider, (_, _) {});
    // Les réglages du téléphone finissent de se charger, comme au démarrage.
    await Future<void>.delayed(const Duration(milliseconds: 50));
    return c;
  }
  void connecter(ProviderContainer c) => (c.read(authProvider.notifier) as _Compte).connecter();
  Future<List<int>> suivies(ProviderContainer c) async =>
      [for (final e in (await c.read(favorisProvider.future)).equipes) e.id];

  test('sans compte : gardées sur le téléphone, rien n\'est envoyé, relues au démarrage suivant', () async {
    SharedPreferences.setMockInitialValues({});
    final serveur = _Serveur();
    await (await conteneur(serveur)).read(favorisProvider.notifier).suivreEquipes([real, burkina]);
    expect(serveur.appels.where((a) => a.contains('suivis')), isEmpty);
    expect(await suivies(await conteneur(serveur)), [541, 1502]);
  });

  test('sans compte, on peut aussi en retirer une', () async {
    SharedPreferences.setMockInitialValues({});
    final c = await conteneur(_Serveur());
    await c.read(favorisProvider.notifier).suivreEquipes([real, burkina]);
    await c.read(favorisProvider.notifier).basculerEquipe(real);
    expect(await suivies(c), [1502]);
  });

  test('le compte créé les reprend, et le serveur les reçoit', () async {
    SharedPreferences.setMockInitialValues({});
    final serveur = _Serveur();
    final c = await conteneur(serveur);
    await c.read(favorisProvider.notifier).suivreEquipes([real, burkina]);
    connecter(c);
    expect(await suivies(c), [541, 1502]);
    expect(serveur.equipes, [541, 1502]);
    expect((await SharedPreferences.getInstance()).getStringList(cleEquipesSansCompte), isNull);
  });

  test('un compte déjà connu de ce téléphone garde les siennes, sans doublon', () async {
    SharedPreferences.setMockInitialValues({
      cleFavorisSuivisSynchro('u1'): true,
      cleEquipesSansCompte: [jsonEncode(real.toJson()), jsonEncode(arsenal.toJson())],
    });
    final serveur = _Serveur()..suivis = {'ligues': <Object>['La Liga'], 'equipes': [arsenal.toJson()]};
    final c = await conteneur(serveur);
    connecter(c);
    expect((await suivies(c)).toSet(), {42, 541});
    expect(await suivies(c), hasLength(2));
    expect(serveur.equipes.toSet(), {42, 541});
    expect(serveur.suivis['ligues'], ['La Liga'], reason: 'les ligues du compte ne sont pas perdues');
  });

  test('serveur injoignable à la connexion : elles partent au démarrage suivant', () async {
    SharedPreferences.setMockInitialValues({});
    final serveur = _Serveur()..enPanne = true;
    final c = await conteneur(serveur);
    await c.read(favorisProvider.notifier).suivreEquipes([real]);
    connecter(c);
    expect(await suivies(c), [541]);
    serveur.enPanne = false;
    final c2 = await conteneur(serveur);
    connecter(c2);
    expect(await suivies(c2), [541]);
    expect(serveur.equipes, [541]);
  });

  test('la déconnexion efface aussi celles choisies sans compte', () async {
    SharedPreferences.setMockInitialValues({cleEquipesSansCompte: [jsonEncode(real.toJson())]});
    await effacerFavorisLocaux(resilierSujets: false);
    expect((await SharedPreferences.getInstance()).getStringList(cleEquipesSansCompte), isNull);
  });
}
