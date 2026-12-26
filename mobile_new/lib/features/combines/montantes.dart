import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:pronowin/l10n/app_strings.dart';

import '../../core/config/sans_pari.dart';
import '../../core/network/dio_client.dart';
import '../../core/theme/app_theme.dart';
import '../../shared/utils/montant.dart';
import '../../shared/widgets/bottom_nav_metrics.dart';
import '../../shared/widgets/erreur_chargement.dart';
import '../auth/presentation/providers/auth_provider.dart';
import 'combines_publies.dart';

/// Les montantes de l'équipe (13 décembre 2026).
///
/// Décisions de l'utilisateur ce jour-là : une mise de départ et un objectif,
/// chaque palier — un combiné avec son code coupon — rejoue tout le capital ;
/// une défaite arrête la montante, l'objectif atteint la termine gagnée.
/// Suivie par tous, le code coupon réservé aux abonnés Premium comme pour les
/// combinés ; un onglet « Montante » dans Pronos et une carte sur l'accueil.
///
/// Sur iPhone sans pari (`sansPariProvider`), ni cote ni montant : la
/// progression se lit en pourcentage de l'objectif.

bool _anglais(BuildContext context) => AppStrings.of(context).locale.languageCode == 'en';
int _entier(Object? v) => v is num ? v.round() : 0;

class PalierMontante {
  final int numero;
  final int mise;
  final int? gainPotentiel, capitalApres;
  final CombinePublie combine;

  const PalierMontante({required this.numero, required this.mise, this.gainPotentiel, this.capitalApres, required this.combine});

  factory PalierMontante.depuisJson(Map<String, dynamic> j) => PalierMontante(
    numero: _entier(j['numero']),
    mise: _entier(j['mise']),
    gainPotentiel: (j['gain_potentiel'] as num?)?.round(),
    capitalApres: (j['capital_apres'] as num?)?.round(),
    combine: CombinePublie.depuisJson(j),
  );

  bool get enJeu => combine.result == null;
}

class Montante {
  final String id, titre, titreEn;
  final String? description, descriptionEn;
  final int miseDepart, objectif, capital;
  /// en_cours | gagnee | perdue | arretee
  final String statut;
  final double progression;
  final List<PalierMontante> paliers;

  const Montante({
    required this.id, required this.titre, required this.titreEn, this.description, this.descriptionEn,
    required this.miseDepart, required this.objectif, required this.capital, required this.statut,
    required this.progression, required this.paliers,
  });

  factory Montante.depuisJson(Map<String, dynamic> j) => Montante(
    id: j['id'] as String? ?? '',
    titre: j['titre'] as String? ?? '',
    titreEn: j['titre_en'] as String? ?? j['titre'] as String? ?? '',
    description: j['description'] as String?,
    descriptionEn: j['description_en'] as String?,
    miseDepart: _entier(j['mise_depart']),
    objectif: _entier(j['objectif']),
    capital: _entier(j['capital']),
    statut: j['statut'] as String? ?? 'en_cours',
    progression: ((j['progression'] as num?)?.toDouble() ?? 0).clamp(0, 1).toDouble(),
    paliers: [
      for (final p in (j['paliers'] as List? ?? const []))
        if (p is Map) PalierMontante.depuisJson(p.cast<String, dynamic>()),
    ],
  );

  String titreDans(BuildContext context) => _anglais(context) ? titreEn : titre;
  String? descriptionDans(BuildContext context) {
    final d = _anglais(context) ? (descriptionEn ?? description) : description;
    return d == null || d.trim().isEmpty ? null : d;
  }

  bool get enCours => statut == 'en_cours';
  PalierMontante? get palierEnJeu => paliers.where((p) => p.enJeu).firstOrNull;
}

/// Un palier à jouer ou joué il y a moins d'une semaine ; ou lancée, sans
/// palier encore (voir [delaiSectionVivante]).
bool montanteVivante(Montante m) =>
    m.paliers.isEmpty ? m.enCours : m.paliers.any((p) => combineRecent(p.combine));

/// L'onglet « Montante » a-t-il quelque chose à montrer ?
bool montantesVivantes(List<Montante>? montantes) => montantes?.any(montanteVivante) ?? false;

/// Relu quand le compte change : le code n'arrive qu'à un abonné.
final montantesProvider = FutureProvider<List<Montante>>((ref) async {
  ref.watch(authProvider.select((s) => s is AuthAuthenticated ? '${s.user.id}:${s.user.isPremium}' : ''));
  final r = await ref.read(dioProvider).get<Map<String, dynamic>>('/montantes');
  return [
    for (final m in (r.data?['montantes'] as List? ?? const []))
      if (m is Map) Montante.depuisJson(m.cast<String, dynamic>()),
  ];
});

String _fcfa(int v) => '${montantExact(v)} FCFA';

String libelleStatutMontante(BuildContext context, String statut) => switch (statut) {
  'gagnee' => tr(context, "objectif atteint"),
  'perdue' => tr(context, "perdue"),
  'arretee' => tr(context, "arrêtée"),
  _ => tr(context, "en cours"),
};

Color _couleurStatut(BuildContext context, String statut) => switch (statut) {
  'gagnee' => context.cl.success,
  'perdue' => context.cl.error,
  'arretee' => context.cl.textM,
  _ => context.cl.info,
};

Widget _pastille(String texte, Color couleur, {Key? key}) => Container(
  key: key,
  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
  decoration: BoxDecoration(color: couleur.withValues(alpha: 0.14), borderRadius: BorderRadius.circular(8)),
  child: Text(texte, style: TextStyle(color: couleur, fontSize: 11, fontWeight: FontWeight.w700)),
);

/// La progression vers l'objectif : en montants, ou en pourcentage sur iPhone sans pari.
class _Progression extends StatelessWidget {
  final Montante montante;
  final bool sansMontant;
  const _Progression({required this.montante, required this.sansMontant});

  @override
  Widget build(BuildContext context) {
    final m = montante;
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      ClipRRect(
        borderRadius: BorderRadius.circular(6),
        child: LinearProgressIndicator(
          key: Key('montante-progression-${m.id}'),
          value: m.progression, minHeight: 8,
          backgroundColor: context.cl.surfaceD,
          color: m.statut == 'perdue' ? context.cl.error : AppColors.primary),
      ),
      const SizedBox(height: 6),
      Text(
        sansMontant
            ? tr(context, "{arg0} % de l'objectif", [(m.progression * 100).round()])
            : tr(context, "{arg0} sur {arg1}", [_fcfa(m.capital), _fcfa(m.objectif)]),
        key: Key('montante-capital-${m.id}'),
        style: TextStyle(color: context.cl.textS, fontSize: 12, fontWeight: FontWeight.w600)),
    ]);
  }
}

// ─── L'onglet « Montante » de Pronos ─────────────────────────────────────────

class VueMontantes extends ConsumerWidget {
  const VueMontantes({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return ref.watch(montantesProvider).when(
      loading: () => const Center(child: CircularProgressIndicator()),
      error: (e, _) => ErreurChargement(
        erreur: e, quoi: tr(context, "la montante"), from: '/pronostics?onglet=montante',
        onRetry: () => ref.invalidate(montantesProvider)),
      data: (montantes) => RefreshIndicator(
        onRefresh: () => ref.refresh(montantesProvider.future),
        child: ListView(
          key: const Key('liste-montantes'),
          physics: const AlwaysScrollableScrollPhysics(),
          padding: EdgeInsets.fromLTRB(margeEcran, 12, margeEcran, bottomNavSpace(context)),
          children: [
            Text(tr(context, "Une mise de départ, un objectif : chaque palier rejoue tout le capital, une défaite arrête la montante."),
              style: TextStyle(color: context.cl.textS, fontSize: 13, height: 1.4)),
            const SizedBox(height: 14),
            if (montantes.isEmpty)
              Padding(
                key: const Key('montantes-vide'),
                padding: const EdgeInsets.symmetric(vertical: 48, horizontal: 16),
                child: Column(children: [
                  Icon(Icons.trending_up_rounded, color: context.cl.textM, size: 44),
                  const SizedBox(height: 14),
                  Text(tr(context, "Aucune montante pour l'instant"), textAlign: TextAlign.center,
                    style: TextStyle(color: context.cl.textP, fontSize: 16, fontWeight: FontWeight.w700)),
                  const SizedBox(height: 6),
                  Text(tr(context, "L'équipe lance ici ses montantes, palier après palier. Une notification te prévient à chaque palier."),
                    textAlign: TextAlign.center, style: TextStyle(color: context.cl.textS, fontSize: 13, height: 1.4)),
                ]),
              )
            else
              for (final m in montantes) CarteMontante(montante: m),
          ],
        ),
      ),
    );
  }
}

/// Une montante : sa progression, le palier en jeu (le combiné et son code),
/// puis les paliers joués.
class CarteMontante extends ConsumerWidget {
  final Montante montante;
  const CarteMontante({super.key, required this.montante});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final m = montante;
    final sansPari = ref.watch(sansPariProvider);
    final enJeu = m.palierEnJeu;
    final joues = m.paliers.where((p) => !p.enJeu).toList().reversed.toList();
    final description = m.descriptionDans(context);
    return Container(
      key: Key('montante-${m.id}'),
      margin: const EdgeInsets.only(bottom: 18),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(color: context.cl.surface, borderRadius: BorderRadius.circular(16),
        border: Border.all(color: _couleurStatut(context, m.statut).withValues(alpha: 0.4), width: 0.8)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Icon(Icons.trending_up_rounded, size: 20, color: context.cl.accent),
          const SizedBox(width: 8),
          Expanded(child: Text(m.titreDans(context), maxLines: 2, overflow: TextOverflow.ellipsis,
            style: TextStyle(color: context.cl.textP, fontSize: 16, fontWeight: FontWeight.w800))),
          const SizedBox(width: 8),
          _pastille(libelleStatutMontante(context, m.statut), _couleurStatut(context, m.statut), key: Key('montante-statut-${m.id}')),
        ]),
        if (!sansPari) ...[
          const SizedBox(height: 4),
          Text(tr(context, "De {arg0} à {arg1}", [_fcfa(m.miseDepart), _fcfa(m.objectif)]),
            style: TextStyle(color: context.cl.textM, fontSize: 12)),
        ],
        if (description != null) ...[
          const SizedBox(height: 8),
          Text(description, style: TextStyle(color: context.cl.textS, fontSize: 13, height: 1.4)),
        ],
        const SizedBox(height: 12),
        _Progression(montante: m, sansMontant: sansPari),
        const SizedBox(height: 14),
        if (enJeu != null) ...[
          Text(
            sansPari
                ? tr(context, "Palier {arg0} en jeu", [enJeu.numero])
                : enJeu.gainPotentiel != null
                    ? tr(context, "Palier {arg0} · mise {arg1} · gain {arg2}", [enJeu.numero, _fcfa(enJeu.mise), _fcfa(enJeu.gainPotentiel!)])
                    : tr(context, "Palier {arg0} · mise {arg1}", [enJeu.numero, _fcfa(enJeu.mise)]),
            key: Key('montante-palier-en-jeu-${m.id}'),
            style: TextStyle(color: context.cl.textP, fontSize: 14, fontWeight: FontWeight.w700)),
          const SizedBox(height: 8),
          CarteCombinePublie(combine: enJeu.combine),
        ] else if (m.enCours)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: Text(tr(context, "Le palier {arg0} arrive bientôt : une notification te prévient.", [m.paliers.length + 1]),
              key: Key('montante-prochain-${m.id}'),
              style: TextStyle(color: context.cl.textS, fontSize: 13)),
          ),
        if (joues.isNotEmpty) ...[
          const SizedBox(height: 4),
          Text(tr(context, "Paliers joués"), style: TextStyle(color: context.cl.textS, fontSize: 12, fontWeight: FontWeight.w700)),
          const SizedBox(height: 6),
          for (final p in joues) _LignePalier(palier: p, sansPari: sansPari),
        ],
      ]),
    );
  }
}

class _LignePalier extends StatelessWidget {
  final PalierMontante palier;
  final bool sansPari;
  const _LignePalier({required this.palier, required this.sansPari});

  @override
  Widget build(BuildContext context) {
    final p = palier;
    final c = p.combine;
    final couleur = couleurEtatCombine(context, c.etat);
    final details = [
      tr(context, "{arg0} sélections", [c.selections.length]),
      if (!sansPari && c.coteTotale != null) tr(context, "cote {arg0}", [c.coteTotale!.toStringAsFixed(2)]),
      if (!sansPari && p.capitalApres != null) tr(context, "capital {arg0}", [_fcfa(p.capitalApres!)]),
    ].join(' · ');
    return Container(
      key: Key('montante-palier-${c.id}'),
      margin: const EdgeInsets.only(bottom: 6),
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
      decoration: BoxDecoration(color: context.cl.surfaceD, borderRadius: BorderRadius.circular(10),
        border: Border.all(color: context.cl.border, width: 0.5)),
      child: Row(children: [
        Text(tr(context, "Palier {arg0}", [p.numero]),
          style: TextStyle(color: context.cl.textP, fontSize: 13, fontWeight: FontWeight.w700)),
        const SizedBox(width: 10),
        Expanded(child: Text(details, maxLines: 1, overflow: TextOverflow.ellipsis,
          style: TextStyle(color: context.cl.textM, fontSize: 12))),
        const SizedBox(width: 8),
        _pastille(libelleEtatCombine(context, c.etat), couleur),
      ]),
    );
  }
}

// ─── La carte de l'accueil ───────────────────────────────────────────────────

/// La montante en cours, sur l'accueil ; rien s'il n'y en a pas, ou si elle
/// n'a pas bougé depuis une semaine.
class CarteMontanteAccueil extends ConsumerWidget {
  const CarteMontanteAccueil({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final montantes = ref.watch(montantesProvider).valueOrNull ?? const <Montante>[];
    final m = montantes.where((x) => x.enCours && montanteVivante(x)).firstOrNull;
    if (m == null) return const SizedBox.shrink();
    final sansPari = ref.watch(sansPariProvider);
    final enJeu = m.palierEnJeu;
    return Padding(
      padding: const EdgeInsets.only(bottom: 20),
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          key: const Key('carte-montante-accueil'),
          borderRadius: BorderRadius.circular(18),
          onTap: () => context.go('/pronostics?onglet=montante'),
          child: Ink(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(color: context.cl.surface, borderRadius: BorderRadius.circular(18),
              border: Border.all(color: AppColors.primary.withValues(alpha: 0.45), width: 1)),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Icon(Icons.trending_up_rounded, size: 18, color: context.cl.accent),
                const SizedBox(width: 8),
                Expanded(child: Text(tr(context, "Montante").toUpperCase(),
                  style: TextStyle(color: context.cl.textS, fontSize: 12, fontWeight: FontWeight.w800, letterSpacing: 0.8))),
                Icon(Icons.chevron_right_rounded, color: context.cl.textM),
              ]),
              const SizedBox(height: 8),
              Text(m.titreDans(context), maxLines: 2, overflow: TextOverflow.ellipsis,
                style: TextStyle(color: context.cl.textP, fontSize: 16, fontWeight: FontWeight.w800)),
              const SizedBox(height: 10),
              _Progression(montante: m, sansMontant: sansPari),
              const SizedBox(height: 8),
              Text(
                enJeu != null
                    ? tr(context, "Palier {arg0} en jeu · {arg1} sélections", [enJeu.numero, enJeu.combine.selections.length])
                    : tr(context, "Le palier {arg0} arrive bientôt : une notification te prévient.", [m.paliers.length + 1]),
                style: TextStyle(color: context.cl.accent, fontSize: 12, fontWeight: FontWeight.w700)),
            ]),
          ),
        ),
      ),
    );
  }
}
