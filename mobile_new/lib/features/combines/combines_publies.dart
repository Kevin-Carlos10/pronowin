import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import 'package:pronowin/l10n/app_strings.dart';

import '../../core/config/bookmaker_affiliation.dart';
import '../../core/config/sans_pari.dart';
import '../../core/network/dio_client.dart';
import '../../core/theme/app_theme.dart';
import '../../shared/utils/messages.dart';
import '../../shared/utils/premium_nav.dart';
import '../../shared/widgets/bottom_nav_metrics.dart';
import '../../shared/widgets/erreur_chargement.dart';
import '../auth/presentation/providers/auth_provider.dart';

/// Les combinés publiés par l'équipe, avec le code coupon 1xBet
/// (11 décembre 2026).
///
/// Décisions de l'utilisateur ce jour-là : un onglet « Combinés » dans Pronos
/// et une carte sur l'accueil ; le combiné visible par tous, le code coupon
/// réservé aux abonnés Premium ; toutes les versions de l'application, comme
/// le code promo. Le serveur n'envoie le code qu'aux abonnés : l'écran ne fait
/// que dire s'il est là. Sur iPhone sans pari (`sansPariProvider`), les cotes
/// restent cachées, comme partout ailleurs.

// ─── Les données ─────────────────────────────────────────────────────────────

bool _anglais(BuildContext context) => AppStrings.of(context).locale.languageCode == 'en';

DateTime? _date(Object? v) => v is String ? DateTime.tryParse(v)?.toLocal() : null;
double? _nombre(Object? v) => v is num ? v.toDouble() : null;

class SelectionPubliee {
  final String id;
  final String rencontre, rencontreEn;
  final String? selection, selectionEn;
  final double? cote;
  final bool verrouillee;
  final DateTime? coupEnvoi;
  final String? resultat;
  final String? matchId, statutMatch, score;
  final int? minute;

  const SelectionPubliee({
    required this.id, required this.rencontre, required this.rencontreEn, this.selection, this.selectionEn,
    this.cote, this.verrouillee = false, this.coupEnvoi, this.resultat, this.matchId, this.statutMatch,
    this.score, this.minute,
  });

  factory SelectionPubliee.depuisJson(Map<String, dynamic> j) => SelectionPubliee(
    id: j['id'] as String? ?? '',
    rencontre: j['rencontre'] as String? ?? '',
    rencontreEn: j['rencontre_en'] as String? ?? j['rencontre'] as String? ?? '',
    selection: j['selection'] as String?,
    selectionEn: j['selection_en'] as String?,
    cote: _nombre(j['cote']),
    verrouillee: j['verrouillee'] == true,
    coupEnvoi: _date(j['coup_envoi']),
    resultat: j['result'] as String?,
    matchId: j['match_id'] as String?,
    statutMatch: (j['statut_match'] as String?)?.toUpperCase(),
    score: j['score'] as String?,
    minute: (j['minute'] as num?)?.toInt(),
  );

  String rencontreDans(BuildContext context) => _anglais(context) ? rencontreEn : rencontre;
  String? selectionDans(BuildContext context) => _anglais(context) ? (selectionEn ?? selection) : selection;
  bool get enDirect => statutMatch == 'LIVE';
}

class CombinePublie {
  final String id, titre, titreEn;
  final String? analyse, analyseEn;
  final double? coteTotale;
  final DateTime? premierCoupEnvoi;
  /// a_venir | en_cours | gagne | perdu | rembourse
  final String etat;
  /// WIN | LOSS | PUSH, nul tant qu'il se joue.
  final String? result;
  final String? codeCoupon;
  final bool codeReservePremium;
  final List<SelectionPubliee> selections;

  const CombinePublie({
    required this.id, required this.titre, required this.titreEn, this.analyse, this.analyseEn, this.coteTotale,
    this.premierCoupEnvoi, required this.etat, this.result, this.codeCoupon, required this.codeReservePremium, required this.selections,
  });

  factory CombinePublie.depuisJson(Map<String, dynamic> j) => CombinePublie(
    id: j['id'] as String? ?? '',
    titre: j['titre'] as String? ?? '',
    titreEn: j['titre_en'] as String? ?? j['titre'] as String? ?? '',
    analyse: j['analyse'] as String?,
    analyseEn: j['analyse_en'] as String?,
    coteTotale: _nombre(j['cote_totale']),
    premierCoupEnvoi: _date(j['premier_coup_envoi']),
    etat: j['etat'] as String? ?? 'a_venir',
    result: j['result'] as String?,
    codeCoupon: j['code_coupon'] as String?,
    codeReservePremium: j['code_reserve_premium'] == true,
    selections: [
      for (final s in (j['selections'] as List? ?? const []))
        if (s is Map) SelectionPubliee.depuisJson(s.cast<String, dynamic>()),
    ],
  );

  String titreDans(BuildContext context) => _anglais(context) ? titreEn : titre;
  String? analyseDans(BuildContext context) {
    final a = _anglais(context) ? (analyseEn ?? analyse) : analyse;
    return a == null || a.trim().isEmpty ? null : a;
  }

  bool get aVenir => etat == 'a_venir';
  bool get regle => etat == 'gagne' || etat == 'perdu' || etat == 'rembourse';
}

/// Une section sans rien de neuf depuis ce délai disparaît de Pronos et de
/// l'accueil (25 décembre 2026) : un onglet « Aucun combiné pour l'instant »,
/// ou arrêté depuis dix jours, donnait l'impression d'une application
/// abandonnée. Elle revient dès la publication suivante.
const delaiSectionVivante = Duration(days: 7);

/// À jouer, ou joué il y a moins de [delaiSectionVivante].
bool combineRecent(CombinePublie c, {DateTime? maintenant}) {
  final debut = c.premierCoupEnvoi;
  if (c.aVenir || debut == null) return !c.regle;
  return debut.isAfter((maintenant ?? DateTime.now()).subtract(delaiSectionVivante));
}

/// L'onglet « Combinés » a-t-il quelque chose à montrer ? Non tant que la
/// réponse n'est pas arrivée : un onglet qui apparaît vaut mieux qu'un
/// onglet qui disparaît sous le doigt.
bool combinesVivants(List<CombinePublie>? combines) => combines?.any(combineRecent) ?? false;

/// Relu quand le compte change : le code n'arrive qu'à un abonné.
final combinesPubliesProvider = FutureProvider<List<CombinePublie>>((ref) async {
  ref.watch(authProvider.select((s) => s is AuthAuthenticated ? '${s.user.id}:${s.user.isPremium}' : ''));
  final r = await ref.read(dioProvider).get<Map<String, dynamic>>('/combines');
  return [
    for (final c in (r.data?['combines'] as List? ?? const []))
      if (c is Map) CombinePublie.depuisJson(c.cast<String, dynamic>()),
  ];
});

/// Le nom du partenaire, servi par `/config` (jamais écrit dans le code,
/// `affiliation_masquee_test.dart`) ; « notre partenaire » à défaut.
String _nomPartenaire(BuildContext context) =>
    BookmakerAffiliation.nom.trim().isNotEmpty ? BookmakerAffiliation.nom.trim() : tr(context, "notre partenaire");

String _cote(double v) => v.toStringAsFixed(2);

String _quand(DateTime d) => DateFormat('EEE d MMM · HH:mm').format(d);

String libelleEtatCombine(BuildContext context, String etat) => switch (etat) {
  'gagne' => tr(context, "gagné"),
  'perdu' => tr(context, "perdu"),
  'rembourse' => tr(context, "remboursé"),
  'en_cours' => tr(context, "en cours"),
  _ => tr(context, "à venir"),
};

Color couleurEtatCombine(BuildContext context, String etat) => switch (etat) {
  'gagne' => context.cl.success,
  'perdu' => context.cl.error,
  'rembourse' => context.cl.info,
  'en_cours' => context.cl.warning,
  _ => context.cl.info,
};

Color _couleurResultat(BuildContext context, String? r) => switch (r) {
  'WIN' => context.cl.success,
  'LOSS' => context.cl.error,
  'PUSH' => context.cl.info,
  _ => context.cl.textM,
};

String _libelleResultat(BuildContext context, String? r) => switch (r) {
  'WIN' => tr(context, "gagnée"),
  'LOSS' => tr(context, "perdue"),
  'PUSH' => tr(context, "remboursée"),
  _ => tr(context, "en attente"),
};

Widget _pastille(String texte, Color couleur, {Key? key}) => Container(
  key: key,
  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
  decoration: BoxDecoration(color: couleur.withValues(alpha: 0.14), borderRadius: BorderRadius.circular(8)),
  child: Text(texte, style: TextStyle(color: couleur, fontSize: 11, fontWeight: FontWeight.w700)),
);

/// Copie le code coupon et le dit.
Future<void> copierCodeCoupon(BuildContext context, String code) async {
  HapticFeedback.lightImpact();
  final message = tr(context, "Code coupon {arg0} copié", [code]);
  await Clipboard.setData(ClipboardData(text: code));
  if (context.mounted) afficherMessage(context, message, type: TypeMessage.succes, duree: const Duration(seconds: 2));
}

// ─── L'onglet « Combinés » de Pronos ─────────────────────────────────────────

class VueCombinesPublies extends ConsumerWidget {
  const VueCombinesPublies({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final etat = ref.watch(combinesPubliesProvider);
    return etat.when(
      loading: () => const Center(child: CircularProgressIndicator()),
      error: (e, _) => ErreurChargement(
        erreur: e, quoi: tr(context, "les combinés"), from: '/pronostics?onglet=combines',
        onRetry: () => ref.invalidate(combinesPubliesProvider)),
      data: (combines) {
        final aJouer = combines.where((c) => c.aVenir).toList();
        final enCours = combines.where((c) => c.etat == 'en_cours').toList();
        final termines = combines.where((c) => c.regle).toList();
        return RefreshIndicator(
          onRefresh: () => ref.refresh(combinesPubliesProvider.future),
          child: ListView(
            key: const Key('liste-combines'),
            physics: const AlwaysScrollableScrollPhysics(),
            padding: EdgeInsets.fromLTRB(margeEcran, 12, margeEcran, bottomNavSpace(context)),
            children: [
              Text(tr(context, "Les combinés de l'équipe, avec le code coupon {arg0} pour les charger en un instant.", [_nomPartenaire(context)]),
                style: TextStyle(color: context.cl.textS, fontSize: 13, height: 1.4)),
              const SizedBox(height: 14),
              if (combines.isEmpty)
                _VideCombines(key: const Key('combines-vide'))
              else ...[
                if (aJouer.isNotEmpty) ...[
                  _TitreSection(tr(context, "À jouer")),
                  for (final c in aJouer) CarteCombinePublie(combine: c),
                ],
                if (enCours.isNotEmpty) ...[
                  _TitreSection(tr(context, "En cours")),
                  for (final c in enCours) CarteCombinePublie(combine: c),
                ],
                if (termines.isNotEmpty) ...[
                  _TitreSection(tr(context, "Terminés")),
                  for (final c in termines) CarteCombinePublie(combine: c),
                ],
              ],
            ],
          ),
        );
      },
    );
  }
}

class _TitreSection extends StatelessWidget {
  final String titre;
  const _TitreSection(this.titre);

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: 8, top: 4),
    child: Text(titre, style: TextStyle(color: context.cl.textP, fontSize: 15, fontWeight: FontWeight.w700)),
  );
}

class _VideCombines extends StatelessWidget {
  const _VideCombines({super.key});

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 48, horizontal: 16),
    child: Column(children: [
      Icon(Icons.receipt_long_rounded, color: context.cl.textM, size: 44),
      const SizedBox(height: 14),
      Text(tr(context, "Aucun combiné pour l'instant"), textAlign: TextAlign.center,
        style: TextStyle(color: context.cl.textP, fontSize: 16, fontWeight: FontWeight.w700)),
      const SizedBox(height: 6),
      Text(tr(context, "L'équipe publie ici ses combinés, avec le code coupon à charger sur {arg0}. Une notification te prévient.", [_nomPartenaire(context)]),
        textAlign: TextAlign.center, style: TextStyle(color: context.cl.textS, fontSize: 13, height: 1.4)),
    ]),
  );
}

/// Un combiné : ses sélections, sa cote, son état et le code coupon.
class CarteCombinePublie extends ConsumerWidget {
  final CombinePublie combine;
  const CarteCombinePublie({super.key, required this.combine});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = combine;
    final sansCote = ref.watch(sansPariProvider);
    final couleur = couleurEtatCombine(context, c.etat);
    final analyse = c.analyseDans(context);
    return Container(
      key: Key('combine-publie-${c.id}'),
      margin: const EdgeInsets.only(bottom: 14),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(color: context.cl.surface, borderRadius: BorderRadius.circular(16),
        border: Border.all(color: couleur.withValues(alpha: c.aVenir ? 0.25 : 0.45), width: 0.8)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Icon(Icons.receipt_long_rounded, size: 18, color: context.cl.accent),
          const SizedBox(width: 8),
          Expanded(child: Text(c.titreDans(context), maxLines: 2, overflow: TextOverflow.ellipsis,
            style: TextStyle(color: context.cl.textP, fontSize: 15, fontWeight: FontWeight.w800))),
          const SizedBox(width: 8),
          _pastille(libelleEtatCombine(context, c.etat), couleur, key: Key('combine-etat-${c.id}')),
        ]),
        const SizedBox(height: 4),
        Text(
          c.premierCoupEnvoi == null
              ? tr(context, "{arg0} sélections", [c.selections.length])
              : tr(context, "{arg0} sélections · premier match {arg1}", [c.selections.length, _quand(c.premierCoupEnvoi!)]),
          style: TextStyle(color: context.cl.textM, fontSize: 12)),
        if (analyse != null) ...[
          const SizedBox(height: 8),
          Text(analyse, style: TextStyle(color: context.cl.textS, fontSize: 13, height: 1.4)),
        ],
        const SizedBox(height: 10),
        for (final s in c.selections) _LigneSelectionPubliee(selection: s, sansCote: sansCote),
        if (!sansCote) ...[
          const SizedBox(height: 2),
          Row(children: [
            Expanded(child: Text(tr(context, "Cote totale"),
              style: TextStyle(color: context.cl.textS, fontSize: 13, fontWeight: FontWeight.w600))),
            Text(
              c.coteTotale != null ? _cote(c.coteTotale!) : tr(context, "réservée Premium"),
              key: Key('combine-cote-${c.id}'),
              style: TextStyle(color: context.cl.textP, fontSize: c.coteTotale != null ? 17 : 13, fontWeight: FontWeight.w800)),
          ]),
        ],
        const SizedBox(height: 12),
        _BlocCodeCoupon(combine: c),
      ]),
    );
  }
}

class _LigneSelectionPubliee extends StatelessWidget {
  final SelectionPubliee selection;
  final bool sansCote;
  const _LigneSelectionPubliee({required this.selection, required this.sansCote});

  @override
  Widget build(BuildContext context) {
    final s = selection;
    final texte = s.selectionDans(context);
    final etat = s.resultat != null
        ? _pastille(_libelleResultat(context, s.resultat), _couleurResultat(context, s.resultat))
        : s.enDirect
            ? _pastille(
                [tr(context, "en direct"), if (s.score != null) s.score!, if (s.minute != null) "${s.minute}'"].join(' · '),
                context.cl.warning)
            : (s.coupEnvoi != null
                ? Text(_quand(s.coupEnvoi!), style: TextStyle(color: context.cl.textM, fontSize: 11))
                : const SizedBox.shrink());
    return Material(
      color: Colors.transparent,
      child: InkWell(
        key: Key('combine-selection-${s.id}'),
        borderRadius: BorderRadius.circular(12),
        // Le match d'un pronostic PronoWin s'ouvre sur sa fiche.
        onTap: s.matchId == null ? null : () => context.push('/pronostics/${s.matchId}'),
        child: Container(
          margin: const EdgeInsets.only(bottom: 8),
          padding: const EdgeInsets.all(10),
          decoration: BoxDecoration(color: context.cl.surfaceD, borderRadius: BorderRadius.circular(12),
            border: Border.all(color: context.cl.border, width: 0.5)),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              Expanded(child: Text(s.rencontreDans(context), maxLines: 1, overflow: TextOverflow.ellipsis,
                style: TextStyle(color: context.cl.textP, fontSize: 13, fontWeight: FontWeight.w600))),
              if (!sansCote && s.cote != null)
                Text(_cote(s.cote!), style: TextStyle(color: context.cl.textP, fontSize: 13, fontWeight: FontWeight.w700)),
            ]),
            const SizedBox(height: 3),
            if (s.verrouillee)
              Row(key: Key('combine-selection-verrouillee-${s.id}'), children: [
                Icon(Icons.lock_rounded, size: 13, color: context.cl.dore),
                const SizedBox(width: 5),
                Text(tr(context, "Sélection Premium"),
                  style: TextStyle(color: context.cl.dore, fontSize: 12, fontWeight: FontWeight.w600)),
              ])
            else
              Text(texte ?? '', style: TextStyle(color: context.cl.textS, fontSize: 12)),
            const SizedBox(height: 6),
            etat,
          ]),
        ),
      ),
    );
  }
}

/// Le code coupon pour un abonné ; pour les autres, ce qu'il débloque.
class _BlocCodeCoupon extends ConsumerWidget {
  final CombinePublie combine;
  const _BlocCodeCoupon({required this.combine});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = combine;
    final nom = _nomPartenaire(context);
    final code = c.codeCoupon;
    if (code == null || code.isEmpty) {
      if (!c.codeReservePremium) return const SizedBox.shrink();
      return Container(
        key: Key('combine-code-reserve-${c.id}'),
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(color: context.cl.dore.withValues(alpha: 0.08), borderRadius: BorderRadius.circular(12),
          border: Border.all(color: context.cl.dore.withValues(alpha: 0.35), width: 0.8)),
        child: Row(children: [
          Icon(Icons.lock_rounded, size: 20, color: context.cl.dore),
          const SizedBox(width: 10),
          Expanded(child: Text(tr(context, "Le code coupon {arg0} de ce combiné est réservé aux abonnés Premium.", [nom]),
            style: TextStyle(color: context.cl.textP, fontSize: 13, height: 1.35))),
          const SizedBox(width: 8),
          TextButton(
            key: Key('combine-debloquer-${c.id}'),
            onPressed: () => goToPremium(context, ref),
            child: Text(tr(context, "Débloquer")),
          ),
        ]),
      );
    }
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text(tr(context, "Code coupon {arg0}", [nom]).toUpperCase(),
        style: TextStyle(color: context.cl.textS, fontSize: 11, fontWeight: FontWeight.w800, letterSpacing: 0.8)),
      const SizedBox(height: 6),
      Row(children: [
        Expanded(child: Container(
          padding: const EdgeInsets.symmetric(vertical: 10),
          alignment: Alignment.center,
          decoration: BoxDecoration(color: context.cl.surfaceD, borderRadius: BorderRadius.circular(12),
            border: Border.all(color: context.cl.border)),
          child: FittedBox(fit: BoxFit.scaleDown, child: SelectableText(code, key: Key('combine-code-${c.id}'),
            style: TextStyle(color: context.cl.textP, fontSize: 20, fontWeight: FontWeight.w900, letterSpacing: 2.5))),
        )),
        const SizedBox(width: 10),
        OutlinedButton.icon(
          key: Key('combine-copier-${c.id}'),
          onPressed: () => copierCodeCoupon(context, code),
          style: OutlinedButton.styleFrom(
            foregroundColor: context.cl.accent,
            side: BorderSide(color: AppColors.primary.withValues(alpha: 0.6)),
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12))),
          icon: const Icon(Icons.copy_rounded, size: 18),
          label: Text(tr(context, "Copier")),
        ),
      ]),
      const SizedBox(height: 6),
      Text(
        c.aVenir
            ? tr(context, "Sur {arg0}, ouvre « Charger un coupon » et colle ce code : les sélections s'ajoutent d'un coup.", [nom])
            : tr(context, "Le premier match a commencé : le coupon ne se charge plus en entier."),
        style: TextStyle(color: context.cl.textM, fontSize: 12, height: 1.35)),
      const SizedBox(height: 4),
      Text(BookmakerAffiliation.mention, style: TextStyle(color: context.cl.textM, fontSize: 11)),
    ]);
  }
}

// ─── La carte de l'accueil ───────────────────────────────────────────────────

/// Le prochain combiné à jouer, sur l'accueil ; rien s'il n'y en a pas.
class CarteCombineDuJour extends ConsumerWidget {
  const CarteCombineDuJour({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final combines = ref.watch(combinesPubliesProvider).valueOrNull ?? const <CombinePublie>[];
    final c = combines.where((x) => x.aVenir).firstOrNull;
    if (c == null) return const SizedBox.shrink();
    final sansCote = ref.watch(sansPariProvider);
    final nom = _nomPartenaire(context);
    final resume = [
      tr(context, "{arg0} sélections", [c.selections.length]),
      if (!sansCote && c.coteTotale != null) tr(context, "cote {arg0}", [_cote(c.coteTotale!)]),
      if (c.premierCoupEnvoi != null) _quand(c.premierCoupEnvoi!),
    ].join(' · ');
    return Padding(
      padding: const EdgeInsets.only(bottom: 20),
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          key: const Key('carte-combine-du-jour'),
          borderRadius: BorderRadius.circular(18),
          onTap: () => context.go('/pronostics?onglet=combines'),
          child: Ink(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(color: context.cl.surface, borderRadius: BorderRadius.circular(18),
              border: Border.all(color: AppColors.primary.withValues(alpha: 0.45), width: 1)),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Icon(Icons.receipt_long_rounded, size: 18, color: context.cl.accent),
                const SizedBox(width: 8),
                Expanded(child: Text(tr(context, "Combiné du jour").toUpperCase(),
                  style: TextStyle(color: context.cl.textS, fontSize: 12, fontWeight: FontWeight.w800, letterSpacing: 0.8))),
                Icon(Icons.chevron_right_rounded, color: context.cl.textM),
              ]),
              const SizedBox(height: 8),
              Text(c.titreDans(context), maxLines: 2, overflow: TextOverflow.ellipsis,
                style: TextStyle(color: context.cl.textP, fontSize: 16, fontWeight: FontWeight.w800)),
              const SizedBox(height: 4),
              Text(resume, style: TextStyle(color: context.cl.textM, fontSize: 12)),
              const SizedBox(height: 8),
              for (final s in c.selections.take(3))
                Padding(
                  padding: const EdgeInsets.only(bottom: 3),
                  child: Text('• ${s.rencontreDans(context)}', maxLines: 1, overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: context.cl.textS, fontSize: 13)),
                ),
              if (c.selections.length > 3)
                Text(tr(context, "et {arg0} autres", [c.selections.length - 3]),
                  style: TextStyle(color: context.cl.textM, fontSize: 12)),
              const SizedBox(height: 8),
              Row(children: [
                Icon(c.codeCoupon != null ? Icons.content_copy_rounded : Icons.lock_rounded, size: 14,
                  color: c.codeCoupon != null ? context.cl.accent : context.cl.dore),
                const SizedBox(width: 6),
                Expanded(child: Text(
                  c.codeCoupon != null
                      ? tr(context, "Code coupon {arg0} prêt à copier", [nom])
                      : tr(context, "Code coupon {arg0} réservé Premium", [nom]),
                  style: TextStyle(color: c.codeCoupon != null ? context.cl.accent : context.cl.dore,
                    fontSize: 12, fontWeight: FontWeight.w700))),
              ]),
            ]),
          ),
        ),
      ),
    );
  }
}
