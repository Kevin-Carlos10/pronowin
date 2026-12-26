import 'package:flutter/material.dart';
import 'package:pronowin/l10n/app_strings.dart';

import '../../../../core/theme/app_theme.dart';
import '../../../../shared/utils/montant.dart';
import '../../../../shared/widgets/pw_button.dart';
import '../../data/paiement_a_reprendre.dart';

/// Le paiement ouvert et pas encore confirmé, avec de quoi le reprendre.
///
/// L'écran n'offrait qu'une attente de dix minutes, sans bouton pour payer :
/// un membre a réessayé trois fois onze minutes plus tard (25 décembre 2026).
///
/// Deux cas, que GeniusPay distingue :
/// - aucun moyen choisi : le paiement n'est pas terminé, on le dit ;
/// - un moyen choisi ([enCours]) : l'opérateur peut encore confirmer, et
///   l'écran ne prétend pas que rien n'a été payé.
class CartePaiementAReprendre extends StatelessWidget {
  final PaiementAReprendre paiement;

  /// L'abonné est revenu de la page de paiement.
  final bool revenu;

  /// Un moyen de paiement a été choisi : la confirmation peut arriver.
  final bool enCours;
  final bool occupe;
  final VoidCallback onReprendre;
  final VoidCallback onVerifier;
  final VoidCallback onNouveau;

  const CartePaiementAReprendre({
    super.key,
    required this.paiement,
    required this.revenu,
    required this.enCours,
    required this.occupe,
    required this.onReprendre,
    required this.onVerifier,
    required this.onNouveau,
  });

  @override
  Widget build(BuildContext context) {
    final surTelephone = paiement.lien == null;
    final interrompu = revenu && !enCours && !surTelephone;
    return Container(
      key: const Key('paiement-a-reprendre'),
      padding: const EdgeInsets.all(18),
      decoration: BoxDecoration(
        color: context.cl.surface,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: AppColors.primary.withValues(alpha: 0.35)),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          if (interrompu)
            Icon(Icons.hourglass_bottom_rounded, color: context.cl.accent, size: 20)
          else
            const SizedBox(width: 16, height: 16,
              child: CircularProgressIndicator(strokeWidth: 2)),
          const SizedBox(width: 10),
          Expanded(child: Text(
            interrompu
                ? tr(context, "Ton paiement n'est pas terminé")
                : tr(context, "En attente de la confirmation du paiement…"),
            style: TextStyle(color: context.cl.textP, fontSize: 15, fontWeight: FontWeight.w700))),
        ]),
        const SizedBox(height: 8),
        Text(
          '${paiement.plan == 'premium_annual'
              ? tr(context, "Premium annuel") : tr(context, "Premium mensuel")}'
          ' · ${montantExact(paiement.montant)} FCFA',
          style: TextStyle(color: context.cl.textP, fontSize: 13, fontWeight: FontWeight.w600)),
        const SizedBox(height: 6),
        Text(
          interrompu
              ? tr(context, "Nous n'avons pas encore reçu de confirmation. Reprends là où tu t'es arrêté. Si tu viens de payer, patiente un instant : ton Premium s'active tout seul.")
              : surTelephone
              ? tr(context, "Une demande de paiement arrive sur ton téléphone. Valide-la avec ton code secret : ton Premium s'active tout seul.")
              : tr(context, "Si tu as validé le paiement sur ton téléphone, ton Premium s'active tout seul. Sinon, reprends là où tu t'es arrêté."),
          style: TextStyle(color: context.cl.textS, fontSize: 13, height: 1.4)),
        const SizedBox(height: 14),
        if (!surTelephone) PwButton(
          key: const Key('reprendre-paiement'),
          label: tr(context, "Reprendre le paiement"),
          icon: Icons.lock_rounded,
          outlined: !interrompu,
          isLoading: occupe,
          onPressed: occupe ? null : onReprendre,
        ),
        const SizedBox(height: 6),
        TextButton.icon(
          key: const Key('verifier-paiement'),
          onPressed: onVerifier,
          icon: Icon(Icons.refresh_rounded, size: 17, color: context.cl.accent),
          label: Text(tr(context, "J'ai payé : vérifier maintenant"),
            textAlign: TextAlign.center,
            style: TextStyle(color: context.cl.accent, fontSize: 14, fontWeight: FontWeight.w600)),
        ),
        if (revenu) TextButton(
          key: const Key('nouveau-paiement'),
          onPressed: occupe ? null : onNouveau,
          child: Text(tr(context, "Faire un nouveau paiement"),
            textAlign: TextAlign.center,
            style: TextStyle(color: context.cl.textS, fontSize: 13))),
      ]),
    );
  }
}
