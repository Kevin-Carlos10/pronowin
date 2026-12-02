import 'package:flutter_riverpod/flutter_riverpod.dart';

/// Le coupon combiné en cours de composition (28 novembre 2026).
///
/// Il ne vivait que dans la page « Nouveau combiné », et seulement pour le
/// pronostic principal de chaque match. Il se remplit désormais depuis la
/// fiche d'un match aussi, autres pronostics compris, et la page le reprend
/// tel quel. Il dure le temps de la session : le serveur recalcule tout à la
/// validation.
const couponMin = 2;
const couponMax = 10;

/// Une sélection du coupon : un pronostic PronoWin, ou une sélection libre.
class SelectionCoupon {
  /// Le pronostic, ou l'identifiant du match pour son pronostic principal :
  /// le serveur reconnaît les deux. Null pour une sélection libre.
  final String? pronosticId;

  /// Le match : deux sélections d'un même match ne se combinent pas.
  final String? matchId;

  final String rencontre;
  final String selection;
  final double cote;

  const SelectionCoupon({
    this.pronosticId, this.matchId,
    required this.rencontre, required this.selection, required this.cote,
  });

  bool get libre => pronosticId == null;

  Map<String, dynamic> get pourApi => libre
      ? {'libre': {'match': rencontre, 'selection': selection, 'cote': cote}}
      : {'pronostic_id': pronosticId};
}

/// Ce qu'un ajout a produit, pour le dire à l'abonné.
enum AjoutCoupon { ajoutee, retiree, remplacee, plein }

class CouponNotifier extends StateNotifier<List<SelectionCoupon>> {
  CouponNotifier() : super(const []);

  bool contient(String pronosticId) => state.any((s) => s.pronosticId == pronosticId);

  /// Ajoute la sélection, ou la retire si elle y est déjà. Une autre
  /// sélection du même match est remplacée : le serveur refuserait les deux.
  AjoutCoupon basculer(SelectionCoupon s) {
    if (s.pronosticId != null && contient(s.pronosticId!)) {
      state = [for (final x in state) if (x.pronosticId != s.pronosticId) x];
      return AjoutCoupon.retiree;
    }
    final i = s.matchId == null ? -1 : state.indexWhere((x) => x.matchId == s.matchId);
    if (i >= 0) {
      state = [...state]..[i] = s;
      return AjoutCoupon.remplacee;
    }
    if (state.length >= couponMax) return AjoutCoupon.plein;
    state = [...state, s];
    return AjoutCoupon.ajoutee;
  }

  void ajouterLibre(SelectionCoupon s) {
    if (state.length < couponMax) state = [...state, s];
  }

  void retirer(int index) {
    if (index < 0 || index >= state.length) return;
    state = [...state]..removeAt(index);
  }

  void vider() => state = const [];
}

final couponProvider =
    StateNotifierProvider<CouponNotifier, List<SelectionCoupon>>((ref) => CouponNotifier());
