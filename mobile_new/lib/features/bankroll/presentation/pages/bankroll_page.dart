import '../../../../shared/widgets/entete_onglet.dart';
import 'package:pronowin/l10n/app_strings.dart';
import 'package:dio/dio.dart';
import 'package:fl_chart/fl_chart.dart';
import '../../../../core/utils/motion.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../../core/network/dio_client.dart';
import '../../../../core/theme/app_theme.dart';
import '../providers/bankroll_provider.dart';
import '../widgets/section_combines.dart';
import '../widgets/ticket_pari.dart';
import '../../../../shared/widgets/bottom_nav_metrics.dart';
import '../../../../shared/utils/devise.dart';
import '../../../../shared/utils/montant.dart';
import '../../../../shared/utils/bilan_paris.dart';
import '../../../../shared/utils/messages.dart';

// ── Filtre actif ───────────────────────────────────────────────────────────────
/// Les onglets de l'historique.
///
/// `refunded` manquait : un pari remboursé (PUSH) est tranché sans être ni
/// gagné ni perdu, il n'apparaîtrait donc que sous « Tous ». Sa mise a pourtant
/// été recréditée, et son absence des onglets le rendait introuvable.
enum _BetFilter { all, pending, win, loss, refunded, combines }

class BankrollPage extends ConsumerStatefulWidget {
  const BankrollPage({super.key});
  @override
  ConsumerState<BankrollPage> createState() => _BankrollPageState();
}

class _BankrollPageState extends ConsumerState<BankrollPage> {
  _BetFilter _filter = _BetFilter.all;

  @override
  Widget build(BuildContext context) {
    final bankrollAsync = ref.watch(bankrollProvider);

    return Scaffold(
      backgroundColor: context.cl.bg,
      body: bankrollAsync.when(
        loading: () => const _BankrollShimmer(),
        error:   (e, _) => _ErrorState(onRetry: () => ref.invalidate(bankrollProvider)),
        data: (bankroll) => bankroll == null
            ? _SetupView(onSetup: () => _showBudgetDialog(context, null))
            : _BankrollView(
                bankroll:    bankroll,
                filter:      _filter,
                onFilter:    (f) => setState(() => _filter = f),
                onSetBudget: () => _showBudgetDialog(context, bankroll),
              ),
      ),
    );
  }

  Future<void> _showBudgetDialog(BuildContext context, BankrollData? existing) async {
    await showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (_) => _BudgetSheet(
        existing: existing,
        // Une seule confirmation, partagée : une seconde copie du texte
        // finirait par ne plus dire la même chose que le serveur fait.
        onReset: () => _confirmReset(context, ref),
      ),
    );
  }

  Future<void> _confirmReset(BuildContext context, WidgetRef ref) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: context.cl.surface,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
        title: Text(tr(context, "Réinitialiser ?"),
            style: TextStyle(color: context.cl.textP, fontWeight: FontWeight.w700)),
        content: Text(
          // Ce qu'elle taisait, et qui décide de la réponse :
          //
          //  - le délai de trente jours, que le serveur applique et que
          //    l'utilisateur ne découvrait qu'au refus suivant ;
          //  - le sort des paris en cours, dont la mise reste engagée —
          //    sans quoi la réinitialisation la rembourserait, puis le
          //    règlement créditerait le gain entier.
          tr(context, "Ton solde repart de ton budget initial, moins les mises encore en jeu. L'historique des paris est conservé.\n\nUne seule réinitialisation tous les 30 jours."),
          style: TextStyle(color: context.cl.textS, fontSize: 14)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false),
              child: Text(tr(context, "Annuler"), style: TextStyle(color: context.cl.textM))),
          TextButton(
            onPressed: () => Navigator.pop(ctx, true),
            child:  Text(tr(context, "Réinitialiser"),
                style: TextStyle(color: context.cl.error, fontWeight: FontWeight.w700)),
          ),
        ],
      ),
    );
    if (ok == true) {
      try {
        final dio = ref.read(dioProvider);
        await dio.post('/bankroll/reset');
        ref.invalidate(bankrollProvider);
        ref.invalidate(bankrollStatsProvider);
        if (context.mounted) {
          afficherMessage(context, tr(context, "Solde réinitialisé ✅"), type: TypeMessage.succes);
        }
      } catch (_) {
        if (context.mounted) {
          afficherMessage(context, tr(context, "Échec de la réinitialisation. Vérifie ta connexion et réessaie."), type: TypeMessage.erreur);
        }
      }
    }
  }
}

// ── Vue principale ────────────────────────────────────────────────────────────
class _BankrollView extends StatelessWidget {
  final BankrollData bankroll;
  final _BetFilter   filter;
  final ValueChanged<_BetFilter> onFilter;
  final VoidCallback onSetBudget;

  const _BankrollView({
    required this.bankroll,
    required this.filter,
    required this.onFilter,
    required this.onSetBudget,
  });

  List<BankrollBet> get _filtered {
    switch (filter) {
      case _BetFilter.pending: return bankroll.bets.where((b) => b.result == null).toList();
      case _BetFilter.win:     return bankroll.bets.where((b) => b.result == 'WIN').toList();
      case _BetFilter.loss:    return bankroll.bets.where((b) => b.result == 'LOSS').toList();
      case _BetFilter.refunded:
        return bankroll.bets.where((b) => b.result == 'PUSH').toList();
      case _BetFilter.all:     return bankroll.bets;
      case _BetFilter.combines: return const [];
    }
  }

  /// Les combinés que le filtre retient : ils rejoignent la liste des paris
  /// (28 novembre 2026), au lieu d'une section à part sans filtre.
  List<BankrollCombine> get _combinesFiltres {
    final c = bankroll.combines;
    switch (filter) {
      case _BetFilter.pending:  return c.where((x) => x.result == null).toList();
      case _BetFilter.win:      return c.where((x) => x.result == 'WIN').toList();
      case _BetFilter.loss:     return c.where((x) => x.result == 'LOSS').toList();
      case _BetFilter.refunded: return c.where((x) => x.result == 'PUSH').toList();
      case _BetFilter.all:
      case _BetFilter.combines: return c;
    }
  }

  @override
  Widget build(BuildContext context) {
    final settled  = bankroll.bets.where((b) => b.result != null).toList();
    final wins     = settled.where((b) => b.result == 'WIN').length;
    // Un remboursé (PUSH) n'est ni une victoire ni une défaite — exclu du taux.
    final decisive = settled.where((b) => b.result != 'PUSH').length;
    // Le bilan vient du serveur, qui compte tout l'historique.
    //
    // Deux corrections successives au même endroit, et il vaut mieux les
    // garder toutes les deux en mémoire :
    //
    //   * le taux se calculait ici à la main, avec un garde-fou à zéro
    //     seulement. Avec un seul pari gagné, l'écran annonçait « 100 % ».
    //     La règle `BilanParis` avait été appliquée à l'onglet Compte et
    //     oubliée ici : les deux écrans affichaient deux vérités sur les mêmes
    //     paris — « — » d'un côté, « 50 % » de l'autre ;
    //
    //   * puis ce bilan, même passé par la règle partagée, portait sur
    //     `bankroll.bets` — une liste plafonnée à cinquante lignes. Au
    //     cinquante-et-unième pari, les compteurs et le taux devenaient faux
    //     sans que rien ne l'indique : ni avertissement, ni « 50 derniers ».
    //
    // Le repli local reste pour le jour où le mobile tourne devant un backend
    // plus ancien : mieux vaut les anciens chiffres qu'une page vide. Il porte
    // les remboursés, que `BilanParis` ne compte que si on les lui donne.
    final resume = bankroll.resume;
    final bilan = resume != null
        ? BilanParis(
            suivis:     resume.total,
            gagnes:     resume.gagnes,
            perdus:     resume.perdus,
            rembourses: resume.rembourses,
            tauxBrut:   resume.tauxBrut,
            serie:      0,
          )
        : BilanParis(
            suivis:     bankroll.bets.length,
            gagnes:     wins,
            perdus:     settled.where((b) => b.result == 'LOSS').length,
            rembourses: settled.where((b) => b.result == 'PUSH').length,
            tauxBrut:   decisive > 0 ? wins / decisive * 100 : 0.0,
            serie:      0,
          );
    final winRate = bilan.taux;
    final pending  = bankroll.bets.where((b) => b.result == null).toList();

    // Trois grandeurs, trois noms.
    //
    // L'écran affichait `solde − budget` sous une flèche verte ou rouge,
    // comme un gain. Or la mise part du solde **au moment où le pari est
    // posé** : engager 2 000 sur un budget de 10 000 faisait afficher
    // « −2 000 » en rouge alors que rien n'était perdu, et que les paris
    // pouvaient tous être gagnants. Le chiffre le plus visible de l'écran
    // disait le contraire de la situation.
    //
    //   * le **disponible**, ce qu'on peut encore miser ;
    //   * l'**engagé**, ce qui est en jeu — déjà sorti du disponible ;
    //   * le **résultat net réalisé**, seul des trois à dire si l'on gagne.
    final misesEnCours = resume?.misesEnCours
        ?? pending.fold<double>(0, (n, b) => n + b.stakedAmount);
    final resultatNet = resume?.profitNet
        ?? bankroll.bets.fold<double>(0, (n, b) => n + (b.profit ?? 0));
    final filtered = _filtered;
    final tickets = <({DateTime date, Widget ticket})>[
      for (final b in filtered) (date: b.createdAt, ticket: TicketPari(bet: b)),
      for (final c in _combinesFiltres) (date: c.createdAt, ticket: TicketCombine(combine: c)),
    ]..sort((a, b) => b.date.compareTo(a.date));

    return CustomScrollView(slivers: [
      // ── AppBar ─────────────────────────────────────────────────────────────
      SliverAppBar(
        floating: true, snap: true,
        backgroundColor: context.cl.bg,
        elevation: 0,
        automaticallyImplyLeading: false,
        toolbarHeight: hauteurEnteteOnglet,
        titleSpacing: 16,
        centerTitle: false,
        scrolledUnderElevation: 0,
        title: const TitreOnglet('Bankroll'),
        actions: [
          ActionEntete(child: IconButton(
            tooltip: tr(context, "Paramètres"),
            icon: Icon(Icons.tune_rounded, color: context.cl.textP),
            onPressed: onSetBudget)),
          const SizedBox(width: 16),
        ],
      ),

      SliverToBoxAdapter(child: Padding(
        padding: const EdgeInsets.fromLTRB(margeEcran, 4, margeEcran, 0),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [

          // ── Carte solde principal ────────────────────────────────────────
          _BalanceCard(
            bankroll:     bankroll,
            resultatNet:  resultatNet,
            misesEnCours: misesEnCours,
          ).animate()
            .fadeIn(duration: 350.ms).slideY(begin: 0.05, end: 0),

          const SizedBox(height: 14),

          // ── Graphique évolution ──────────────────────────────────────────
          if (bankroll.courbe.reglees >= 2)
            _BalanceChart(bankroll: bankroll)
              .animate(delay: 60.ms).fadeIn(duration: 400.ms),

          if (bankroll.courbe.reglees >= 2) const SizedBox(height: 14),

          // ── Résumé hebdomadaire ──────────────────────────────────────────
          _WeeklySummary(bankroll: bankroll)
            .animate(delay: 80.ms).fadeIn(duration: 350.ms),

          const SizedBox(height: 14),

          // ── Stats rapides ─────────────────────────────────────────────
          Row(children: [
            Expanded(child: _StatChip(
              label: tr(context, "Paris tranchés"),
              value: '${settled.length}',
              icon:  Icons.receipt_long_rounded,
              color: context.cl.info,
            )),
            const SizedBox(width: 10),
            Expanded(child: _StatChip(
              label: tr(context, "Victoires"),
              value: '$wins',
              icon:  Icons.emoji_events_rounded,
              color: context.cl.success,
            )),
            const SizedBox(width: 10),
            Expanded(child: _StatChip(
              // « Win rate » sur un écran entièrement en français. La phrase
              // juste en dessous dit déjà « Taux de réussite dès le prochain
              // pari tranché » : l'étiquette et son explication ne parlaient
              // pas la même langue.
              label: tr(context, "Réussite personnelle"),
              // Sous le seuil, un tiret plutôt qu'un chiffre : les comptes
              // bruts « 1 gagné / 1 perdu » restent affichés juste à côté.
              value: winRate == null ? '—' : '${winRate.toStringAsFixed(0)}%',
              icon:  Icons.trending_up_rounded,
              color: winRate == null
                  ? context.cl.textM
                  : (winRate >= 50 ? context.cl.success : context.cl.warning),
            )),
          ]).animate(delay: 100.ms).fadeIn(duration: 300.ms),

          // Pourquoi le « win rate » affiche un tiret.
          //
          // En deçà de cinq paris tranchés, le pourcentage est retenu : sur
          // deux paris il ment par précision. La retenue est juste — c'est le
          // silence qui ne l'était pas. Cette phrase existait sur l'écran du
          // compte ; la carte qui la portait en est partie, et cet écran, qui
          // est désormais le seul endroit où ce bilan se lit, laissait un
          // tiret nu.
          if (bilan.mentionAvantLeTaux != null) ...[
            const SizedBox(height: 10),
            Row(children: [
              Icon(Icons.info_outline_rounded, size: 13, color: context.cl.textM),
              const SizedBox(width: 6),
              Expanded(child: Text(bilan.mentionAvantLeTaux!,
                style: TextStyle(color: context.cl.textM,
                  fontSize: 11, height: 1.3))),
            ]).animate(delay: 140.ms).fadeIn(duration: 300.ms),
          ],

          const SizedBox(height: 14),

          // ── Alerte dérive ─────────────────────────────────────────────
          _DisciplineReminder()
            .animate(delay: 120.ms).fadeIn(duration: 300.ms),

          // ── Combinés (27 novembre 2026) ───────────────────────────────
          // L'en-tête et son bouton seulement : les combinés sont dans la
          // liste des paris, plus bas (28 novembre 2026).
          const SizedBox(height: 20),
          SectionCombines(bankroll: bankroll, avecListe: false)
            .animate(delay: 140.ms).fadeIn(duration: 300.ms),

          // « Réinitialiser le solde » occupait ici toute la largeur, cerclé
          // de rouge, entre le bilan et les filtres — aussi visible qu'une
          // action principale, alors qu'elle efface un suivi et ne peut être
          // refaite que trente jours plus tard.
          //
          // Elle a rejoint la feuille de réglages, derrière l'icône de
          // l'en-tête où l'on va déjà changer son budget. Le geste reste
          // accessible ; il n'est plus à portée de pouce distrait.
          const SizedBox(height: 24),

          // ── Le bilan de la période (28 novembre 2026) ─────────────────
          _BilanPeriode(bankroll: bankroll)
            .animate(delay: 150.ms).fadeIn(duration: 300.ms),
          const SizedBox(height: 14),

          // ── Filtres ───────────────────────────────────────────────────
          _FilterRow(
            filter:   filter,
            // Les pastilles comptent ce que la liste montre, pas tout
            // l'historique : un onglet « Gagnés 64 » qui n'en présente que 30
            // mentirait autrement. Le bilan complet est au-dessus, nommé.
            //
            // `settled.length - wins` comptait les remboursés parmi les perdus :
            // la pastille annonçait déjà un nombre que la liste ne montrait pas.
            // Les combinés comptent avec les paris (28 novembre 2026).
            pending:  pending.length + bankroll.combines.where((c) => c.result == null).length,
            wins:     wins + bankroll.combines.where((c) => c.result == 'WIN').length,
            losses:   bankroll.bets.where((b) => b.result == 'LOSS').length
                    + bankroll.combines.where((c) => c.result == 'LOSS').length,
            refunded: bankroll.bets.where((b) => b.result == 'PUSH').length
                    + bankroll.combines.where((c) => c.result == 'PUSH').length,
            combines: bankroll.combines.length,
            total:    bankroll.bets.length + bankroll.combines.length,
            onFilter: onFilter,
          ).animate(delay: 160.ms).fadeIn(duration: 300.ms),

          const SizedBox(height: 12),

          // ── Liste filtrée ─────────────────────────────────────────────
          // Des tickets, paris simples et combinés mêlés, du plus récent au
          // plus ancien (28 novembre 2026).
          if (tickets.isEmpty)
            _EmptyFilter(filter: filter)
              .animate().fadeIn(duration: 300.ms)
          else
            ...tickets.asMap().entries.map((e) =>
              e.value.ticket.animate(delay: Duration(milliseconds: (e.key * 40).clamp(0, 400)))
                .fadeIn(duration: 280.ms)
                .slideY(begin: 0.06, end: 0, duration: 280.ms),
            ),

          // L'historique montré s'arrête ; le bilan, non.
          //
          // La liste est plafonnée, et rien ne le disait : un utilisateur
          // assidu voyait ses paris s'arrêter net sans savoir s'il les avait
          // tous, ni sur quoi son taux portait. La phrase relie les deux.
          if (bankroll.historiqueTronque) ...[
            const SizedBox(height: 8),
            Padding(
              key: const Key('bankroll-historique-tronque'),
              padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 10),
              child: Text(
                tr(context, "{arg0} paris les plus récents sur {arg1}. Le bilan ci-dessus porte sur la totalité.", [bankroll.parisAffiches, bankroll.resume!.total]),
                textAlign: TextAlign.center,
                style: TextStyle(
                    color: context.cl.textM, fontSize: 11, height: 1.4),
              ),
            ),
          ],

          SizedBox(height: bottomNavSpace(context)),
        ]),
      )),
    ]);
  }
}

// ── Graphique évolution du solde ──────────────────────────────────────────────
class _BalanceChart extends StatelessWidget {
  final BankrollData bankroll;
  const _BalanceChart({required this.bankroll});

  @override
  Widget build(BuildContext context) {
    // Ce que cette courbe montre, et ce qu'elle ne peut pas montrer.
    //
    // Elle partait du budget initial et y ajoutait le profit de chaque pari
    // réglé, sous le titre « Évolution du solde ». Trois choses fausses :
    //
    //   * le solde réel déduit aussi les mises en cours — le dernier point ne
    //     correspondait donc pas au solde affiché juste au-dessus ;
    //   * les réinitialisations et les ajustements de budget n'y figuraient
    //     pas : après un « Réinitialiser », la courbe partait toujours de
    //     l'ancien budget comme si rien ne s'était passé ;
    //   * elle ne voyait que les paris chargés, soit cinquante au plus.
    //
    // Elle montre donc le **résultat net cumulé**, en partant de zéro. Le
    // titre et le sous-titre le disent.
    //
    // Elle se calculait sur les cinquante dernières mises simples reçues, dans
    // l'ordre où elles avaient été posées, sans les combinés ni les
    // couvertures : depuis la 1.0.42, elle ne finissait plus sur le résultat
    // net affiché juste au-dessus. Le serveur l'envoie désormais, sur tout
    // l'historique et dans l'ordre des règlements (27 novembre 2026).
    final courbe = bankroll.courbe;
    final spots = <FlSpot>[FlSpot(0, courbe.depart)];
    for (var i = 0; i < courbe.points.length; i++) {
      spots.add(FlSpot((i + 1).toDouble(), courbe.points[i].cumul));
    }
    final running = courbe.fin;

    // Une marge relative s'effondrait autour de zéro : `0 × 1.05` vaut 0, et
    // la courbe touchait alors le bord du cadre. Zéro reste dans le cadre :
    // la ligne de départ doit se voir.
    final basse = spots.map((s) => s.y).fold<double>(0, (a, b) => a < b ? a : b);
    final haute = spots.map((s) => s.y).fold<double>(0, (a, b) => a > b ? a : b);
    final marge = ((haute - basse).abs() * 0.1).clamp(1.0, double.infinity);
    final minY = basse - marge;
    final maxY = haute + marge;

    final isProfit  = running >= 0;
    final lineColor = isProfit ? context.cl.success : context.cl.error;

    return Container(
      padding: const EdgeInsets.fromLTRB(12, 14, 16, 8),
      decoration: BoxDecoration(
        color: context.cl.surface,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: context.cl.border, width: 0.5)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Icon(Icons.show_chart_rounded, size: 14, color: lineColor),
          const SizedBox(width: 6),
          // Le titre cède la place au compteur au lieu de le pousser hors
          // de la carte (57 px à 180 %).
          Expanded(child: Text(tr(context, "Résultat net cumulé"),
            key: const Key('bankroll-titre-courbe'),
            style: TextStyle(color: context.cl.textP, fontSize: 13, fontWeight: FontWeight.w700))),
          const SizedBox(width: 8),
          Text(tr(context, "{arg0} mises réglées", [courbe.reglees]),
            key: const Key('bankroll-courbe-reglees'),
            style: TextStyle(color: context.cl.textM, fontSize: 11)),
        ]),
        const SizedBox(height: 2),
        // Sans cette ligne, un utilisateur ayant réinitialisé sa bankroll
        // pouvait lire cette courbe comme l'histoire de son solde.
        Text(tr(context, "Cumul des gains et pertes des paris, combinés et couvertures tranchés, hors mises en cours"),
          style: TextStyle(color: context.cl.textM, fontSize: 11, height: 1.3)),
        if (courbe.tronquee)
          Text(tr(context, "Les {arg0} dernières mises sur {arg1}", [courbe.points.length, courbe.reglees]),
            key: const Key('bankroll-courbe-tronquee'),
            style: TextStyle(color: context.cl.textM, fontSize: 11, height: 1.3)),
        const SizedBox(height: 14),
        SizedBox(
          height: 110,
          child: LineChart(
            LineChartData(
              minY: minY,
              maxY: maxY,
              // Rien ne se dessine hors du cadre.
              clipData: const FlClipData.all(),
              gridData: FlGridData(
                show: true,
                drawVerticalLine: false,
                getDrawingHorizontalLine: (_) => FlLine(
                  color: context.cl.border,
                  strokeWidth: 0.5,
                ),
              ),
              borderData: FlBorderData(show: false),
              titlesData: FlTitlesData(
                leftTitles: AxisTitles(sideTitles: SideTitles(
                  showTitles: true,
                  reservedSize: 48,
                  getTitlesWidget: (v, _) => Text(
                    _shortAmount(v),
                    style: TextStyle(color: context.cl.textM, fontSize: 11),
                  ),
                )),
                bottomTitles: AxisTitles(sideTitles: SideTitles(showTitles: false)),
                topTitles:    AxisTitles(sideTitles: SideTitles(showTitles: false)),
                rightTitles:  AxisTitles(sideTitles: SideTitles(showTitles: false)),
              ),
              lineTouchData: LineTouchData(
                touchTooltipData: LineTouchTooltipData(
                  getTooltipItems: (spots) => spots.map((s) => LineTooltipItem(
                    _shortAmount(s.y),
                    TextStyle(color: lineColor, fontWeight: FontWeight.w700, fontSize: 11),
                  )).toList(),
                ),
              ),
              lineBarsData: [
                LineChartBarData(
                  spots: spots,
                  isCurved: true,
                  curveSmoothness: 0.35,
                  color: lineColor,
                  barWidth: 2.5,
                  dotData: FlDotData(
                    show: true,
                    getDotPainter: (spot, _, _, index) {
                      final isLast = index == spots.length - 1;
                      return FlDotCirclePainter(
                        radius: isLast ? 4 : 2,
                        color: lineColor,
                        strokeWidth: isLast ? 2 : 0,
                        strokeColor: Colors.white,
                      );
                    },
                  ),
                  belowBarData: BarAreaData(
                    show: true,
                    gradient: LinearGradient(
                      begin: Alignment.topCenter,
                      end: Alignment.bottomCenter,
                      colors: [
                        lineColor.withValues(alpha: 0.18),
                        lineColor.withValues(alpha: 0.0),
                      ],
                    ),
                  ),
                ),
                // La ligne du zéro, que la légende nomme « Point de départ ».
                //
                // Elle se traçait à hauteur du budget, vestige de l'ancienne
                // courbe du solde : sur un cumul qui part de zéro, elle sortait
                // du cadre et se dessinait par-dessus la carte voisine.
                LineChartBarData(
                  spots: [const FlSpot(0, 0),
                          FlSpot(courbe.points.length.toDouble(), 0)],
                  isCurved: false,
                  color: context.cl.textM.withValues(alpha: 0.3),
                  barWidth: 1,
                  dashArray: [4, 4],
                  dotData: FlDotData(show: false),
                  belowBarData: BarAreaData(show: false),
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 4),
        // La légende disait « Solde » et « Budget initial ».
        //
        // Elle décrivait l'ancienne courbe, qui partait du budget et prétendait
        // suivre le solde. Renommer le titre sans toucher à la légende laissait
        // l'écran se contredire à deux centimètres d'écart — et c'est la
        // légende, plus près de la ligne, qu'on croit.
        // Deux entrées qui passent à la ligne au lieu de déborder (64 px à
        // 180 %).
        Wrap(spacing: 12, runSpacing: 4, children: [
          Row(mainAxisSize: MainAxisSize.min, children: [
          Container(width: 12, height: 2, color: lineColor),
          const SizedBox(width: 4),
          Text(tr(context, "Gains et pertes cumulés"),
              style: TextStyle(color: context.cl.textM, fontSize: 11)),
          ]),
          Row(mainAxisSize: MainAxisSize.min, children: [
          Container(width: 12, height: 2,
            decoration: BoxDecoration(
              border: Border(bottom: BorderSide(
                color: context.cl.textM.withValues(alpha: 0.3),
                width: 1,
                style: BorderStyle.solid,
              )),
            )),
          const SizedBox(width: 4),
          Text(tr(context, "Point de départ (0)"),
              style: TextStyle(color: context.cl.textM, fontSize: 11)),
          ]),
        ]),
      ]),
    );
  }

  String _shortAmount(double v) {
    if (v.abs() >= 1000000) return '${(v / 1000000).toStringAsFixed(1)}M';
    if (v.abs() >= 1000)    return '${(v / 1000).toStringAsFixed(0)}k';
    return v.toStringAsFixed(0);
  }
}

// ── Bilan de la période ───────────────────────────────────────────────────────
enum _Periode { semaine, mois, tout }

/// Le bilan des paris d'une période, en tête de la liste (28 novembre 2026) :
/// combien de paris, combien misé, quel résultat net — comme les
/// « statistiques de la période » de l'historique des opérateurs. Paris
/// simples et combinés, couvertures comprises.
///
/// Il se calcule sur les paris que l'écran a reçus : quand la liste est
/// tronquée et ne remonte pas jusqu'au début de la période, il le dit.
class _BilanPeriode extends StatefulWidget {
  final BankrollData bankroll;
  const _BilanPeriode({required this.bankroll});

  @override
  State<_BilanPeriode> createState() => _BilanPeriodeState();
}

class _BilanPeriodeState extends State<_BilanPeriode> {
  _Periode _periode = _Periode.mois;

  @override
  Widget build(BuildContext context) {
    final b = widget.bankroll;
    final maintenant = DateTime.now();
    final debut = switch (_periode) {
      _Periode.semaine => maintenant.subtract(const Duration(days: 7)),
      _Periode.mois    => maintenant.subtract(const Duration(days: 30)),
      _Periode.tout    => null,
    };
    bool dedans(DateTime d) => debut == null || !d.isBefore(debut);
    final paris = b.bets.where((x) => dedans(x.createdAt)).toList();
    final combines = b.combines.where((x) => dedans(x.createdAt)).toList();
    final n = paris.length + combines.length;
    final enCours = paris.where((x) => x.result == null).length + combines.where((x) => x.result == null).length;
    // Misé : les mises, et les couvertures enregistrées.
    final mise = paris.fold<double>(0, (t, x) => t + x.stakedAmount + (x.couvertureEnregistree?.mise ?? 0))
        + combines.fold<double>(0, (t, x) => t + x.stakedAmount + (x.couvertureEnregistree?.mise ?? 0));
    final net = paris.fold<double>(0, (t, x) => t + (x.resultatNet ?? x.profit ?? 0))
        + combines.fold<double>(0, (t, x) => t + (x.resultatNet ?? 0));
    // La liste reçue s'arrête avant le début de la période : le bilan ne
    // porte que sur ce qu'elle contient.
    final plusAncien = b.bets.isEmpty ? null : b.bets.map((x) => x.createdAt).reduce((a, c) => a.isBefore(c) ? a : c);
    final partiel = b.historiqueTronque && (debut == null || (plusAncien != null && plusAncien.isAfter(debut)));
    final devise = nomDevise(b.currency);

    Widget chiffre(String libelle, String valeur, {Color? couleur, String? sous}) => Expanded(
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(libelle, style: TextStyle(color: context.cl.textM, fontSize: 11)),
        const SizedBox(height: 2),
        Text(valeur, maxLines: 1, overflow: TextOverflow.ellipsis,
          style: TextStyle(color: couleur ?? context.cl.textP, fontSize: 14, fontWeight: FontWeight.w800)),
        if (sous != null)
          Text(sous, maxLines: 1, overflow: TextOverflow.ellipsis,
            style: TextStyle(color: context.cl.textM, fontSize: 11)),
      ]),
    );

    return Container(
      key: const Key('bankroll-bilan-periode'),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: context.cl.surface,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: context.cl.border, width: 0.5)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Expanded(child: Text(tr(context, "Mes paris"),
            style: TextStyle(color: context.cl.textP, fontSize: 15, fontWeight: FontWeight.w700))),
          for (final (p, libelle) in [
            (_Periode.semaine, tr(context, "7 j")),
            (_Periode.mois, tr(context, "30 j")),
            (_Periode.tout, tr(context, "Tout")),
          ])
            Padding(
              padding: const EdgeInsets.only(left: 6),
              child: ChoiceChip(
                key: Key('bilan-periode-${p.name}'),
                label: Text(libelle),
                selected: _periode == p,
                showCheckmark: false,
                visualDensity: VisualDensity.compact,
                labelStyle: TextStyle(fontSize: 12, fontWeight: FontWeight.w700,
                  color: _periode == p ? context.cl.accent : context.cl.textS),
                onSelected: (_) => setState(() => _periode = p),
              ),
            ),
        ]),
        const SizedBox(height: 12),
        Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          chiffre(tr(context, "Paris"), '$n',
            sous: enCours > 0 ? tr(context, "{arg0} en cours", [enCours]) : null),
          chiffre(tr(context, "Misé"), '${montantExact(mise)} $devise'),
          chiffre(tr(context, "Résultat net"), '${net > 0 ? '+' : ''}${montantExact(net)} $devise',
            couleur: net > 0 ? context.cl.success : net < 0 ? context.cl.error : null),
        ]),
        if (partiel) ...[
          const SizedBox(height: 8),
          Text(tr(context, "Sur les {arg0} paris les plus récents.", [b.parisAffiches]),
            key: const Key('bilan-periode-partiel'),
            style: TextStyle(color: context.cl.textM, fontSize: 11)),
        ],
      ]),
    );
  }
}

// ── Résumé hebdomadaire ───────────────────────────────────────────────────────
class _WeeklySummary extends StatelessWidget {
  final BankrollData bankroll;
  const _WeeklySummary({required this.bankroll});

  @override
  Widget build(BuildContext context) {
    // Les sept derniers jours d'après la date du **règlement**, combinés et
    // couvertures compris, sur tout l'historique (27 novembre 2026).
    //
    // L'écran retenait les paris posés dans la semaine, parmi les cinquante
    // reçus, sans les combinés ni les couvertures : un pari posé il y a dix
    // jours et gagné hier n'y entrait pas, et une mise couverte y comptait sa
    // perte sans le gain de sa couverture.
    final semaine = bankroll.semaine(DateTime.now());
    if (semaine.vide) return const SizedBox.shrink();

    final wins     = semaine.gagnes;
    final decisive = semaine.gagnes + semaine.perdus;
    final profit   = semaine.profit;
    final isGain   = profit >= 0;
    // Même règle que le bandeau du haut : le taux passe par `BilanParis`.
    //
    // Cette ligne repliait sur « 0 » quand rien n'était tranché — « 0 %
    // réussite » sur une semaine où aucun pari n'a encore de résultat — et
    // annonçait « 100 % » dès le premier gagné. Sur une fenêtre de sept
    // jours, l'échantillon est presque toujours sous le seuil : c'est
    // justement là que le pourcentage trompe le plus.
    final bilanSemaine = BilanParis(
      suivis:   semaine.paris,
      gagnes:   wins,
      perdus:   semaine.perdus,
      tauxBrut: decisive > 0 ? wins / decisive * 100 : 0.0,
      serie:    0,
    );
    final taux = bilanSemaine.taux;

    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: context.cl.surface,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: context.cl.border, width: 0.5)),
      child: Row(children: [
        Container(
          width: 38, height: 38,
          decoration: BoxDecoration(
            color: context.cl.info.withValues(alpha: 0.12),
            borderRadius: BorderRadius.circular(10)),
          child: Icon(Icons.calendar_view_week_rounded,
              color: context.cl.info, size: 18)),
        const SizedBox(width: 12),
        Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(tr(context, "Cette semaine"),
            style: TextStyle(color: context.cl.textP, fontSize: 13, fontWeight: FontWeight.w700)),
          const SizedBox(height: 2),
          // Sans taux affichable, on s'en tient aux comptes bruts : ils
          // informent sans prétendre à une mesure. Les pluriels suivent le
          // nombre — « 1 paris · 1 gagnés » se lisait mal.
          if (semaine.paris > 0)
            Text(
              tr(context, "Paris : {arg0} · Gagnés : {arg1}{arg2}", [semaine.paris, wins, taux == null ? "" : tr(context, " · {arg0}% de réussite", [taux.toStringAsFixed(0)])]),
              key: const Key('semaine-paris'),
              style: TextStyle(color: context.cl.textM, fontSize: 11)),
          // Un combiné n'entre pas dans le taux de réussite, qui juge les
          // sélections simples : il a sa ligne.
          if (semaine.combines > 0)
            Text(
              tr(context, "Combinés : {arg0} · Gagnés : {arg1}", [semaine.combines, semaine.combinesGagnes]),
              key: const Key('semaine-combines'),
              style: TextStyle(color: context.cl.textM, fontSize: 11)),
        ])),
        Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
          Text(
            '${isGain ? '+' : ''}${montantExact(profit)} ${nomDevise(bankroll.currency)}',
            key: const Key('semaine-profit'),
            style: TextStyle(
              color: isGain ? context.cl.success : context.cl.error,
              fontSize: 13, fontWeight: FontWeight.w700)),
          Text(tr(context, "cette semaine"), style: TextStyle(color: context.cl.textM, fontSize: 11)),
        ]),
      ]),
    );
  }
}

// ── Alerte discipline ─────────────────────────────────────────────────────────
class _DisciplineReminder extends StatelessWidget {
  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
    decoration: BoxDecoration(
      color: context.cl.warning.withValues(alpha: 0.06),
      borderRadius: BorderRadius.circular(10),
      border: Border.all(color: context.cl.warning.withValues(alpha: 0.2), width: 0.8)),
    child: Row(children: [
      Icon(Icons.shield_rounded, color: context.cl.warning, size: 15),
      const SizedBox(width: 8),
      // Disait « Ne mise jamais plus sur le bookmaker. » Le conseil reste —
      // c'est un garde-fou, et le retirer pour éviter un mot serait un
      // mauvais échange. Seule la mention de l'opérateur part : PronoWin
      // calcule une mise et en tient le registre, il ne la place nulle part,
      // et un build destiné à Google Play n'a pas à désigner un guichet de
      // paris.
      // « Respecte toujours la mise calculée » donnait un ordre au nom d'un
      // calcul qui n'est pas une science : une part fixe du capital selon la
      // note que l'analyste a cochée. Le garde-fou utile — ne pas dépasser —
      // reste ; l'injonction de s'y conformer, non. Un repère qu'on présente
      // comme un plafond se discute ; un ordre, non.
      Expanded(child: Text(
        tr(context, "La mise suggérée est un plafond, pas une consigne : ne la dépasse pas."),
        style: TextStyle(color: context.cl.textS, fontSize: 11, height: 1.4),
      )),
    ]),
  );
}

// ── Filtres ───────────────────────────────────────────────────────────────────
class _FilterRow extends StatelessWidget {
  final _BetFilter   filter;
  final int pending, wins, losses, refunded, combines, total;
  final ValueChanged<_BetFilter> onFilter;

  const _FilterRow({
    required this.filter,
    required this.pending,
    required this.wins,
    required this.losses,
    required this.refunded,
    this.combines = 0,
    required this.total,
    required this.onFilter,
  });

  @override
  Widget build(BuildContext context) {
    final items = [
      (_BetFilter.all,     tr(context, "Tous"),      total,   context.cl.textM),
      (_BetFilter.pending, tr(context, "En attente"), pending, context.cl.warning),
      (_BetFilter.win,     tr(context, "Gagnés"),    wins,    context.cl.success),
      (_BetFilter.loss,    tr(context, "Perdus"),    losses,  context.cl.error),
      // Masqué tant qu'il n'y en a aucun : un onglet toujours à zéro occupe la
      // largeur d'un écran étroit pour ne rien apprendre.
      if (refunded > 0)
        (_BetFilter.refunded, tr(context, "Remboursés"), refunded, context.cl.textM),
      if (combines > 0)
        (_BetFilter.combines, tr(context, "Combinés"), combines, context.cl.info),
    ];

    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      child: Row(children: items.map((item) {
        final (f, label, count, color) = item;
        final sel = filter == f;
        return GestureDetector(
          onTap: () {
            HapticFeedback.selectionClick();
            onFilter(f);
          },
          child: AnimatedContainer(
            duration: const Duration(milliseconds: 180),
            margin: const EdgeInsets.only(right: 8),
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
            decoration: BoxDecoration(
              color: sel ? color.withValues(alpha: 0.15) : context.cl.surface,
              borderRadius: BorderRadius.circular(20),
              border: Border.all(
                color: sel ? color : context.cl.border,
                width: sel ? 1.2 : 0.5)),
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              Text(label, style: TextStyle(
                color: sel ? color : context.cl.textS,
                fontSize: 12,
                fontWeight: sel ? FontWeight.w700 : FontWeight.w500)),
              if (count > 0) ...[
                const SizedBox(width: 5),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
                  decoration: BoxDecoration(
                    color: sel ? color.withValues(alpha: 0.2) : context.cl.border,
                    borderRadius: BorderRadius.circular(10)),
                  child: Text('$count', style: TextStyle(
                    color: sel ? color : context.cl.textM,
                    fontSize: 11, fontWeight: FontWeight.w700)),
                ),
              ],
            ]),
          ),
        );
      }).toList()),
    );
  }
}

// ── Etat vide filtre ──────────────────────────────────────────────────────────
class _EmptyFilter extends StatelessWidget {
  final _BetFilter filter;
  const _EmptyFilter({required this.filter});

  @override
  Widget build(BuildContext context) {
    final label = switch (filter) {
      _BetFilter.pending => tr(context, "Aucun pari en attente"),
      _BetFilter.win     => tr(context, "Aucun pari gagné pour l'instant"),
      _BetFilter.loss    => tr(context, "Aucun pari perdu 🎉"),
      _BetFilter.refunded => tr(context, "Aucun pari remboursé"),
      _BetFilter.combines => tr(context, "Aucun combiné"),
      _BetFilter.all     => tr(context, "Aucun pari enregistré"),
    };
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(vertical: 32),
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        Icon(Icons.inbox_rounded, color: context.cl.textM, size: 36),
        const SizedBox(height: 10),
        Text(label, style: TextStyle(color: context.cl.textS, fontSize: 13)),
      ]),
    );
  }
}

// ── Carte solde ───────────────────────────────────────────────────────────────
class _BalanceCard extends StatelessWidget {
  final BankrollData bankroll;

  /// Résultat net réalisé — le seul des trois montants qui dit si l'on gagne.
  final double resultatNet;

  /// Ce qui est engagé sur des paris non tranchés, déjà sorti du disponible.
  final double misesEnCours;

  const _BalanceCard({
    required this.bankroll,
    required this.resultatNet,
    required this.misesEnCours,
  });

  @override
  Widget build(BuildContext context) {
    final isProfit    = resultatNet >= 0;
    final profitColor = isProfit ? context.cl.success : context.cl.error;

    // Le capital, c'est ce qui est disponible **plus** ce qui est en jeu.
    //
    // La barre mesurait `disponible / budget` : poser un pari la faisait
    // reculer, comme si l'argent avait été perdu. Il a seulement changé de
    // poche.
    final capital = bankroll.currentBalance + misesEnCours;
    final pct     = bankroll.totalBudget > 0
        ? (capital / bankroll.totalBudget).clamp(0.0, 2.0)
        : 0.0;

    final d = nomDevise(bankroll.currency);

    // Lue widget par widget, la carte donnait « Solde actuel », « 12 500 »,
    // « FCFA », « Budget total », « 10 000 », « FCFA », « +2 500 », « 125 % du
    // budget » : huit fragments dont aucun ne dit lequel est quoi, sur l'écran
    // où l'utilisateur suit son argent.
    final annonce = tr(context, "Disponible {arg0} {arg1}, sur un budget de {arg2} {arg3}. {arg4}Résultat net réalisé : {arg5} de {arg6} {arg7}.", [montantExact(bankroll.currentBalance), d, montantExact(bankroll.totalBudget), d, misesEnCours > 0
            ? tr(context, "{arg0} {arg1} engagés sur des paris en cours. ", [montantExact(misesEnCours), d])
            : '', isProfit ? tr(context, "bénéfice") : tr(context, "perte"), montantExact(resultatNet.abs()), d]);

    return Semantics(
      label: annonce,
      excludeSemantics: true,
      child: Container(
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        gradient: LinearGradient(
          colors: [
            context.cl.success.withValues(alpha: 0.15),
            context.cl.success.withValues(alpha: 0.04),
          ],
          begin: Alignment.topLeft, end: Alignment.bottomRight),
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: context.cl.success.withValues(alpha: 0.25), width: 0.8),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        // `Wrap` et non `Row` : « 1 015 500 FCFA » en 28 px et la colonne du
        // budget ne tiennent pas côte à côte sur 360 px — 10 px de trop à
        // taille normale, 250 à 180 %. Le budget passe alors dessous.
        Wrap(
          alignment: WrapAlignment.spaceBetween,
          crossAxisAlignment: WrapCrossAlignment.end,
          spacing: 12,
          runSpacing: 10,
          children: [
          Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            // « Solde actuel » ne disait pas que les mises en cours en sont
            // déjà sorties. « Disponible » le dit.
            Text(tr(context, "Disponible"), style: TextStyle(
                color: context.cl.textM, fontSize: 12, fontWeight: FontWeight.w500)),
            const SizedBox(height: 4),
            Text(
              '${montantExact(bankroll.currentBalance)} $d',
              style: TextStyle(
                color: context.cl.textP, fontSize: 28,
                fontWeight: FontWeight.w700, letterSpacing: -0.5)),
          ]),
          // Aligné à gauche : quand il passe sous le disponible, un bloc
          // aligné à droite flottait au milieu de la carte.
          Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(tr(context, "Budget total"), style: TextStyle(color: context.cl.textM, fontSize: 11)),
            const SizedBox(height: 2),
            Text(
              '${montantExact(bankroll.totalBudget)} $d',
              style: TextStyle(color: context.cl.textS, fontSize: 13, fontWeight: FontWeight.w600)),
            // L'engagé n'apparaissait nulle part : cet argent semblait avoir
            // disparu du disponible sans explication.
            if (misesEnCours > 0) ...[
              const SizedBox(height: 4),
              Text(
                key: const Key('bankroll-engage'),
                tr(context, "{arg0} {arg1} engagés", [montantExact(misesEnCours), d]),
                style: TextStyle(
                    color: context.cl.warning, fontSize: 11,
                    fontWeight: FontWeight.w600)),
            ],
          ]),
        ]),
        const SizedBox(height: 16),
        ClipRRect(
          borderRadius: BorderRadius.circular(4),
          child: TweenAnimationBuilder<double>(
            tween: Tween(begin: 0, end: pct.clamp(0.0, 1.0)),
            duration: const Duration(milliseconds: 900),
            curve: Curves.easeOutCubic,
            builder: (_, v, _) => LinearProgressIndicator(
              value: v,
              minHeight: 6,
              backgroundColor: context.cl.success.withValues(alpha: 0.12),
              valueColor: AlwaysStoppedAnimation<Color>(
                  pct >= 1 ? context.cl.success : context.cl.warning),
            ),
          ),
        ),
        const SizedBox(height: 10),
        Row(children: [
          Icon(isProfit ? Icons.trending_up_rounded : Icons.trending_down_rounded,
              color: profitColor, size: 15),
          const SizedBox(width: 4),
          // Nommé, parce que trois montants différents cohabitent sur cette
          // carte et que celui-ci est le seul qui parle de gain ou de perte.
          Expanded(child: Text(
            key: const Key('bankroll-resultat-net'),
            tr(context, "{arg0}{arg1} {arg2} de résultat net", [isProfit ? '+' : '', montantExact(resultatNet), d]),
            style: TextStyle(
                color: profitColor, fontSize: 13, fontWeight: FontWeight.w700))),
          Text(
            tr(context, "{arg0}% du budget", [(pct * 100).toStringAsFixed(0)]),
            style: TextStyle(color: context.cl.textM, fontSize: 11)),
        ]),
      ]),
    ));
  }
}

// ── Chip stat ─────────────────────────────────────────────────────────────────
class _StatChip extends StatelessWidget {
  final String label, value;
  final IconData icon;
  final Color color;
  const _StatChip({required this.label, required this.value, required this.icon, required this.color});

  @override
  // La valeur précède le libellé à l'écran, ce qui est bon visuellement mais
  // s'annonce à l'envers : « 12 » puis « Paris gagnés ». On rétablit l'ordre
  // pour la voix.
  Widget build(BuildContext context) => Semantics(
    label: '$label : $value',
    excludeSemantics: true,
    child: Container(
    padding: const EdgeInsets.all(12),
    decoration: BoxDecoration(
      color: context.cl.surface,
      borderRadius: BorderRadius.circular(14),
      border: Border.all(color: color.withValues(alpha: 0.2), width: 0.8)),
    child: Column(children: [
      Icon(icon, color: color, size: 18),
      const SizedBox(height: 6),
      Text(value, style: TextStyle(
          color: context.cl.textP, fontSize: 16, fontWeight: FontWeight.w700)),
      Text(label, style: TextStyle(color: context.cl.textM, fontSize: 11)),
    ]),
  ));
}

// ── Carte pari ────────────────────────────────────────────────────────────────
// ── Vue setup ─────────────────────────────────────────────────────────────────
class _SetupView extends StatelessWidget {
  final VoidCallback onSetup;
  const _SetupView({required this.onSetup});

  @override
  Widget build(BuildContext context) {
    return SafeArea(child: Column(children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
        child: Row(children: [
          Container(
            width: 32, height: 32,
            decoration: BoxDecoration(
              gradient: LinearGradient(
                colors: AppColors.degradeSucces),
              borderRadius: BorderRadius.circular(9)),
            child: const Icon(Icons.account_balance_wallet_rounded,
                color: Colors.white, size: 17)),
          const SizedBox(width: 10),
          RichText(text: TextSpan(
            style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700,
                color: context.cl.textP),
            children: [
              TextSpan(text: 'Bank'),
              TextSpan(text: 'roll', style: TextStyle(color: context.cl.success)),
            ],
          )),
        ]),
      ),
      Expanded(child: Center(child: Padding(
        padding: const EdgeInsets.all(32),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Container(
            width: 90, height: 90,
            decoration: BoxDecoration(
              color:  context.cl.success.withValues(alpha: 0.1),
              shape:  BoxShape.circle,
              border: Border.all(color: context.cl.success.withValues(alpha: 0.3))),
            child: Icon(Icons.savings_rounded,
                color: context.cl.success, size: 44)),
          const SizedBox(height: 24),
          Text(tr(context, "Configure ta bankroll"), style: TextStyle(
              color: context.cl.textP, fontSize: 20, fontWeight: FontWeight.w700)),
          const SizedBox(height: 10),
          // Le mot est expliqué là où il apparaît pour la première fois.
          //
          // Ce paragraphe employait « bankroll » trois fois — dont « la
          // discipline bankroll » — sans jamais dire ce que c'était. Il
          // expliquait la fonction avec le terme que la fonction doit
          // justement apprendre.
          //
          // Il promettait aussi des mises « optimales ». La suggestion vaut
          // une part fixe du solde selon la note de l'analyste : ni
          // probabilité, ni cote, aucune optimisation. C'est le même mot de
          // trop que le « Kelly simplifié » déjà retiré du service — et la
          // liste juste en dessous, elle, le disait déjà correctement.
          Text(
            tr(context, "Ta bankroll, c'est l'argent que tu réserves aux paris. Tu fixes ce budget une fois, et PronoWin te suggère ensuite une part à miser — plus large quand la confiance de l'analyste est élevée — puis suit ce qu'il devient."),
            style: TextStyle(color: context.cl.textS, fontSize: 14, height: 1.55),
            textAlign: TextAlign.center),
          const SizedBox(height: 32),
          _features(context),
          const SizedBox(height: 32),
          GestureDetector(
            onTap: onSetup,
            child: Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(vertical: 16),
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  colors: AppColors.degradeSucces),
                borderRadius: BorderRadius.circular(16),
                boxShadow: [BoxShadow(
                  color: context.cl.success.withValues(alpha: 0.4),
                  blurRadius: 16, offset: const Offset(0, 6))]),
              child:  Center(child: Text(tr(context, "Définir mon budget"),
                style: TextStyle(color: Colors.white, fontSize: 16,
                    fontWeight: FontWeight.w700))),
            ),
          ),
        ]).animate().fadeIn(duration: 400.ms)
          .scale(begin: const Offset(0.9, 0.9), duration: 400.ms,
              curve: Curves.easeOutCubic),
      ))),
    ]));
  }

  Widget _features(BuildContext context) {
    final items = [
      (Icons.bolt_rounded,       tr(context, "Mises calculées selon ton solde et la confiance")),
      // Pas « en temps réel » : la synchronisation tourne toutes les 15 min.
      // Les scores, eux, se rafraîchissent toutes les 30–45 s — d'où la
      // formulation différente sur l'écran d'onboarding des résultats.
      (Icons.auto_graph_rounded, tr(context, "Rentabilité et taux de réussite mis à jour à chaque résultat")),
      (Icons.update_rounded,     tr(context, "Solde mis à jour automatiquement à chaque résultat")),
      (Icons.shield_rounded,     tr(context, "Rappel de discipline après chaque mise confirmée")),
    ];
    return Column(children: items.map((i) => Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Row(children: [
        Icon(i.$1, color: context.cl.success, size: 18),
        const SizedBox(width: 12),
        Expanded(child: Text(i.$2,
          style: TextStyle(color: context.cl.textS, fontSize: 13))),
      ]),
    )).toList());
  }
}

// ── Bottom sheet budget ───────────────────────────────────────────────────────
class _BudgetSheet extends ConsumerStatefulWidget {
  final BankrollData? existing;

  /// Réinitialiser le solde, depuis les réglages.
  ///
  /// Le geste vivait en pleine page, pleine largeur et cerclé de rouge, entre
  /// le bilan et les filtres. Il est ici parce que c'est un réglage de la
  /// bankroll, au même titre que le budget — et parce qu'une action qui efface
  /// un suivi pour trente jours n'a pas à se trouver sous le pouce de
  /// quelqu'un qui parcourt ses paris.
  final VoidCallback? onReset;

  const _BudgetSheet({this.existing, this.onReset});
  @override
  ConsumerState<_BudgetSheet> createState() => _BudgetSheetState();
}

class _BudgetSheetState extends ConsumerState<_BudgetSheet> {
  final _ctrl    = TextEditingController();
  String _currency = 'XOF';
  bool   _loading  = false;
  String? _error;

  static const _currencies = ['XOF', 'XAF', 'GNF', 'EUR'];

  // Presets adaptés à la devise
  List<int> get _presets => switch (_currency) {
    'EUR' => [10, 25, 50, 100, 250],
    'GNF' => [50000, 100000, 250000, 500000, 1000000],
    _     => [5000, 10000, 25000, 50000, 100000],
  };

  /// Des paris sont enregistrés : la devise ne change plus, les montants ne
  /// se convertissent pas (100 000 XOF devenaient 100 000 EUR).
  bool get _deviseFixee => widget.existing?.bets.isNotEmpty ?? false;

  @override
  void initState() {
    super.initState();
    if (widget.existing != null) {
      _ctrl.text = widget.existing!.totalBudget.toStringAsFixed(0);
      _currency  = widget.existing!.currency;
    }
  }

  @override
  void dispose() { _ctrl.dispose(); super.dispose(); }

  Future<void> _save() async {
    final amount = double.tryParse(_ctrl.text.replaceAll(' ', ''));
    if (amount == null || amount < 100) {
      setState(() => _error = tr(context, "Entrez un montant valide (min 100)"));
      return;
    }
    setState(() { _loading = true; _error = null; });
    try {
      final dio = ref.read(dioProvider);
      await dio.post('/bankroll/budget',
          data: {'total_budget': amount, 'currency': _currency});
      if (!mounted) return;
      ref.invalidate(bankrollProvider);
      Navigator.pop(context);
    } catch (e) {
      // Le message du serveur, pas le texte de l'exception Dio.
      final message = e is DioException ? (e.response?.data?['message'] as String?) : null;
      setState(() {
        _error = message ?? tr(context, "Budget non enregistré. Vérifie ta connexion et réessaie.");
        _loading = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: BoxDecoration(
        color:  context.cl.surface,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(24))),
      padding: EdgeInsets.fromLTRB(20, 16, 20,
          MediaQuery.of(context).viewInsets.bottom + 24),
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        Container(width: 40, height: 4,
          decoration: BoxDecoration(
            color: context.cl.border,
            borderRadius: BorderRadius.circular(2))),
        const SizedBox(height: 18),

        Text(widget.existing == null ? tr(context, "Définir ton budget") : tr(context, "Modifier le budget"),
          style: TextStyle(color: context.cl.textP, fontSize: 17,
              fontWeight: FontWeight.w700)),
        const SizedBox(height: 4),
        Text(tr(context, "Ce montant sert de référence pour calculer les mises suggérées."),
          style: TextStyle(color: context.cl.textM, fontSize: 12),
          textAlign: TextAlign.center),

        const SizedBox(height: 20),

        // Devise d'abord pour adapter les presets
        Row(children: [
          Text(tr(context, "Devise :"), style: TextStyle(color: context.cl.textM, fontSize: 13)),
          const SizedBox(width: 12),
          ...(_deviseFixee ? [_currency] : _currencies).map((c) => GestureDetector(
            onTap: _deviseFixee ? null : () {
              HapticFeedback.selectionClick();
              setState(() { _currency = c; _ctrl.clear(); });
            },
            child: AnimatedContainer(
              duration: const Duration(milliseconds: 180),
              margin: const EdgeInsets.only(right: 8),
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
              decoration: BoxDecoration(
                color:  _currency == c
                    ? context.cl.success.withValues(alpha: 0.15)
                    : Colors.transparent,
                borderRadius: BorderRadius.circular(20),
                border: Border.all(
                  color: _currency == c ? context.cl.success : context.cl.border,
                  width: 0.8)),
              child: Text(libelleChoixDevise(c), style: TextStyle(
                color:      _currency == c ? context.cl.success : context.cl.textM,
                fontSize:   12,
                fontWeight: _currency == c ? FontWeight.w700 : FontWeight.w400)),
            ),
          )),
        ]),
        if (_deviseFixee) ...[
          const SizedBox(height: 6),
          Align(
            alignment: Alignment.centerLeft,
            child: Text(tr(context, "La devise est fixée par tes paris enregistrés."),
              style: TextStyle(color: context.cl.textM, fontSize: 12)),
          ),
        ],

        const SizedBox(height: 14),

        // Montant
        TextField(
          controller:   _ctrl,
          keyboardType: TextInputType.number,
          style:        TextStyle(color: context.cl.textP, fontSize: 18,
              fontWeight: FontWeight.w700),
          decoration: InputDecoration(
            hintText:  _currency == 'EUR' ? tr(context, "Ex: 50") : tr(context, "Ex: 50 000"),
            hintStyle: TextStyle(color: context.cl.textM, fontWeight: FontWeight.w400),
            prefixIcon: Icon(Icons.account_balance_wallet_rounded,
                color: context.cl.success, size: 20),
            suffixText:  _currency,
            suffixStyle: TextStyle(color: context.cl.success, fontWeight: FontWeight.w700),
            filled: true, fillColor: context.cl.bg,
            border: OutlineInputBorder(
              borderRadius: BorderRadius.circular(14),
              borderSide: BorderSide(color: context.cl.border)),
            focusedBorder: OutlineInputBorder(
              borderRadius: BorderRadius.circular(14),
              borderSide: BorderSide(color: context.cl.success, width: 1.5)),
            enabledBorder: OutlineInputBorder(
              borderRadius: BorderRadius.circular(14),
              borderSide: BorderSide(color: context.cl.border)),
          ),
        ),

        const SizedBox(height: 12),

        // Presets adaptés à la devise
        Wrap(spacing: 8, runSpacing: 6, children: _presets.map((p) => GestureDetector(
          onTap: () => setState(() => _ctrl.text = '$p'),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
            decoration: BoxDecoration(
              color:  context.cl.success.withValues(alpha: 0.08),
              borderRadius: BorderRadius.circular(20),
              border: Border.all(color: context.cl.success.withValues(alpha: 0.3))),
            child: Text(montantExact(p.toDouble()),
              style: TextStyle(color: context.cl.success, fontSize: 12,
                  fontWeight: FontWeight.w600)),
          ),
        )).toList()),

        if (_error != null) ...[
          const SizedBox(height: 10),
          Text(_error!, style: TextStyle(color: context.cl.error, fontSize: 12)),
        ],

        const SizedBox(height: 20),

        GestureDetector(
          onTap: _loading ? null : _save,
          child: AnimatedContainer(
            duration: const Duration(milliseconds: 200),
            width: double.infinity, height: 52,
            decoration: BoxDecoration(
              gradient: LinearGradient(
                  colors: AppColors.degradeSucces),
              borderRadius: BorderRadius.circular(14),
              boxShadow: [BoxShadow(
                color: context.cl.success.withValues(alpha: 0.35),
                blurRadius: 12, offset: const Offset(0, 5))]),
            child: Center(child: _loading
                ? const CircularProgressIndicator(color: Colors.white, strokeWidth: 2)
                :  Text(tr(context, "Enregistrer"), style: TextStyle(
                    color: Colors.white, fontSize: 16, fontWeight: FontWeight.w700))),
          ),
        ),
        // Réinitialiser : proposé seulement si une bankroll existe déjà, et
        // présenté comme ce qu'il est — discret, et suivi de ses conséquences.
        if (widget.existing != null && widget.onReset != null) ...[
          const SizedBox(height: 18),
          Divider(color: context.cl.border, height: 1),
          const SizedBox(height: 14),
          GestureDetector(
            onTap: () {
              Navigator.pop(context);
              widget.onReset!();
            },
            behavior: HitTestBehavior.opaque,
            child: Row(children: [
              Icon(Icons.refresh_rounded, color: context.cl.textM, size: 17),
              const SizedBox(width: 9),
              Expanded(child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(tr(context, "Réinitialiser le solde"),
                    style: TextStyle(
                      color: context.cl.textS, fontSize: 14,
                      fontWeight: FontWeight.w600)),
                  const SizedBox(height: 2),
                  Text(
                    tr(context, "Repart du budget, moins les mises en jeu. Une fois tous les 30 jours."),
                    style: TextStyle(color: context.cl.textM, fontSize: 12)),
                ])),
            ]),
          ),
        ],
      ]),
    );
  }
}

// ── Shimmer ───────────────────────────────────────────────────────────────────
class _BankrollShimmer extends StatefulWidget {
  const _BankrollShimmer();
  @override
  State<_BankrollShimmer> createState() => _BankrollShimmerState();
}
class _BankrollShimmerState extends State<_BankrollShimmer>
    with SingleTickerProviderStateMixin {
  late AnimationController _ctrl;
  late Animation<double>   _anim;
  @override
  void initState() {
    super.initState();
    _ctrl = AnimationController(vsync: this, duration: 900.ms);
    _anim = Tween<double>(begin: 0.3, end: 0.7)
        .animate(CurvedAnimation(parent: _ctrl, curve: Curves.easeInOut));
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    // Boucle infinie : coupée si l'utilisateur a réduit les animations.
    // Ce hook est aussi rappelé quand le réglage système change.
    context.boucler(_ctrl, reverse: true);
  }
  @override
  void dispose() { _ctrl.dispose(); super.dispose(); }

  @override
  Widget build(BuildContext context) => AnimatedBuilder(
    animation: _anim,
    builder: (_, _) => Padding(
      padding: const EdgeInsets.fromLTRB(16, 60, 16, 0),
      child: Column(children: [
        Container(
          height: 140,
          decoration: BoxDecoration(
            color: context.cl.surface.withValues(alpha: _anim.value),
            borderRadius: BorderRadius.circular(20))),
        const SizedBox(height: 16),
        Container(
          height: 120,
          decoration: BoxDecoration(
            color: context.cl.surface.withValues(alpha: _anim.value),
            borderRadius: BorderRadius.circular(16))),
        const SizedBox(height: 16),
        Row(children: List.generate(3, (_) => Expanded(child: Container(
          margin: const EdgeInsets.symmetric(horizontal: 5),
          height: 80,
          decoration: BoxDecoration(
            color: context.cl.surface.withValues(alpha: _anim.value),
            borderRadius: BorderRadius.circular(14)))))),
      ]),
    ),
  );
}

// ── Error ─────────────────────────────────────────────────────────────────────
class _ErrorState extends StatelessWidget {
  final VoidCallback onRetry;
  const _ErrorState({required this.onRetry});
  @override
  Widget build(BuildContext context) => Center(child: Column(
    mainAxisSize: MainAxisSize.min,
    children: [
      Icon(Icons.wifi_off_rounded, color: context.cl.textM, size: 42),
      const SizedBox(height: 12),
      Text(tr(context, "Impossible de charger"), style: TextStyle(color: context.cl.textP,
          fontWeight: FontWeight.w700)),
      const SizedBox(height: 16),
      TextButton(onPressed: onRetry,
          child:  Text(tr(context, "Réessayer"), style: TextStyle(color: context.cl.success))),
    ],
  ));
}

// ── Helpers ───────────────────────────────────────────────────────────────────
