import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:pronowin/l10n/app_strings.dart';

import '../../../../core/config/sans_pari.dart';
import '../../../../core/theme/app_theme.dart';
import '../providers/coupon_provider.dart';

/// « Coupon (N) », au-dessus de la barre du bas, dès qu'il n'est plus vide
/// (28 novembre 2026).
///
/// Comme le bouton coupon des opérateurs : on remplit son coupon en lisant
/// les fiches de match, et on le retrouvait seulement par le message d'ajout
/// ou depuis l'onglet Bankroll. Il est désormais à un geste, sur tous les
/// onglets.
class CouponFlottant extends ConsumerWidget {
  const CouponFlottant({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final n = ref.watch(couponProvider).length;
    final visible = n > 0 && !ref.watch(sansPariProvider);
    return AnimatedSwitcher(
      duration: const Duration(milliseconds: 220),
      transitionBuilder: (enfant, animation) => ScaleTransition(scale: animation, child: enfant),
      child: !visible ? const SizedBox.shrink() : Semantics(
        key: const ValueKey('coupon-flottant-visible'),
        button: true,
        label: tr(context, "Ouvrir le coupon, {arg0} sélections", [n]),
        excludeSemantics: true,
        child: Material(
          color: AppColors.primaryBouton,
          elevation: 6,
          shadowColor: AppColors.primary.withValues(alpha: 0.4),
          borderRadius: BorderRadius.circular(24),
          child: InkWell(
            key: const Key('coupon-flottant'),
            borderRadius: BorderRadius.circular(24),
            onTap: () {
              HapticFeedback.selectionClick();
              context.push('/bankroll/combine/nouveau');
            },
            child: Padding(
              padding: const EdgeInsets.fromLTRB(14, 10, 10, 10),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                const Icon(Icons.receipt_long_rounded, color: Colors.white, size: 18),
                const SizedBox(width: 6),
                Text(tr(context, "Coupon"),
                  style: const TextStyle(color: Colors.white, fontSize: 13, fontWeight: FontWeight.w700)),
                const SizedBox(width: 8),
                Container(
                  constraints: const BoxConstraints(minWidth: 22),
                  padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                  decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(11)),
                  child: Text('$n', textAlign: TextAlign.center,
                    style: TextStyle(color: AppColors.primaryBouton, fontSize: 12, fontWeight: FontWeight.w800)),
                ),
              ]),
            ),
          ),
        ),
      ),
    );
  }
}
