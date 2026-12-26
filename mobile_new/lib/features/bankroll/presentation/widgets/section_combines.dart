import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:pronowin/l10n/app_strings.dart';

import '../../../../core/theme/app_theme.dart';
import '../providers/bankroll_provider.dart';
import '../providers/coupon_provider.dart';
import 'ticket_pari.dart';

/// Les combinés dans la page bankroll (27 novembre 2026) : le bouton pour en
/// composer un, et la liste.
class SectionCombines extends ConsumerWidget {
  final BankrollData bankroll;

  /// Faux sur la page Bankroll : ses combinés rejoignent la liste des paris,
  /// en tickets (28 novembre 2026). La section n'y garde que son en-tête.
  final bool avecListe;
  const SectionCombines({super.key, required this.bankroll, this.avecListe = true});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final combines = bankroll.combines;
    // Un coupon commencé depuis les fiches de match se retrouve ici.
    final enCours = ref.watch(couponProvider).length;
    return Column(key: const Key('bankroll-combines'), crossAxisAlignment: CrossAxisAlignment.start, children: [
      Row(children: [
        Expanded(child: Text(tr(context, "Combinés"),
          style: TextStyle(color: context.cl.textP, fontSize: 15, fontWeight: FontWeight.w700))),
        OutlinedButton.icon(
          key: const Key('bankroll-nouveau-combine'),
          onPressed: () => context.push('/bankroll/combine/nouveau'),
          icon: const Icon(Icons.add_rounded, size: 18),
          label: Text(enCours > 0 ? tr(context, "Ton coupon ({arg0})", [enCours]) : tr(context, "Nouveau combiné")),
        ),
      ]),
      const SizedBox(height: 6),
      if (combines.isEmpty)
        Text(tr(context, "Combine de 2 à 10 sélections en un seul coupon : pronostics PronoWin ou sélections libres."),
          style: TextStyle(color: context.cl.textM, fontSize: 12, height: 1.4))
      else if (avecListe) ...[
        const SizedBox(height: 4),
        for (final c in combines) TicketCombine(combine: c),
      ],
    ]);
  }
}
