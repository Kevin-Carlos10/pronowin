import 'dart:convert';

import 'package:shared_preferences/shared_preferences.dart';

/// Un paiement ouvert chez GeniusPay et pas encore confirmé.
///
/// Treize membres sur dix-sept qui n'avaient pas réussi à payer étaient
/// repartis sans choisir de moyen de paiement, et l'application ne leur
/// proposait rien pour reprendre (25 décembre 2026). Le lien est gardé sur le
/// téléphone : il survit à la fermeture de la page, et de l'application.
class PaiementAReprendre {
  final String id;
  /// La page à rouvrir. `null` : l'opérateur a envoyé la demande sur le
  /// téléphone de l'abonné, il n'y a rien à ouvrir.
  final Uri? lien;
  /// premium_monthly | premium_annual
  final String plan;
  final int montant;
  final DateTime ouvertLe;

  const PaiementAReprendre({
    required this.id, required this.lien, required this.plan,
    required this.montant, required this.ouvertLe,
  });

  static const _cle = 'paiement_a_reprendre';

  /// GeniusPay ferme ses liens après 24 heures. Une demi-heure de marge, pour
  /// ne pas ouvrir une page qui expirerait pendant le paiement.
  static const validite = Duration(hours: 23, minutes: 30);

  bool get valable {
    final age = DateTime.now().difference(ouvertLe);
    return !age.isNegative && age < validite;
  }

  Future<void> garder() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(_cle, jsonEncode({
        'id': id, 'lien': lien?.toString(), 'plan': plan, 'montant': montant,
        'ouvert_le': ouvertLe.toIso8601String(),
      }));
    } catch (_) {
      // Le paiement s'ouvre quand même ; seule la reprise plus tard est perdue.
    }
  }

  /// Le paiement gardé, ou `null` s'il n'y en a pas, plus, ou s'il a expiré.
  static Future<PaiementAReprendre?> lire() async {
    try {
      final texte = (await SharedPreferences.getInstance()).getString(_cle);
      if (texte == null) return null;
      final j = jsonDecode(texte) as Map<String, dynamic>;
      final p = PaiementAReprendre(
        id: j['id'] as String,
        lien: j['lien'] == null ? null : Uri.parse(j['lien'] as String),
        plan: j['plan'] as String,
        montant: j['montant'] as int,
        ouvertLe: DateTime.parse(j['ouvert_le'] as String),
      );
      if (p.valable) return p;
      await oublier();
      return null;
    } catch (_) {
      return null;
    }
  }

  static Future<void> oublier() async {
    try {
      await (await SharedPreferences.getInstance()).remove(_cle);
    } catch (_) {}
  }
}
