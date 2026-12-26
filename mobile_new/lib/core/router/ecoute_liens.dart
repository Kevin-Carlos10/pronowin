import 'package:flutter/widgets.dart';
import 'package:go_router/go_router.dart';

/// Prévient un écran qu'un lien vient d'être suivi (25 décembre 2026).
///
/// La barre du bas change d'onglet sans changer d'adresse. Suivre un lien,
/// revenir à l'accueil par la barre, puis suivre le même lien ne faisait donc
/// plus rien : pour le routeur, on y était déjà. « Voir tout », la carte
/// Combinés et les notifications restaient sans effet.
mixin EcouteLiens<T extends StatefulWidget> on State<T> {
  GoRouteInformationProvider? _liens;
  RouteInformation? _dernier;

  /// Un lien (`context.go`, notification) vers [uri], même déjà ouvert.
  void lienSuivi(Uri uri);

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final liens = GoRouter.maybeOf(context)?.routeInformationProvider;
    if (identical(liens, _liens)) return;
    _liens?.removeListener(_changement);
    _liens = liens?..addListener(_changement);
    _dernier = liens?.value;
  }

  void _changement() {
    final v = _liens?.value;
    if (!mounted || v == null || identical(v, _dernier)) return;
    _dernier = v;
    // Une simple relecture (connexion, déconnexion) repasse l'adresse telle
    // que le routeur l'a enregistrée — un Map —, pas celle d'un lien.
    if (v.state == null || v.state is Map) return;
    lienSuivi(v.uri);
  }

  @override
  void dispose() {
    _liens?.removeListener(_changement);
    super.dispose();
  }
}
