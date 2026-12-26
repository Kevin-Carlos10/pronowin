import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:pronowin/l10n/app_strings.dart';

import '../../../../core/theme/app_theme.dart';
import '../../../../features/auth/presentation/providers/auth_provider.dart';
import '../../../../shared/utils/messages.dart';
import '../providers/coupon_provider.dart';

/// « Ajouter au coupon » depuis la fiche d'un match (28 novembre 2026).
///
/// Un combiné ne se composait que depuis la page « Nouveau combiné », en
/// choisissant dans une liste, et seulement parmi les pronostics principaux.
/// On remplit désormais son coupon en lisant les fiches, autres pronostics
/// compris ; le message de confirmation mène au coupon.
class BoutonCoupon extends ConsumerWidget {
  final SelectionCoupon selection;
  const BoutonCoupon({super.key, required this.selection});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final coupon = ref.watch(couponProvider);
    final id = selection.pronosticId!;
    final dedans = coupon.any((s) => s.pronosticId == id);
    final couleur = dedans ? context.cl.success : context.cl.textP;

    return Semantics(
      button: true,
      label: dedans ? tr(context, "Retirer du coupon") : tr(context, "Ajouter au coupon"),
      excludeSemantics: true,
      child: InkWell(
        key: Key('coupon-$id'),
        borderRadius: BorderRadius.circular(10),
        onTap: () => _basculer(context, ref),
        child: Container(
          constraints: const BoxConstraints(minHeight: 40),
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
          decoration: BoxDecoration(
            color: dedans ? context.cl.success.withValues(alpha: 0.08) : Colors.transparent,
            borderRadius: BorderRadius.circular(10),
            border: Border.all(color: dedans ? context.cl.success.withValues(alpha: 0.45) : context.cl.border)),
          child: Row(mainAxisSize: MainAxisSize.min, children: [
            Icon(dedans ? Icons.check_rounded : Icons.playlist_add_rounded, color: couleur, size: 16),
            const SizedBox(width: 6),
            Flexible(child: Text(
              dedans ? tr(context, "Dans le coupon ({arg0})", [coupon.length]) : tr(context, "Ajouter au coupon"),
              maxLines: 1, overflow: TextOverflow.ellipsis,
              style: TextStyle(color: couleur, fontSize: 13, fontWeight: FontWeight.w700))),
          ]),
        ),
      ),
    );
  }

  void _basculer(BuildContext context, WidgetRef ref) {
    HapticFeedback.selectionClick();
    // Le coupon finit dans la bankroll : il faut un compte, comme pour miser.
    if (!ref.read(effectiveLoggedInProvider)) {
      final retour = GoRouterState.of(context).uri.toString();
      context.push('/auth/email?from=${Uri.encodeComponent(retour)}');
      return;
    }
    final effet = ref.read(couponProvider.notifier).basculer(selection);
    final n = ref.read(couponProvider).length;
    final voir = SnackBarAction(
      label: tr(context, "Voir le coupon"),
      onPressed: () => context.push('/bankroll/combine/nouveau'),
    );
    switch (effet) {
      case AjoutCoupon.ajoutee:
        afficherMessage(context,
          n < couponMin
              ? tr(context, "Ajoutée au coupon. Encore une sélection pour un combiné.")
              : tr(context, "Ajoutée au coupon ({arg0} sélections).", [n]),
          type: TypeMessage.succes, action: voir);
      case AjoutCoupon.remplacee:
        afficherMessage(context,
          tr(context, "Remplacée dans le coupon : une seule sélection par match."),
          type: TypeMessage.info, action: voir);
      case AjoutCoupon.retiree:
        afficherMessage(context, tr(context, "Retirée du coupon."), type: TypeMessage.info);
      case AjoutCoupon.plein:
        afficherMessage(context,
          tr(context, "Le coupon est plein : {arg0} sélections au plus.", [couponMax]),
          type: TypeMessage.alerte, action: voir);
    }
  }
}
