import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/dio_client.dart';

/// Un opérateur Mobile Money proposé avant la page GeniusPay.
class MoyenPaiement {
  final String code;
  final String nom;
  const MoyenPaiement(this.code, this.nom);
}

/// Un pays où le serveur sait ouvrir le paiement chez l'opérateur choisi.
class PaysPaiement {
  /// Code à deux lettres : `BF`, `CM`…
  final String pays;

  /// Nombres de chiffres possibles d'un numéro, sans l'indicatif.
  final List<int> longueurs;
  final List<MoyenPaiement> moyens;
  const PaysPaiement({required this.pays, required this.longueurs, required this.moyens});

  static PaysPaiement? lire(Object? brut) {
    if (brut is! Map || brut['pays'] is! String || brut['moyens'] is! List) return null;
    final moyens = [
      for (final m in brut['moyens'] as List)
        if (m is Map && m['code'] is String && m['nom'] is String)
          MoyenPaiement(m['code'] as String, m['nom'] as String),
    ];
    if (moyens.isEmpty) return null;
    return PaysPaiement(
      pays: brut['pays'] as String, moyens: moyens,
      longueurs: [for (final n in (brut['longueurs'] as List?) ?? const []) if (n is int) n],
    );
  }
}

/// Ce que l'abonné a choisi avant d'ouvrir le paiement.
class DemandePaiement {
  final String pays;

  /// Avec l'indicatif : `+22670123456`. Absent si l'abonné n'en a pas donné.
  final String? telephone;

  /// Absent : il choisira sur la page GeniusPay.
  final MoyenPaiement? moyen;
  const DemandePaiement({required this.pays, this.telephone, this.moyen});

  Map<String, String> get corps => {
    'pays': pays,
    'telephone': ?telephone,
    'moyen': ?moyen?.code,
  };
}

/// Les pays et leurs opérateurs, ou `null` si la liste n'a pas pu être lue.
///
/// `null` n'est pas « aucun pays » : l'écran garde alors son bouton « Payer »
/// vers la page GeniusPay, sans rien affirmer. Six secondes au plus : une
/// connexion lente ne doit pas empêcher de payer.
final moyensPaiementProvider = FutureProvider.autoDispose<List<PaysPaiement>?>((ref) async {
  try {
    final r = await ref.read(dioProvider).get('/subscriptions/geniuspay/moyens')
        .timeout(const Duration(seconds: 6));
    final pays = (r.data as Map)['pays'];
    if (pays is! List) return null;
    final lus = [for (final p in pays) ?PaysPaiement.lire(p)];
    return lus.isEmpty ? null : lus;
  } catch (_) {
    return null;
  }
});
