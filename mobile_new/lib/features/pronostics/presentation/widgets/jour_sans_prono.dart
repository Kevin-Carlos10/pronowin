import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import 'package:pronowin/l10n/app_strings.dart';
import '../../../../core/network/dio_client.dart';
import '../../../../core/theme/app_theme.dart';
import '../../../../shared/widgets/bottom_nav_metrics.dart';
import '../../data/models/match_model.dart';
import '../../domain/entities/match_entity.dart';
import '../../domain/importance_ligues.dart';
import 'ligne_match_compacte.dart';
import 'match_card_widget.dart';

/// Un jour sans pronostic, ou sans match (26 décembre 2026).
///
/// Les 23, 24 et 25 décembre, l'onglet Pronos montrait un ballon et « Revenez
/// plus tard ! ». Il montre désormais ce qui vient : le prochain pronostic
/// déjà publié et les prochains matchs, avec le jour où ils se jouent.

/// Les matchs à venir dans les sept jours, par coup d'envoi. Une seule
/// requête : le serveur range les matchs pronostiqués avant les autres.
final programmeAVenirProvider = FutureProvider.autoDispose<List<MatchEntity>>((ref) async {
  final r = await ref.read(dioProvider).get('/pronostics', queryParameters: {
    'include_all': 'true',
    'status': 'upcoming',
    'date_filter': 'week',
    'limit': 50,
    'tz_offset': decalageUtcMinutes(),
  });
  final maintenant = DateTime.now();
  return ((r.data as Map<String, dynamic>)['data'] as List<dynamic>? ?? const [])
      .map((e) => MatchModel.fromJson(e as Map<String, dynamic>) as MatchEntity)
      .where((m) => m.status == MatchStatus.upcoming && m.matchDate.isAfter(maintenant))
      .toList()
    ..sort((a, b) => a.matchDate.compareTo(b.matchDate));
});

/// Les pronostics déjà publiés d'un autre jour que [jour], le plus proche
/// d'abord.
List<MatchEntity> prochainsPronostics(List<MatchEntity> aVenir, DateTime jour) =>
    aVenir.where((m) => m.hasPronostic && !DateUtils.isSameDay(m.matchDate, jour)).toList();

/// Les matchs du premier jour joué après [jour] (à défaut, du plus proche),
/// les grandes compétitions d'abord.
List<MatchEntity> matchsDuProchainJour(List<MatchEntity> aVenir, DateTime jour) {
  final autres = aVenir.where((m) => !DateUtils.isSameDay(m.matchDate, jour)).toList();
  if (autres.isEmpty) return const [];
  final prochain = (autres.where((m) => m.matchDate.isAfter(jour)).firstOrNull ?? autres.first).matchDate;
  return autres.where((m) => DateUtils.isSameDay(m.matchDate, prochain)).toList()
    ..sort((a, b) {
      final c = importanceLigue(a.league).compareTo(importanceLigue(b.league));
      return c != 0 ? c : a.matchDate.compareTo(b.matchDate);
    });
}

String _jour(BuildContext context, DateTime d) =>
    DateFormat('EEEE d MMMM', AppStrings.of(context).locale.languageCode).format(d);

/// La page entière : aucun match à montrer ce jour-là, ou aucun pronostic
/// quand on ne veut voir qu'eux.
class JourSansProno extends ConsumerWidget {
  final DateTime date;
  final bool estPremium;

  /// Les matchs du jour, quand la liste ne montrait que les pronostics.
  final int matchsDuJour;
  final VoidCallback? onToutVoir;

  /// Mène au jour choisi, dans la bande des dates.
  final void Function(DateTime) onVoirJour;
  final Future<void> Function() onRefresh;

  /// Combien de matchs compte un jour, si on le sait.
  final int? Function(DateTime) nombreDeMatchs;

  const JourSansProno({
    super.key,
    required this.date,
    required this.estPremium,
    required this.onVoirJour,
    required this.onRefresh,
    required this.nombreDeMatchs,
    this.matchsDuJour = 0,
    this.onToutVoir,
  });

  static const _maxPronostics = 2;
  static const _maxMatchs = 5;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final maintenant = DateTime.now();
    final aujourdhui = DateUtils.isSameDay(date, maintenant);
    final passe = !aujourdhui && date.isBefore(maintenant);
    // La suite du programme n'a pas de sens sous un jour passé.
    final aVenir = passe
        ? const <MatchEntity>[]
        : ref.watch(programmeAVenirProvider).valueOrNull ?? const <MatchEntity>[];
    final pronostics = prochainsPronostics(aVenir, date).take(_maxPronostics).toList();
    final matchs = matchsDuProchainJour(aVenir, date)
        .where((m) => !pronostics.contains(m)).take(_maxMatchs).toList();
    final jourSuivant = matchs.isEmpty ? null : matchs.first.matchDate;
    final total = jourSuivant == null ? null : nombreDeMatchs(jourSuivant);
    final sansProno = matchsDuJour > 0;

    return RefreshIndicator(
      color: AppColors.primary,
      onRefresh: () async {
        ref.invalidate(programmeAVenirProvider);
        await onRefresh();
      },
      child: ListView(
        key: const Key('jour-sans-prono'),
        physics: const AlwaysScrollableScrollPhysics(),
        padding: EdgeInsets.fromLTRB(margeEcran, 28, margeEcran, bottomNavSpace(context)),
        children: [
          Icon(sansProno ? Icons.analytics_outlined : Icons.event_busy_rounded, size: 34, color: context.cl.textM),
          const SizedBox(height: 12),
          Text(
            sansProno
                ? (aujourdhui ? tr(context, "Pas de pronostic aujourd'hui") : tr(context, "Pas de pronostic ce jour"))
                : (aujourdhui ? tr(context, "Pas de match aujourd'hui") : tr(context, "Pas de match ce jour-là")),
            textAlign: TextAlign.center,
            style: TextStyle(color: context.cl.textP, fontSize: 18, fontWeight: FontWeight.w700)),
          const SizedBox(height: 6),
          Text(
            pronostics.isNotEmpty || matchs.isNotEmpty
                ? tr(context, "En attendant, voici les prochains matchs.")
                : tr(context, "Choisis un autre jour en haut de l'écran."),
            textAlign: TextAlign.center,
            style: TextStyle(color: context.cl.textS, fontSize: 14, height: 1.4)),
          if (sansProno && onToutVoir != null)
            Padding(
              padding: const EdgeInsets.only(top: 14),
              child: Center(child: OutlinedButton(
                key: const Key('sans-prono-tout-voir'),
                onPressed: onToutVoir,
                child: Text(AppStrings.of(context).count(matchsDuJour,
                  one: "Voir le match du jour", other: "Voir les {arg0} matchs du jour"),
                  textAlign: TextAlign.center)))),
          if (pronostics.isNotEmpty) ...[
            _Titre(pronostics.length == 1
              ? tr(context, "Prochain pronostic") : tr(context, "Prochains pronostics")),
            for (final m in pronostics)
              MatchCardWidget(match: m, isPremiumUser: estPremium, showDate: true),
          ],
          if (jourSuivant != null) ...[
            _Titre(tr(context, "Matchs du {arg0}", [_jour(context, jourSuivant)])),
            BlocLignesMatch(matchs: matchs),
            Center(child: TextButton(
              key: const Key('sans-prono-voir-jour'),
              style: TextButton.styleFrom(foregroundColor: context.cl.accent, minimumSize: const Size(0, 44)),
              onPressed: () => onVoirJour(jourSuivant),
              child: Text(
                total != null && total > matchs.length
                    ? tr(context, "Voir les {arg0} matchs", [total])
                    : tr(context, "Ouvrir ce jour"),
                style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600)))),
          ],
        ],
      ),
    );
  }
}

/// En tête des matchs d'un jour à venir sans aucun pronostic : le dire, et
/// mener au prochain.
class AvisSansProno extends ConsumerWidget {
  final DateTime date;
  const AvisSansProno({super.key, required this.date});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final prochain = prochainsPronostics(
        ref.watch(programmeAVenirProvider).valueOrNull ?? const <MatchEntity>[], date).firstOrNull;
    final aujourdhui = DateUtils.isSameDay(date, DateTime.now());
    return Container(
      key: const Key('avis-sans-prono'),
      margin: const EdgeInsets.only(top: 4, bottom: 4),
      decoration: BoxDecoration(color: context.cl.surface, borderRadius: BorderRadius.circular(16),
        border: Border.all(color: context.cl.border, width: 0.5)),
      clipBehavior: Clip.antiAlias,
      child: Material(type: MaterialType.transparency, child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(aujourdhui ? tr(context, "Pas de pronostic aujourd'hui") : tr(context, "Pas de pronostic ce jour"),
                style: TextStyle(color: context.cl.textP, fontSize: 14, fontWeight: FontWeight.w700)),
              const SizedBox(height: 3),
              Text(tr(context, "Ouvre un match pour voir la forme et les statistiques des équipes."),
                style: TextStyle(color: context.cl.textS, fontSize: 13, height: 1.35)),
            ])),
          if (prochain != null) ...[
            Divider(height: 0.5, thickness: 0.5, color: context.cl.borderSoft),
            InkWell(
              key: const Key('avis-prochain-prono'),
              onTap: () => context.push('/pronostics/${prochain.id}', extra: prochain),
              child: Padding(
                padding: const EdgeInsets.fromLTRB(14, 11, 10, 11),
                child: Row(children: [
                  Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(prochain.isPremium
                        ? tr(context, "Prochain pronostic (Premium)") : tr(context, "Prochain pronostic"),
                      style: TextStyle(color: context.cl.textM, fontSize: 12, fontWeight: FontWeight.w600)),
                    const SizedBox(height: 2),
                    Text('${prochain.homeTeam} – ${prochain.awayTeam}',
                      style: TextStyle(color: context.cl.textP, fontSize: 14, fontWeight: FontWeight.w600)),
                    Text(DateFormat('EEEE d MMMM · HH:mm', AppStrings.of(context).locale.languageCode)
                        .format(prochain.matchDate),
                      style: TextStyle(color: context.cl.textS, fontSize: 12, height: 1.4)),
                  ])),
                  Icon(Icons.chevron_right_rounded, color: context.cl.textM, size: 22),
                ]))),
          ],
        ])),
    );
  }
}

class _Titre extends StatelessWidget {
  final String texte;
  const _Titre(this.texte);

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(2, 26, 2, 10),
    child: Semantics(header: true, child: Text(texte,
      style: TextStyle(color: context.cl.textP, fontSize: 15, fontWeight: FontWeight.w700))));
}
