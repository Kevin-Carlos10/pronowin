// Encarts — tutoriels, favoris, hors ligne, bankroll, série — extrait de accueil_page.dart.
//
// `part` et non un fichier autonome : ces classes sont privées à la
// bibliothèque (préfixe `_`) et doivent le rester. Un import classique
// aurait imposé de les rendre publiques, donc visibles de partout.
part of '../accueil_page.dart';

class _TutorielsBanner extends StatelessWidget {
  @override
  Widget build(BuildContext context) => GestureDetector(
    onTap: () {
      HapticFeedback.lightImpact();
      context.push('/tutoriels');
    },
    child: Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        gradient: LinearGradient(
          colors: [
            context.cl.info.withValues(alpha: 0.12),
            context.cl.info.withValues(alpha: 0.04),
          ],
          begin: Alignment.topLeft, end: Alignment.bottomRight,
        ),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(
          color: context.cl.info.withValues(alpha: 0.25), width: 0.8),
      ),
      child: Row(children: [
        Container(
          width: 44, height: 44,
          decoration: BoxDecoration(
            color: context.cl.info.withValues(alpha: 0.15),
            borderRadius: BorderRadius.circular(12),
          ),
          child: Icon(Icons.school_rounded, color: context.cl.info, size: 22),
        ),
        const SizedBox(width: 12),
        Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          // « Apprends à gagner » promettait un résultat. Les tutoriels
          // enseignent une méthode — value bet, bankroll, lecture des cotes —
          // pas une issue. C'était la seule promesse de gain de l'application :
          // tout le reste est rétrospectif, « 12 gagnés sur 18 » étant un fait
          // et non une annonce.
          Text(tr(context, "Apprends la méthode"),
            style: TextStyle(
              color: context.cl.textP,
              fontSize: 13, fontWeight: FontWeight.w700)),
          const SizedBox(height: 2),
          Text(sansPari(context)
              ? tr(context, "Lecture de match, statistiques, stratégie…")
              : tr(context, "Stratégies, value bet, bankroll…"),
            style: TextStyle(color: context.cl.textM, fontSize: 11)),
        ])),
        Icon(Icons.arrow_forward_ios_rounded,
          color: context.cl.info, size: 14),
      ]),
    ),
  );
}

// ══════════════════════════════════════════════════════════════════════════════
// MES FAVORIS
// ══════════════════════════════════════════════════════════════════════════════
/// Les prochains matchs des équipes suivies, en tête de l'accueil (25 décembre
/// 2026). Choisies au premier lancement, elles doivent se voir tout de suite :
/// sans match dans les jours qui viennent, le bloc le dit au lieu de
/// disparaître. Rien pour qui ne suit aucune équipe.
class _MesEquipes extends ConsumerWidget {
  const _MesEquipes();

  static const _max = 3;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final equipes = ref.watch(favorisProvider).valueOrNull?.equipes ?? const <EquipeSuivie>[];
    if (equipes.isEmpty) return const SizedBox.shrink();
    final matchs = ref.watch(matchsEquipesSuiviesProvider);
    final liste = matchs.valueOrNull ?? const <MatchEntity>[];
    final invite = !ref.watch(effectiveLoggedInProvider);
    return Column(
      key: const Key('accueil-mes-equipes'),
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        _SectionHeader(
          title: tr(context, "Mes équipes"),
          leading: const Icon(Icons.star_rounded, color: AppColors.primary, size: 17),
          onMore: () => context.go('/pronostics?onglet=suivis')),
        const SizedBox(height: 10),
        if (liste.isNotEmpty)
          BlocLignesMatch(matchs: liste.take(_max).toList(), avecDate: true)
        else if (!matchs.isLoading)
          Container(
            key: const Key('mes-equipes-sans-match'),
            width: double.infinity,
            margin: const EdgeInsets.only(bottom: 12),
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(color: context.cl.surface, borderRadius: BorderRadius.circular(16),
              border: Border.all(color: context.cl.border, width: 0.5)),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Wrap(spacing: 10, runSpacing: 10, children: [
                for (final e in equipes.take(6))
                  Semantics(label: e.nom, image: true, child: TeamLogoWidget(url: e.logo, size: 30)),
              ]),
              // Hors ligne, on ne sait pas : les écussons seuls.
              if (!matchs.hasError) ...[
                const SizedBox(height: 10),
                Text(tr(context, "Pas de match prévu dans les prochains jours."),
                  style: TextStyle(color: context.cl.textS, fontSize: 13, height: 1.4)),
              ],
            ]),
          ),
        if (invite)
          Align(alignment: Alignment.centerLeft, child: TextButton.icon(
            key: const Key('mes-equipes-compte'),
            style: TextButton.styleFrom(foregroundColor: context.cl.accent,
              padding: const EdgeInsets.symmetric(horizontal: 4), minimumSize: const Size(0, 44)),
            onPressed: () => context.push('/auth/email?from=%2Fhome'),
            icon: const Icon(Icons.notifications_active_rounded, size: 18),
            label: Text(tr(context, "Crée ton compte gratuit pour recevoir leurs buts"),
              style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600)))),
        const SizedBox(height: 8),
      ]);
  }
}

class _FavoritesSection extends ConsumerWidget {
  const _FavoritesSection();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final favsAsync = ref.watch(favoritesListProvider);
    // La vignette grandit avec le texte de l'appareil : ses noms d'équipes
    // passent de 10 à 12,5 points (7 novembre 2026).
    final hauteur = 104 * MediaQuery.textScalerOf(context).scale(1).clamp(1.0, 1.5);
    final enTete = _SectionHeader(
        title: tr(context, "Matchs suivis"),
        leading: Icon(iconeMatchSuivi, color: AppColors.primary, size: 15),
        onMore: null);

    // La section arrivait après le reste et poussait tout l'accueil vers le
    // bas, sous le doigt (vidéo du 8 novembre 2026, au démarrage). Quand on
    // sait déjà que des matchs sont suivis, sa place est tenue pendant le
    // chargement ; sinon elle s'ouvre en glissant au lieu de sauter.
    final dejaSuivis = ref.watch(favorisProvider).valueOrNull?.matchIds.isNotEmpty ?? false;
    final Widget contenu = favsAsync.when(
      loading: () => !dejaSuivis ? const SizedBox(width: double.infinity) : Column(
        key: const Key('matchs-suivis-chargement'),
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          enTete,
          const SizedBox(height: 10),
          SizedBox(
            height: hauteur,
            child: Row(children: [
              for (var i = 0; i < 2; i++) ...[
                if (i > 0) const SizedBox(width: 10),
                Container(
                  width: 200,
                  decoration: BoxDecoration(
                    color: context.cl.surface,
                    borderRadius: BorderRadius.circular(16),
                    border: Border.all(color: context.cl.border, width: 0.5)),
                ),
              ],
            ]),
          ),
          const SizedBox(height: 20),
        ],
      ),
      error:   (_, _) => const SizedBox(width: double.infinity),
      data: (list) {
        if (list.isEmpty) return const SizedBox(width: double.infinity);
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            enTete,
            const SizedBox(height: 10),
            SizedBox(
              height: hauteur,
              child: ListView.separated(
                scrollDirection: Axis.horizontal,
                itemCount: list.length,
                separatorBuilder: (_, _) => const SizedBox(width: 10),
                itemBuilder: (_, i) {
                  final fav = list[i];
                  return _FavoriteTile(fav: fav);
                },
              ),
            ),
            const SizedBox(height: 20),
          ],
        );
      },
    );
    return AnimatedSize(
      duration: const Duration(milliseconds: 220),
      curve: Curves.easeOutCubic,
      alignment: Alignment.topCenter,
      child: contenu,
    );
  }
}

class _FavoriteTile extends ConsumerWidget {
  final Map<String, dynamic> fav;
  const _FavoriteTile({required this.fav});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final status    = fav['status'] as String? ?? '';
    final isLive    = status == 'live';
    final isFinished = status == 'finished';
    final homeScore = fav['home_score'];
    final awayScore = fav['away_score'];
    final hasScore  = homeScore != null && awayScore != null;
    // Le backend renvoie soit l'id du pronostic soit celui du match (résolu
    // côté serveur pour la navigation détail) — `prono_id` n'a jamais existé
    // dans la réponse, ce qui empêchait tout tap sur une tuile favori.
    final pronoId   = fav['id'] as String?;
    final matchId   = fav['match_id'] as String? ?? '';

    Color borderColor = context.cl.border;
    if (isLive) borderColor = context.cl.error.withValues(alpha: 0.6);
    if (isFinished) borderColor = context.cl.border;

    // Une ligne par équipe, son score au bout, comme la liste des matchs : la
    // vignette de 140 points, en 10 points, coupait « Bayern Münch… » et
    // posait le score seul en bas (vidéo du 7 novembre 2026).
    Widget equipe(String cleNom, String cleLogo, Object? score, Object? autre) {
      final perd = isFinished && score is num && autre is num && score < autre;
      return Row(children: [
        TeamLogoWidget(url: fav[cleLogo] as String?, size: 20),
        const SizedBox(width: 7),
        Expanded(
          child: Text(nomEquipe(fav[cleNom] as String? ?? ''),
            maxLines: 1, overflow: TextOverflow.ellipsis,
            style: TextStyle(
              color: perd ? context.cl.textS : context.cl.textP,
              fontSize: 13, fontWeight: FontWeight.w600)),
        ),
        if (hasScore && (isLive || isFinished))
          Text('$score',
            style: TextStyle(
              color: isLive ? context.cl.error : perd ? context.cl.textS : context.cl.textP,
              fontSize: 14, fontWeight: FontWeight.w800,
              fontFeatures: const [FontFeature.tabularFigures()])),
      ]);
    }

    final heure = fav['match_date'] == null ? null
        : DateTime.tryParse(fav['match_date'] as String)?.toLocal();

    return GestureDetector(
      onTap: () {
        if (pronoId != null) context.push('/pronostics/$pronoId', extra: null);
      },
      child: Container(
        width: 200,
        padding: const EdgeInsets.fromLTRB(12, 9, 8, 10),
        decoration: BoxDecoration(
          color: context.cl.surface,
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: borderColor, width: 0.8),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            // Ligue, état, cloche.
            Row(
              children: [
                Expanded(
                  child: Text(
                    fav['league'] as String? ?? '',
                    style: TextStyle(color: context.cl.textM, fontSize: 11),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                if (isLive)
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                    decoration: BoxDecoration(
                      color: context.cl.error.withValues(alpha: 0.15),
                      borderRadius: BorderRadius.circular(4),
                    ),
                    // La minute quand on la connaît, comme Sofascore.
                    child: Text(libelleMinuteDirect(context, minuteDirect(fav), phase: phaseDirect(fav), repli: 'LIVE'),
                        style: TextStyle(
                            color: context.cl.error,
                            fontSize: 11,
                            fontWeight: FontWeight.w800,
                            fontFeatures: const [FontFeature.tabularFigures()])),
                  )
                else if (isFinished)
                  Text(tr(context, "Terminé"),
                    style: TextStyle(color: context.cl.textM, fontSize: 11))
                else if (heure != null)
                  Text(DateFormat('HH:mm').format(heure),
                    style: TextStyle(color: context.cl.dore, fontSize: 11, fontWeight: FontWeight.w700)),
                const SizedBox(width: 6),
                // Bouton retirer
                GestureDetector(
                  onTap: () {
                    HapticFeedback.lightImpact();
                    basculerSuivi(context, matchId)
                        .then((_) => ref.invalidate(favoritesListProvider));
                  },
                  child: Icon(iconeMatchSuivi,
                      semanticLabel: tr(context, "Ne plus suivre ce match"),
                      color: AppColors.primary, size: 16),
                ),
              ],
            ),
            const Spacer(),
            equipe('home_team', 'home_team_logo', homeScore, awayScore),
            const SizedBox(height: 7),
            equipe('away_team', 'away_team_logo', awayScore, homeScore),
          ],
        ),
      ),
    );
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// BANNIÈRE HORS LIGNE (SliverToBoxAdapter)
// ══════════════════════════════════════════════════════════════════════════════
class _SliverOfflineBanner extends ConsumerWidget {
  const _SliverOfflineBanner();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final isOnline  = ref.watch(isOnlineProvider);
    final lastSync  = ref.watch(lastPronosSyncProvider);
    final fromCache = ref.watch(isServingFromCacheProvider);

    if (isOnline && !fromCache) {
      return const SliverToBoxAdapter(child: SizedBox.shrink());
    }

    final String message;
    final IconData icon;
    final Color color;

    if (!isOnline) {
      icon  = Icons.wifi_off_rounded;
      color = const Color(0xFFD97706);
      if (lastSync != null) {
        final diff = DateTime.now().difference(lastSync);
        final ago  = diff.inMinutes < 60
            ? tr(context, "il y a {arg0} min", [diff.inMinutes])
            : tr(context, "il y a {arg0}h", [diff.inHours]);
        message = tr(context, "Hors ligne · Données du {arg0}", [ago]);
      } else {
        message = tr(context, "Hors ligne · Aucune donnée en cache");
      }
    } else {
      icon    = Icons.cloud_done_rounded;
      color   = context.cl.success;
      message = tr(context, "Reconnecté · Mise à jour en cours…");
    }

    return SliverToBoxAdapter(
      child: AnimatedSwitcher(
        duration: const Duration(milliseconds: 350),
        child: Container(
          key: ValueKey(isOnline),
          margin: const EdgeInsets.fromLTRB(margeEcran, 0, margeEcran, 8),
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
          decoration: BoxDecoration(
            color:        color.withValues(alpha: 0.12),
            borderRadius: BorderRadius.circular(12),
            border:       Border.all(color: color.withValues(alpha: 0.35), width: 0.8),
          ),
          child: Row(
            children: [
              Icon(icon, color: color, size: 14),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  message,
                  style: TextStyle(
                    color: color, fontSize: 11, fontWeight: FontWeight.w600,
                  ),
                ),
              ),
              if (!isOnline)
                GestureDetector(
                  onTap: () {
                    ref.invalidate(pronosticsJourProvider);
                    ref.invalidate(actualitesProvider);
                    ref.invalidate(statsJourProvider);
                  },
                  child: Icon(Icons.refresh_rounded, color: color, size: 16),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// MINI-WIDGET BANKROLL
// ══════════════════════════════════════════════════════════════════════════════
class _BankrollMiniWidget extends ConsumerWidget {
  const _BankrollMiniWidget();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final bankrollAsync = ref.watch(bankrollProvider);

    return bankrollAsync.when(
      loading: () => const SizedBox.shrink(),
      error:   (_, _) => const SizedBox.shrink(),
      data: (bankroll) {
        if (bankroll == null) return const SizedBox.shrink();

        // Le résultat net, comme sur l'écran Bankroll. Cette carte affichait
        // `solde − budget` : poser 3 000 sur 100 000 y faisait apparaître
        // « −3 000 » en rouge alors que rien n'était perdu. La page Bankroll
        // avait été corrigée, pas ce résumé — le test ne lisait qu'elle.
        final profit      = bankroll.resultatNet;
        final profitColor = profit > 0
            ? context.cl.success
            : profit < 0 ? context.cl.error : context.cl.textM;
        final settled     = bankroll.bets.where((b) => b.result != null).toList();
        final wins        = settled.where((b) => b.result == 'WIN').length;
        // Quatrième calcul du même taux dans l'application, et le plus
        // divergent : il divisait par `settled.length`, donc les paris
        // remboursés (PUSH) comptaient au dénominateur — un remboursement
        // faisait baisser le taux de réussite. Et son garde-fou s'arrêtait à
        // zéro : un seul pari gagné affichait « 100% win ».
        //
        // Il a échappé à la garde posée pour les trois autres, qui cherchait
        // le motif exact `/ decisive * 100` : celui-ci s'écrit autrement. Une
        // assertion trop étroite n'accuse rien.
        //
        // `BilanParis` porte la règle : dénominateur sans les PUSH, et
        // silence sous cinq paris tranchés.
        //
        // Le bilan du serveur d'abord : [bankroll.bets] est plafonnée à
        // cinquante lignes, le taux calculé dessus devenait faux au-delà.
        final resume = bankroll.resume;
        final bilanCarte = resume != null
            ? BilanParis(
                suivis:     resume.total,
                gagnes:     resume.gagnes,
                perdus:     resume.perdus,
                rembourses: resume.rembourses,
                tauxBrut:   resume.tauxBrut,
                serie:      0,
              )
            : BilanParis(
                suivis:   bankroll.bets.length,
                gagnes:   wins,
                perdus:   settled.where((b) => b.result == 'LOSS').length,
                tauxBrut: settled.where((b) => b.result != 'PUSH').isEmpty
                    ? 0.0
                    : wins /
                        settled.where((b) => b.result != 'PUSH').length * 100,
                serie:    0,
              );
        final pending = resume?.enAttente
            ?? bankroll.bets.where((b) => b.result == null).length;

        return Padding(
          padding: const EdgeInsets.only(bottom: 16),
          child: GestureDetector(
            onTap: () {
              HapticFeedback.lightImpact();
              context.push('/bankroll');
            },
            child: Container(
              padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
              decoration: BoxDecoration(
                color: context.cl.surface,
                borderRadius: BorderRadius.circular(16),
                border: Border.all(
                    color: context.cl.success.withValues(alpha: 0.25), width: 0.8),
                boxShadow: [BoxShadow(
                  color: context.cl.success.withValues(alpha: 0.06),
                  blurRadius: 12, offset: const Offset(0, 4))],
              ),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Row(children: [
                  Icon(Icons.account_balance_wallet_rounded, color: context.cl.success, size: 24),
                  const SizedBox(width: 10),
                  Expanded(child: Text(tr(context, "Ma bankroll"),
                    style: TextStyle(color: context.cl.textM, fontSize: 12))),
                  Icon(Icons.chevron_right_rounded, color: context.cl.textM, size: 20),
                ]),
                const SizedBox(height: 8),
                Text('${_fmt(bankroll.currentBalance)} ${nomDevise(bankroll.currency)}',
                  style: TextStyle(color: context.cl.textP, fontSize: 22,
                    fontWeight: FontWeight.w700, letterSpacing: -0.3)),
                const SizedBox(height: 10),
                Wrap(spacing: 12, runSpacing: 6, children: [
                  Text('${tr(context, "Résultat net")} : ${profit > 0 ? '+' : ''}${_fmt(profit)} ${nomDevise(bankroll.currency)}',
                    style: TextStyle(color: profitColor, fontSize: 12, fontWeight: FontWeight.w600)),
                  if (bilanCarte.taux != null)
                    Text(tr(context, "{arg0} % de réussite", [bilanCarte.taux!.toStringAsFixed(0)]),
                      style: TextStyle(color: context.cl.textM, fontSize: 11)),
                  if (pending > 0)
                    Text(tr(context, "{arg0} en cours", [pending]),
                      style: TextStyle(color: context.cl.warning, fontSize: 11)),
                ]),
              ]),
            ),
          ),
        );
      },
    );
  }

  String _fmt(double v) {
    final s = v.abs().toStringAsFixed(0);
    final buf = StringBuffer();
    for (var i = 0; i < s.length; i++) {
      if (i > 0 && (s.length - i) % 3 == 0) buf.write(' ');
      buf.write(s[i]);
    }
    return v < 0 ? '-${buf.toString()}' : buf.toString();
  }
}
