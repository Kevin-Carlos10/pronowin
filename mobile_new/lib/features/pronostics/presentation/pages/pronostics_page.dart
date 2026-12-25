import '../../../../shared/widgets/entete_onglet.dart';
import 'package:pronowin/l10n/app_strings.dart';
import 'package:dio/dio.dart';
import '../../../../core/utils/motion.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show ScrollDirection;
import 'package:flutter/services.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import '../../../../core/theme/app_theme.dart';
import '../../../../features/auth/presentation/providers/auth_provider.dart';
import '../../../../features/notifications/presentation/providers/notification_service.dart';
import '../../../../shared/utils/premium_nav.dart';
import '../../domain/entities/match_entity.dart';
import '../../domain/matchs_recommandes.dart';
import '../providers/pronostics_provider.dart';
import '../widgets/match_card_widget.dart';
import '../widgets/ligne_match_compacte.dart';
import '../widgets/equipes_suivies.dart';
import '../../../../shared/widgets/skeletons.dart';
import '../../../../shared/widgets/bottom_nav_metrics.dart';
import '../../../../shared/providers/favoris_provider.dart';
import '../../../../shared/widgets/suivre_match.dart';
import '../../../../shared/widgets/logotype_pronowin.dart';
import '../../../bankroll/presentation/providers/bankroll_provider.dart';
import 'package:pronowin/core/config/sans_pari.dart';
import '../../../../shared/widgets/code_promo.dart';
import '../../../../core/router/ecoute_liens.dart';
import '../../../../core/router/onglet_demarrage.dart';
import '../../../combines/combines_publies.dart';
import '../../../combines/montantes.dart';

/// Entrées animées à la première visite seulement (motion.dart).
double? get _apparitionPronos => PremiereApparition.valeur('pronos');

class PronosticsPage extends ConsumerStatefulWidget {
  const PronosticsPage({super.key});

  @override
  ConsumerState<PronosticsPage> createState() => _PronosticsPageState();
}

enum _PronosticsTab { all, forYou, favorites, combines, montante }

// ── Importance des championnats ─────────────────────────────────────────────
// Priorise les grandes compétitions dans l'affichage : sans ça, les sections
// sont triées par heure de coup d'envoi, et un petit tournoi régional (ex.
// U21, coupe amicale) peut se retrouver au-dessus de la Champions League ou
// de la Premier League simplement parce qu'il commence plus tôt.
const _topTierLeagues = {
  'uefa champions league',
  'premier league',
  'la liga',
  'serie a',
  'bundesliga',
  'ligue 1',
  'uefa europa league',
  'world cup',
  'coupe du monde',
};

const _secondTierLeagues = {
  'uefa europa conference league',
  'championship',
  'eredivisie',
  'primeira liga',
  'copa libertadores',
  'copa america',
  'euro championship',
  'major league soccer',
  'liga mx',
  'saudi pro league',
  'süper lig',
  'super lig',
  'scottish premiership',
  'brasileirão',
  'campeonato brasileiro',
};

int _leagueImportance(String league) {
  final l = league.toLowerCase();
  final isWomen = l.contains('women') || l.endsWith(' w');

  int tier = 2;
  if (_topTierLeagues.any((t) => l == t || l.startsWith('$t '))) {
    tier = 0;
  } else if (_secondTierLeagues.any((t) => l.contains(t))) {
    tier = 1;
  }
  if (isWomen && tier < 2) tier += 1;
  return tier;
}

class _PronosticsPageState extends ConsumerState<PronosticsPage> with EcouteLiens {
  DateTime _selectedDate = DateTime.now();
  late final List<DateTime> _dates;
  _PronosticsTab _tab = _PronosticsTab.all;

  static const _pastDays   = 30;
  static const _futureDays = 7;
  final ScrollController _dateScrollCtrl  = ScrollController();
  final ScrollController _listScrollCtrl  = ScrollController();

  /// Dates et filtres visibles (revue de l'interface, 9 novembre 2026).
  ///
  /// Titre, onglets, bande des dates et filtres prenaient la moitié de
  /// l'écran avant le premier match (vidéo du 8 novembre). Ils se rangent
  /// quand on descend la liste et reviennent dès qu'on remonte, comme la
  /// barre d'adresse d'un navigateur.
  bool _barresVisibles = true;

  void _onListScroll() {
    final pos = _listScrollCtrl.position;
    if (pos.pixels >= pos.maxScrollExtent - 300) {
      ref.read(matchesPaginatedProvider.notifier).loadMore();
    }
    final visibles = switch (pos.userScrollDirection) {
      ScrollDirection.reverse => pos.pixels < 80,
      ScrollDirection.forward => true,
      ScrollDirection.idle => _barresVisibles,
    };
    if (visibles != _barresVisibles) setState(() => _barresVisibles = visibles);
  }

  @override
  void initState() {
    super.initState();
    final today = DateTime.now();
    // -30 jours à +7 jours
    _dates = List.generate(
      _pastDays + _futureDays,
      (i) => today.subtract(Duration(days: _pastDays - i)),
    );
    // Le recentrage sur le jour choisi appartient à la bande elle-même
    // (`_DateScrollBarState`) : elle est reconstruite à chaque retour sur
    // l'onglet, et un recentrage fait une seule fois, ici, ne valait que pour
    // le premier affichage.
    _listScrollCtrl.addListener(_onListScroll);
    // Ouverture de l'application sur « Suivis » (Paramètres > Onglet
    // d'ouverture) : une seule fois, ensuite la page garde son choix.
    if (ref.read(ouvrirSurSuivisProvider)) {
      _tab = _PronosticsTab.favorites;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) ref.read(ouvrirSurSuivisProvider.notifier).state = false;
      });
    }
  }

  /// L'onglet demandé par le lien (`/pronostics?onglet=combines`) : la carte
  /// de l'accueil et la notification d'un nouveau combiné (11 décembre 2026).
  /// Lu une fois par lien ; ensuite, la page garde le choix de l'utilisateur.
  String? _ongletDuLien;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    String? onglet;
    try {
      onglet = GoRouterState.of(context).uri.queryParameters['onglet'];
    } catch (_) {
      onglet = null;
    }
    if (onglet == _ongletDuLien) return;
    _ongletDuLien = onglet;
    _ouvrirOnglet(onglet);
  }

  /// Le même lien suivi une seconde fois rouvre l'onglet qu'il demande.
  @override
  void lienSuivi(Uri uri) {
    if (uri.path != '/pronostics' || uri.queryParameters['onglet'] == null) return;
    setState(() => _ouvrirOnglet(uri.queryParameters['onglet']));
  }

  void _ouvrirOnglet(String? onglet) {
    if (onglet == 'combines') _tab = _PronosticsTab.combines;
    if (onglet == 'montante') _tab = _PronosticsTab.montante;
    if (onglet == 'suivis') _tab = _PronosticsTab.favorites;
    // La notification annonce une publication que la liste, lue plus tôt,
    // ne connaît pas encore.
    if (onglet == 'combines' || onglet == 'montante') {
      WidgetsBinding.instance.addPostFrameCallback((_) { if (mounted) _relireSections(); });
    }
  }

  void _relireSections() {
    ref.invalidate(combinesPubliesProvider);
    ref.invalidate(montantesProvider);
  }

  @override
  void dispose() {
    _dateScrollCtrl.dispose();
    _listScrollCtrl
      ..removeListener(_onListScroll)
      ..dispose();
    super.dispose();
  }

  bool _isSameDay(DateTime a, DateTime b) =>
      a.year == b.year && a.month == b.month && a.day == b.day;

  /// L'âge d'une copie, dit comme on le dirait à voix haute.
  ///
  /// « copie du 14/09 à 21:03 » n'aide pas à juger si c'est vieux. Ce qui
  /// compte, c'est le temps écoulé.
  String _dateCache(DateTime t) {
    final ecoule = DateTime.now().difference(t);
    if (ecoule.inMinutes < 1)  return tr(context, "à l'instant");
    if (ecoule.inMinutes < 60) return tr(context, "il y a {arg0} min", [ecoule.inMinutes]);
    if (ecoule.inHours   < 24) return tr(context, "il y a {arg0} h", [ecoule.inHours]);
    final j = ecoule.inDays;
    return j == 1 ? 'hier' : tr(context, "il y a {arg0} jours", [j]);
  }

  String _dateFilterStr(DateTime d) => '${d.year.toString().padLeft(4, '0')}-'
      '${d.month.toString().padLeft(2, '0')}-'
      '${d.day.toString().padLeft(2, '0')}';

  @override
  Widget build(BuildContext context) {
    final statusFilter      = ref.watch(statusFilterProvider);
    final hasPronosticFilter = ref.watch(hasPronosticFilterProvider);
    final daySummaryAsync   = ref.watch(daySummaryProvider(_dateFilterStr(_selectedDate)));
    final leagueFilter      = ref.watch(leagueFilterProvider);
    final oddsRange     = ref.watch(oddsRangeFilterProvider);
    final pagedState    = ref.watch(matchesPaginatedProvider);
    final authState     = ref.watch(authProvider);
    final favState      = ref.watch(favorisProvider).valueOrNull
        ?? const EtatFavoris();
    final isPremium     = authState is AuthAuthenticated && authState.user.isPremium;
    final favCount      = favState.matchIds.length + favState.ligues.length;
    final allMatches    = pagedState.matches;
    final showFavorites = _tab == _PronosticsTab.favorites;
    final showForYou    = _tab == _PronosticsTab.forYou;

    // Compteurs par jour (pour badges du sélecteur de dates) — endpoint dédié
    // sur toute la fenêtre visible (30j passés + 7j à venir), car allMatches
    // ne contient que le jour actuellement sélectionné (filtré côté serveur).
    final matchCountByDay = ref.watch(dayCountsProvider).valueOrNull ?? const <String, int>{};

    // Ligues disponibles pour le jour sélectionné (pour le filtre)
    final List<String> availableLeagues = [];
    for (final m in allMatches) {
      if (_isSameDay(m.matchDate, _selectedDate) && !availableLeagues.contains(m.league)) {
        availableLeagues.add(m.league);
      }
    }

    final activeAdvancedCount = (leagueFilter != null ? 1 : 0) +
        (oddsRange != OddsRange.all ? 1 : 0);

    // Matchs du jour, avant filtres avancés : la feuille s'en sert pour
    // annoncer combien de résultats donnera la sélection en cours.
    final matchsDuJour = allMatches
        .where((m) => _isSameDay(m.matchDate, _selectedDate))
        .toList();

    return Scaffold(
      appBar: _buildAppBar(
          context, activeAdvancedCount, availableLeagues, matchsDuJour),
      body: Column(children: [
        // ── Tab toggle ────────────────────────────────────────────────────────
        _TabToggle(
          tab:      _tab,
          favCount: favCount,
          combines: combinesVivants(ref.watch(combinesPubliesProvider).valueOrNull),
          montante: montantesVivantes(ref.watch(montantesProvider).valueOrNull),
          onTab: (t) {
            HapticFeedback.selectionClick();
            setState(() => _tab = t);
          },
        ),

        // ── Vue Pour Toi ──────────────────────────────────────────────────────
        if (showForYou) Expanded(
          child: ref.watch(forYouProvider).when(
            loading: () => _ShimmerList(),
            error:   (e, _) {
              // /for-you exige connexion + Premium — distinguer les deux cas
              // plutôt que d'afficher le DioException brut (401/403).
              final status = e is DioException ? e.response?.statusCode : null;
              if (status == 401) {
                return _AuthGateView(
                  icon:        Icons.login_rounded,
                  title:       tr(context, "Connecte-toi pour voir tes recommandations"),
                  message:     tr(context, "L'onglet \"Pour Toi\" propose des pronostics personnalisés selon tes équipes et ligues favorites."),
                  buttonLabel: tr(context, "Se connecter"),
                  onAction:    () => context.push('/auth/email?from=${Uri.encodeComponent('/pronostics')}'));
              }
              if (status == 403) {
                return _AuthGateView(
                  icon:        Icons.workspace_premium_rounded,
                  title:       tr(context, "Fonctionnalité réservée aux membres Premium"),
                  message:     tr(context, "Débloque des recommandations personnalisées selon tes préférences avec Premium."),
                  buttonLabel: tr(context, "Découvrir Premium"),
                  onAction:    () => goToPremium(context, ref));
              }
              return _ErrorView(
                message: e.toString().replaceAll('Exception:', '').trim(),
                onRetry: () => ref.invalidate(forYouProvider));
            },
            data: (d) => _ForYouView(data: d, isPremium: isPremium),
          ),
        ),

        // ── Vue Combinés (11 décembre 2026) ───────────────────────────────────
        if (_tab == _PronosticsTab.combines) const Expanded(child: VueCombinesPublies()),
        // ── Vue Montante (13 décembre 2026) ───────────────────────────────────
        if (_tab == _PronosticsTab.montante) const Expanded(child: VueMontantes()),

        // ── Vue Favoris ───────────────────────────────────────────────────────
        if (showFavorites) Expanded(
          child: ref.watch(favorisMatchsProvider).when(
            loading: () => _ShimmerList(),
            error: (e, _) {
              // /favorites exige juste une connexion (pas de Premium) — 401 seul à gérer.
              final status = e is DioException ? e.response?.statusCode : null;
              // Les équipes choisies au premier lancement se lisent sans compte.
              if (status == 401 && favState.equipes.isNotEmpty) {
                return _FavoritesView(
                  favMatches: const [], favState: favState, isPremium: isPremium, recommandes: const [],
                  onToggleLeague: (l) => ref.read(favorisProvider.notifier).basculerLigue(l));
              }
              if (status == 401) {
                return _AuthGateView(
                  icon:        Icons.login_rounded,
                  title:       tr(context, "Connecte-toi pour suivre tes matchs"),
                  message:     tr(context, "Suis tes matchs pour recevoir les buts en direct, et épingle tes ligues préférées pour les retrouver ici."),
                  buttonLabel: tr(context, "Se connecter"),
                  onAction:    () => context.push('/auth/email?from=${Uri.encodeComponent('/pronostics')}'));
              }
              return _ErrorView(
                message: e.toString().replaceAll('Exception:', '').trim(),
                onRetry: () => ref.invalidate(favorisMatchsProvider));
            },
            data: (favMatches) => _FavoritesView(
              favMatches: favMatches,
              favState:   favState,
              isPremium:  isPremium,
              recommandes: matchsRecommandes(pagedState.matches),
              onToggleLeague: (l) =>
                  ref.read(favorisProvider.notifier).basculerLigue(l),
            ),
          ),
        ),

        // ── Vue normale ───────────────────────────────────────────────────────
        if (_tab == _PronosticsTab.all) ...[
          AnimatedSize(
            key: const Key('barres-pronos'),
            duration: const Duration(milliseconds: 200),
            curve: Curves.easeOutCubic,
            alignment: Alignment.topCenter,
            child: !_barresVisibles ? const SizedBox(width: double.infinity) : Column(mainAxisSize: MainAxisSize.min, children: [
              _DateScrollBar(
                dates:           _dates,
                selectedDate:    _selectedDate,
                matchCountByDay: matchCountByDay,
                scrollController: _dateScrollCtrl,
                onSelect: (d) {
                  setState(() => _selectedDate = d);
                  // Envoyer la date au provider (format YYYY-MM-DD)
                  final dateStr = '${d.year.toString().padLeft(4,'0')}-'
                      '${d.month.toString().padLeft(2,'0')}-'
                      '${d.day.toString().padLeft(2,'0')}';
                  ref.read(pronosticsFilterProvider.notifier)
                      .update((f) => f.copyWith(dateFilter: dateStr));
                },
              ),
              _StatusFilterBar(
                selected: statusFilter,
                // Le nombre de matchs en direct ce jour-là, sur la puce même,
                // comme Sofascore (« En direct ● 535 événements »). La liste met
                // le direct en tête de pagination : les matchs chargés le
                // comptent tous.
                enDirect: pagedState.matches
                    .where((m) => m.status == MatchStatus.live && _isSameDay(m.matchDate, _selectedDate))
                    .length,
                onSelect: (s) {
                  HapticFeedback.selectionClick();
                  ref.read(statusFilterProvider.notifier).state = s;
                },
              ),
          ])),
          // Ces matchs viennent-ils d'une copie ?
          //
          // Le repli de cache existait, mais dans une branche que rien
          // n'atteignait : une coupure réseau donnait un écran d'erreur. Il
          // fonctionne désormais — et il faut le dire, sinon des pronostics
          // d'hier s'affichent comme ceux du jour.
          if (pagedState.cacheDe != null)
            Container(
              key: const Key('pronostics-hors-connexion'),
              width: double.infinity,
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
              color: context.cl.warning.withValues(alpha: 0.10),
              child: Row(children: [
                Icon(Icons.cloud_off_rounded,
                    size: 14, color: context.cl.warning),
                const SizedBox(width: 8),
                Expanded(child: Text(
                  tr(context, "Hors connexion — copie du {arg0}", [_dateCache(pagedState.cacheDe!)]),
                  style: TextStyle(color: context.cl.textS, fontSize: 11))),
                TextButton(
                  onPressed: () =>
                      ref.read(matchesPaginatedProvider.notifier).refresh(),
                  style: TextButton.styleFrom(
                      padding: const EdgeInsets.symmetric(horizontal: 8),
                      minimumSize: Size.zero,
                      tapTargetSize: MaterialTapTargetSize.shrinkWrap),
                  child:  Text(tr(context, "Actualiser"),
                      style: TextStyle(fontSize: 11, color: context.cl.warning)),
                ),
              ]),
            ),
          Expanded(
            child: pagedState.isInitialLoading
              ? _ShimmerList()
              : pagedState.error != null && pagedState.matches.isEmpty
              ? _ErrorView(
                  message: pagedState.error!,
                  onRetry: () => ref.read(matchesPaginatedProvider.notifier).refresh())
              : Builder(builder: (context) {
                final matches = pagedState.matches;
                // Filtrer par date sélectionnée
                var filtered = matches
                    .where((m) => _isSameDay(m.matchDate, _selectedDate))
                    .toList();

                // Filtrer par statut
                if (statusFilter != null) {
                  filtered = filtered.where((m) => m.status == statusFilter).toList();
                }

                // Filtrer par ligue
                if (leagueFilter != null) {
                  filtered = filtered.where((m) => m.league == leagueFilter).toList();
                }

                // Filtrer par plage de cote
                if (oddsRange != OddsRange.all) {
                  filtered = filtered.where((m) {
                    final o = m.oddsRecommended;
                    return switch (oddsRange) {
                      OddsRange.under15    => o > 0 && o < 1.5,
                      OddsRange.from15to25 => o >= 1.5 && o < 2.5,
                      OddsRange.from25to4  => o >= 2.5 && o < 4.0,
                      OddsRange.over4      => o >= 4.0,
                      OddsRange.all        => true,
                    };
                  }).toList();
                }

                // Stats du jour — totaux réels (indépendants de la pagination) si
                // disponibles, sinon repli sur la page déjà chargée le temps du fetch.
                final dayAll     = matches.where((m) => _isSameDay(m.matchDate, _selectedDate)).toList();
                final daySummary = daySummaryAsync.valueOrNull;
                final statTotal  = daySummary?.total         ?? dayAll.length;
                final statPronos = daySummary?.withPronostic ?? dayAll.where((m) => m.hasPronostic).length;
                final statLive   = daySummary?.live          ?? dayAll.where((m) => m.status == MatchStatus.live).length;

                final hasAnyFilter = statusFilter != null || hasPronosticFilter ||
                    leagueFilter != null || oddsRange != OddsRange.all;

                if (filtered.isEmpty) {
                  return Column(children: [
                    if (statTotal > 0)
                      _DayStatsBar(
                        total: statTotal, pronos: statPronos, live: statLive,
                        showOnlyPronos: hasPronosticFilter,
                        onToggleShowOnlyPronos: () => ref
                            .read(hasPronosticFilterProvider.notifier).state = !hasPronosticFilter,
                      ),
                    Expanded(child: _EmptyView(
                      date:          _selectedDate,
                      hasFilter:     hasAnyFilter,
                      onClearFilter: () {
                        ref.read(statusFilterProvider.notifier).state = null;
                        ref.read(hasPronosticFilterProvider.notifier).state = false;
                        ref.read(leagueFilterProvider.notifier).state = null;
                        ref.read(oddsRangeFilterProvider.notifier).state = OddsRange.all;
                      },
                    )),
                  ]);
                }

                // Répartition en 4 paliers de statut — met en avant le
                // contenu à forte valeur (pronostics) au lieu de le disperser
                // section de ligue par section de ligue. Chaque palier reste
                // trié compétition majeure → mineure en interne, et un match
                // LIVE sans prono reste dans le palier "En direct" (pas noyé
                // parmi les analyses en cours) car c'est l'info la plus
                // urgente pour l'utilisateur, prono ou pas.
                final liveMatches = filtered
                    .where((m) => m.status == MatchStatus.live).toList();
                final upcomingPronoMatches = filtered
                    .where((m) => m.status == MatchStatus.upcoming && m.hasPronostic).toList();
                final analysisMatches = filtered
                    .where((m) => m.status == MatchStatus.upcoming && !m.hasPronostic).toList();
                final finishedMatches = filtered
                    .where((m) => m.status == MatchStatus.finished).toList();

                final tierWidgets = <Widget>[
                  ..._buildTierSection(context,
                      label:    tr(context, "En direct"),
                      icon:     Icons.radio_button_checked_rounded,
                      color:    context.cl.error,
                      matches:  liveMatches,
                      favLeagues: favState.ligues,
                      isPremium: isPremium),
                  ..._buildTierSection(context,
                      label:    tr(context, "Pronostics du jour"),
                      icon:     Icons.analytics_outlined,
                      color:    AppColors.primary,
                      matches:  upcomingPronoMatches,
                      favLeagues: favState.ligues,
                      isPremium: isPremium),
                  ..._buildTierSection(context,
                      label:    tr(context, "Sans analyse publiée"),
                      icon:     Icons.hourglass_top_rounded,
                      color:    context.cl.textM,
                      matches:  analysisMatches,
                      favLeagues: favState.ligues,
                      isPremium: isPremium),
                  ..._buildTierSection(context,
                      label:    tr(context, "Terminés"),
                      icon:     Icons.check_circle_outline_rounded,
                      color:    context.cl.success,
                      matches:  finishedMatches,
                      favLeagues: favState.ligues,
                      isPremium: isPremium),
                ];

                return RefreshIndicator(
                  color: AppColors.primary,
                  onRefresh: () async {
                    _relireSections();
                    ref.read(matchesPaginatedProvider.notifier).refresh();
                  },
                  child: Builder(builder: (context) {
                    // Liste paresseuse.
                    //
                    // `ListView(children:)` construisait et disposait **toutes**
                    // les cartes du jour — soixante et plus les jours chargés —
                    // pour six visibles à l'écran.
                    //
                    // L'animation d'entrée était pire : chaque carte portait un
                    // délai `palier + ligue*80 + rang*60`, qui croît sans borne.
                    // Une carte en huitième ligue attendait plus d'une seconde
                    // et demie, hors écran, pour rien.
                    //
                    // Elle est désormais appliquée ici, sur les seuls premiers
                    // éléments : c'est la seule fenêtre où un décalage se voit.
                    // Au-delà, la carte apparaît telle quelle — ce qui est aussi
                    // ce qu'il faut quand elle arrive par défilement, sinon elle
                    // resterait vide le temps d'un délai déjà écoulé.
                    final elements = <Widget>[
                      _DayStatsBar(
                        total: statTotal, pronos: statPronos, live: statLive,
                        showOnlyPronos: hasPronosticFilter,
                        onToggleShowOnlyPronos: () => ref
                            .read(hasPronosticFilterProvider.notifier).state = !hasPronosticFilter,
                      ),
                      // Le code promo du partenaire (7 novembre 2026).
                      const BandeauCodePromo(),
                      if (hasAnyFilter)
                        _ActiveFiltersBar(
                          statusFilter:  statusFilter,
                          leagueFilter:  leagueFilter,
                          oddsRange:     oddsRange,
                          onClear:       () {
                            ref.read(statusFilterProvider.notifier).state = null;
                            ref.read(hasPronosticFilterProvider.notifier).state = false;
                            ref.read(leagueFilterProvider.notifier).state = null;
                            ref.read(oddsRangeFilterProvider.notifier).state = OddsRange.all;
                          },
                        ),
                      ...tierWidgets,
                      // Footer infinite scroll
                      if (pagedState.isLoadingMore)
                        const Padding(
                          padding: EdgeInsets.symmetric(vertical: 20),
                          child: Center(child: CircularProgressIndicator(
                            strokeWidth: 2, color: AppColors.primary)),
                        ),
                      if (!pagedState.hasMore && matches.isNotEmpty)
                        Padding(
                          padding: const EdgeInsets.symmetric(vertical: 16),
                          child: Center(child: Text(
                            tr(context, "Tous les matchs sont chargés"),
                            style: TextStyle(color: context.cl.textM, fontSize: 12),
                          )),
                        ),
                    ];

                    return ListView.builder(
                      controller: _listScrollCtrl,
                      padding: EdgeInsets.fromLTRB(
                        margeEcran, 0, margeEcran, bottomNavSpace(context)),
                      itemCount:  elements.length,
                      itemBuilder: (context, i) => context.entree(elements[i], i, ecran: 'pronos'),
                    );
                  }),
                );
              }),
          ),
        ],
      ]),
    );
  }

  // Construit un palier de statut (ex. "En direct") : en-tête de palier,
  // puis les matchs groupés par ligue (majeure → mineure), et au sein de
  // chaque ligue triés LIVE d'abord puis prono d'abord puis par heure —
  // ce dernier tri ne change rien dans les paliers déjà homogènes (ex.
  // "Pronostics du jour" n'a que des matchs avec prono), mais reste utile
  // pour "Terminés" où les matchs sans prono ne doivent pas passer devant
  // ceux qui ont un résultat à afficher.
  List<Widget> _buildTierSection(
    BuildContext context, {
    required String label,
    required IconData icon,
    required Color color,
    required List<MatchEntity> matches,
    required Set<String> favLeagues,
    required bool isPremium,
  }) {
    if (matches.isEmpty) return const [];

    final Map<String, List<MatchEntity>> byLeague = {};
    for (final m in matches) {
      byLeague.putIfAbsent(m.league, () => []).add(m);
    }
    for (final league in byLeague.keys) {
      byLeague[league]!.sort((a, b) {
        if (a.status == MatchStatus.live && b.status != MatchStatus.live) return -1;
        if (b.status == MatchStatus.live && a.status != MatchStatus.live) return 1;
        if (a.hasPronostic && !b.hasPronostic) return -1;
        if (b.hasPronostic && !a.hasPronostic) return 1;
        return a.matchDate.compareTo(b.matchDate);
      });
    }
    final leagues = byLeague.keys.toList()
      ..sort((a, b) {
        final tierCmp = _leagueImportance(a).compareTo(_leagueImportance(b));
        if (tierCmp != 0) return tierCmp;
        return byLeague[a]!.first.matchDate
            .compareTo(byLeague[b]!.first.matchDate);
      });

    final widgets = <Widget>[
      _TierSectionHeader(
        label: label, icon: icon, color: color, count: matches.length),
    ];

    for (final league in leagues) {
      widgets.add(
        _LeagueSectionHeader(
          league:      league,
          leagueCode:  byLeague[league]!.first.leagueCountry,
          count:       byLeague[league]!.length,
          isFav:       favLeagues.contains(league),
          onToggleFav: () =>
              ref.read(favorisProvider.notifier).basculerLigue(league),
        ),
      );
      // La grande carte pour les matchs qui ont un pronostic ; une ligne
      // pour les autres, toutes dans un même bloc (ligne_match_compacte.dart).
      final duLot = byLeague[league]!;
      widgets.addAll(duLot.where((m) => m.hasPronostic).map((m) =>
        MatchCardWidget(match: m, isPremiumUser: isPremium)));
      final sansProno = duLot.where((m) => !m.hasPronostic).toList();
      if (sansProno.isNotEmpty) widgets.add(BlocLignesMatch(matchs: sansProno));
      widgets.add(const SizedBox(height: 4));
    }

    return widgets;
  }

  AppBar _buildAppBar(
    BuildContext context,
    int activeAdvancedCount,
    List<String> availableLeagues,
    List<MatchEntity> matchsDuJour,
  ) => AppBar(
    toolbarHeight: hauteurEnteteOnglet,
    titleSpacing: 16,
    centerTitle: false,
    automaticallyImplyLeading: false,
    backgroundColor: context.cl.bg,
    elevation: 0,
    scrolledUnderElevation: 0,
    title: const FittedBox(fit: BoxFit.scaleDown,
      alignment: Alignment.centerLeft,
      child: LogotypePronoWin(taille: 30)),
    actions: [
      // Bouton recherche
      Semantics(
        label: tr(context, "Rechercher"),
        button: true,
        child: GestureDetector(
          onTap: () => context.push('/recherche'),
          child: ActionEntete(
            child: ExcludeSemantics(
              child: Icon(Icons.search_rounded, color: context.cl.textS, size: 24)),
          ),
        ),
      ),
      const SizedBox(width: 4),
      // Bouton filtres avancés
      Semantics(
        label: activeAdvancedCount > 0
          ? tr(context, "Filtres avancés actifs : {arg0}", [activeAdvancedCount])
          : tr(context, "Filtres avancés"),
        button: true,
        child: GestureDetector(
          onTap: () {
            HapticFeedback.selectionClick();
            showModalBottomSheet(
              context: context,
              backgroundColor: Colors.transparent,
              isScrollControlled: true,
              builder: (_) => _AdvancedFilterSheet(
                availableLeagues: availableLeagues,
                matchsDuJour:     matchsDuJour,
                currentLeague:    ref.read(leagueFilterProvider),
                currentOdds:      ref.read(oddsRangeFilterProvider),
                afficherCotes:    !ref.read(sansPariProvider),
                onApply: (league, odds) {
                  ref.read(leagueFilterProvider.notifier).state = league;
                  ref.read(oddsRangeFilterProvider.notifier).state = odds;
                },
                onReset: () {
                  ref.read(leagueFilterProvider.notifier).state = null;
                  ref.read(oddsRangeFilterProvider.notifier).state = OddsRange.all;
                },
              ),
            );
          },
          child: ActionEntete(
            child: ExcludeSemantics(
              child: Stack(clipBehavior: Clip.none, children: [
                Icon(Icons.tune_rounded, color: activeAdvancedCount > 0
                    ? AppColors.primary : context.cl.textS, size: 24),
                if (activeAdvancedCount > 0) Positioned(
                  top: -3, right: -3,
                  child: Container(
                    width: 15, height: 15,
                    decoration: BoxDecoration(
                      color: AppColors.primaryBouton, shape: BoxShape.circle,
                      border: Border.all(color: context.cl.bg, width: 1.5)),
                    child: Center(child: Text('$activeAdvancedCount',
                      style: const TextStyle(
                        color: Colors.white, fontSize: 11,
                        fontWeight: FontWeight.w700))))),
              ]),
            ),
          ),
        ),
      ),
      const SizedBox(width: 4),
      // Le compteur de non-lues était lu en tête du `build` de la page.
      // Une notification qui arrivait reconstruisait donc **tout l'écran** :
      // la barre de dates, les filtres, et surtout l'assemblage de la liste —
      // où chaque ligue est retriée à chaque passage. Pour un chiffre dans un
      // rond de seize pixels.
      //
      // `Consumer` borne la reconstruction à la pastille elle-même.
      Consumer(builder: (context, ref, _) {
        final unread = ref.watch(unreadCountProvider);
        return Semantics(
          label: unread > 0
              ? tr(context, "Notifications non lues : {arg0}", [unread])
              : tr(context, "Notifications"),
          button: true,
          child: GestureDetector(
            onTap: () => context.push('/notifications'),
            child: ActionEntete(
              child: ExcludeSemantics(
                child: Stack(clipBehavior: Clip.none, children: [
                  Icon(Icons.notifications_none_rounded,
                      color: context.cl.textS, size: 26),
                  if (unread > 0) Positioned(
                    top: -3, right: -3,
                    child: Container(
                      width: 16, height: 16,
                      decoration: BoxDecoration(
                        color: AppColors.fondErreur, shape: BoxShape.circle,
                        border: Border.all(color: context.cl.bg, width: 1.5)),
                      child: Center(
                        child: Text(unread > 9 ? '9+' : '$unread',
                          style: const TextStyle(
                            color: Colors.white, fontSize: 11,
                            fontWeight: FontWeight.w700))))),
                ]),
              ),
            ),
          ),
        );
      }),
      const SizedBox(width: 16),
    ],
  );
}

// ══════════════════════════════════════════════════════════════════════════════
// FILTRE STATUT
// ══════════════════════════════════════════════════════════════════════════════
class _StatusFilterBar extends StatelessWidget {
  final MatchStatus? selected;
  final void Function(MatchStatus?) onSelect;
  /// Matchs en direct le jour affiché : écrit sur la puce LIVE.
  final int enDirect;
  const _StatusFilterBar({required this.selected, required this.onSelect, this.enDirect = 0});

  @override
  Widget build(BuildContext context) {
    final filters = <MatchStatus?, _StatusMeta>{
      null:                  _StatusMeta(tr(context, "Tous"),     Icons.apps_rounded,               context.cl.textS),
      MatchStatus.upcoming:  _StatusMeta(tr(context, "À venir"),  Icons.schedule_rounded,           context.cl.info),
      MatchStatus.live:      _StatusMeta('LIVE',     Icons.radio_button_checked_rounded, context.cl.error),
      MatchStatus.finished:  _StatusMeta(tr(context, "Terminés"), Icons.check_circle_outline_rounded, context.cl.success),
    };

    return Container(
      color: context.cl.bg,
      padding: const EdgeInsets.fromLTRB(margeEcran, 0, margeEcran, 10),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Row(
          children: filters.entries.map((e) {
            final active = selected == e.key;
            final meta   = e.value;
            final compte = e.key == MatchStatus.live && enDirect > 0 ? enDirect : null;
            return Semantics(
              label:    compte == null ? meta.label
                  : tr(context, "{arg0}, {arg1} matchs en direct", [meta.label, compte]),
              selected: active,
              button:   true,
              child: GestureDetector(
                onTap: () => onSelect(e.key),
                child: ExcludeSemantics(
                  child: AnimatedContainer(
                    duration: const Duration(milliseconds: 180),
                    margin: const EdgeInsets.only(right: 8),
                    padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 6),
                    decoration: BoxDecoration(
                      color: active ? meta.color.withValues(alpha: 0.15) : context.cl.surface,
                      borderRadius: BorderRadius.circular(20),
                      border: Border.all(
                        color: active ? meta.color : context.cl.borderSoft,
                        width: active ? 1 : 0.5)),
                    child: Row(mainAxisSize: MainAxisSize.min, children: [
                      Icon(meta.icon, size: 13,
                        color: active ? meta.color : context.cl.textM),
                      const SizedBox(width: 5),
                      Text(meta.label, style: TextStyle(
                        color: active ? meta.color : context.cl.textS,
                        fontSize: 12,
                        fontWeight: active ? FontWeight.w700 : FontWeight.w400)),
                      if (compte != null) ...[
                        const SizedBox(width: 6),
                        Container(
                          key: const Key('compte-direct'),
                          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
                          decoration: BoxDecoration(
                            color: meta.color,
                            borderRadius: BorderRadius.circular(10)),
                          child: Text('$compte', style: const TextStyle(
                            color: Colors.white, fontSize: 11, fontWeight: FontWeight.w800,
                            fontFeatures: [FontFeature.tabularFigures()])),
                        ),
                      ],
                    ]),
                  ),
                ),
              ),
            );
          }).toList(),
        ),
      ),
    );
  }
}

class _StatusMeta {
  final String label; final IconData icon; final Color color;
  const _StatusMeta(this.label, this.icon, this.color);
}

// ══════════════════════════════════════════════════════════════════════════════
// SÉLECTEUR DE DATE HORIZONTAL
// ══════════════════════════════════════════════════════════════════════════════
///
/// ── Toujours centrée sur le jour choisi ──────────────────────────────────────
///
/// Le recentrage n'avait lieu qu'une fois, au premier affichage de la page.
/// Or la bande est reconstruite à chaque retour sur l'onglet « Pronos » —
/// depuis « Pour toi », la recherche, les filtres —, et une liste neuve
/// repart de son début : trente jours en arrière. Vu en test : la bande
/// montrait « sam. 5, dim. 6… » de septembre, le jour choisi hors de vue, et
/// rien ne disait le mois — « sam. 5 » se lisait comme aujourd'hui, lundi 5.
///
/// Elle se recentre désormais à chaque construction et à chaque changement de
/// jour, et le 1er de chaque mois porte le nom du mois.
class _DateScrollBar extends StatefulWidget {
  final List<DateTime> dates;
  final DateTime selectedDate;
  final Map<String, int> matchCountByDay;
  final void Function(DateTime) onSelect;
  /// Celui de la page, qui le libère : la bande ne fait que le piloter.
  final ScrollController scrollController;

  const _DateScrollBar({
    required this.dates,
    required this.selectedDate,
    required this.matchCountByDay,
    required this.onSelect,
    required this.scrollController,
  });

  @override
  State<_DateScrollBar> createState() => _DateScrollBarState();
}

class _DateScrollBarState extends State<_DateScrollBar> {
  /// L'espace entre deux pastilles.
  static const _ecart = 8.0;

  /// La largeur d'une pastille, la même que celle qu'on dessine.
  ///
  /// Le calcul supposait 52 px quand la pastille en faisait 56 : le jour
  /// choisi glissait de 4 px par pastille, une demi-pastille au trentième jour.
  double _largeur(BuildContext context) =>
      56 * MediaQuery.textScalerOf(context).scale(1).clamp(1.0, 1.4);

  ScrollController get _ctrl => widget.scrollController;

  /// Le décalage qui place le jour choisi au milieu d'une bande large de
  /// [largeurVue].
  double _decalagePour(BuildContext context, double largeurVue) {
    final i = widget.dates.indexWhere((d) => _isSameDay(d, widget.selectedDate));
    if (i < 0) return 0;
    final l = _largeur(context);
    return (i * (l + _ecart) + l / 2 - largeurVue / 2).clamp(0.0, double.infinity);
  }

  // La bande s'ouvre sur le jour choisi (28 novembre 2026). Sur un iPhone,
  // elle s'ouvrait sur le vendredi d'il y a huit jours, aujourd'hui hors de
  // l'écran (vidéo du 28 novembre) : le saut d'après la première image
  // butait sur une longueur de liste estimée d'après les seules premières
  // pastilles, et sur une largeur de pastille fausse. Toutes les pastilles
  // sont désormais construites (`cacheExtent`), et la largeur est la bonne.

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _centrer(anime: false));
  }

  @override
  void didUpdateWidget(covariant _DateScrollBar avant) {
    super.didUpdateWidget(avant);
    if (!_isSameDay(avant.selectedDate, widget.selectedDate)) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _centrer(anime: true));
    }
  }

  /// Amène la pastille du jour choisi au milieu de la bande.
  void _centrer({required bool anime}) {
    // Une seule bande à la fois sur ce contrôleur : pendant une transition,
    // `position` lèverait une erreur et le recentrage se perdrait.
    if (!mounted || _ctrl.positions.length != 1) return;
    final position = _ctrl.position;
    final cible = _decalagePour(context, position.viewportDimension)
        .clamp(0.0, position.maxScrollExtent);
    if (anime) {
      _ctrl.animateTo(cible, duration: const Duration(milliseconds: 250), curve: Curves.easeOut);
    } else {
      _ctrl.jumpTo(cible);
    }
  }

  bool _isSameDay(DateTime a, DateTime b) =>
      a.year == b.year && a.month == b.month && a.day == b.day;

  /// Le calendrier (10 novembre 2026, comme celui de Sofascore) : aller à un
  /// jour sans faire défiler trente pastilles. Il couvre les jours de la
  /// bande, ceux pour lesquels le serveur publie des matchs.
  Future<void> _ouvrirCalendrier() async {
    final choisi = await showDatePicker(
      context: context,
      initialDate: widget.selectedDate,
      firstDate: widget.dates.first,
      lastDate: widget.dates.last,
      currentDate: DateTime.now(),
      helpText: tr(context, "Aller au jour"),
      cancelText: tr(context, "Annuler"),
      confirmText: tr(context, "Confirmer"),
      builder: (ctx, child) => Theme(
        data: Theme.of(ctx).copyWith(
          colorScheme: Theme.of(ctx).colorScheme.copyWith(
            primary: AppColors.primary, onPrimary: Colors.white)),
        child: child!,
      ),
    );
    if (choisi == null || !mounted) return;
    // La pastille de ce jour, pas la date nue du calendrier : la page compare
    // aux siennes.
    final jour = widget.dates.firstWhere((d) => _isSameDay(d, choisi), orElse: () => choisi);
    HapticFeedback.selectionClick();
    widget.onSelect(jour);
  }

  int _countForDate(DateTime d) {
    // Format YYYY-MM-DD zero-paddé — doit matcher les clés renvoyées par
    // GET /pronostics/counts-by-day (dayCountsProvider).
    final key = '${d.year.toString().padLeft(4, '0')}-'
        '${d.month.toString().padLeft(2, '0')}-'
        '${d.day.toString().padLeft(2, '0')}';
    return widget.matchCountByDay[key] ?? 0;
  }

  @override
  Widget build(BuildContext context) {
    final now = DateTime.now();

    // Hauteur proportionnelle à l'échelle de texte.
    //
    // La pastille empile trois lignes — jour, quantième, nombre de matchs —
    // dans une boîte qui était figée à 72 px. Une liste horizontale exige une
    // hauteur bornée, d'où le `SizedBox` ; mais bornée ne veut pas dire
    // constante. À 1,4× le contenu dépassait, et c'est ce widget qui plafonnait
    // le réglage d'accessibilité de toute l'application.
    final echelle = MediaQuery.textScalerOf(context).scale(1);
    final aujourdhuiChoisi = _isSameDay(widget.selectedDate, now);
    final aujourdhui = widget.dates.firstWhere((d) => _isSameDay(d, now), orElse: () => now);

    return Container(
      color: context.cl.bg,
      padding: const EdgeInsets.fromLTRB(4, 6, margeEcran, 6),
      child: Row(children: [
        IconButton(
          key: const Key('calendrier-pronos'),
          tooltip: tr(context, "Choisir un jour"),
          visualDensity: VisualDensity.compact,
          icon: Icon(Icons.calendar_month_rounded, color: context.cl.textS, size: 22),
          onPressed: _ouvrirCalendrier,
        ),
        Expanded(child: SizedBox(
        // Deux lignes, plus trois (9 novembre 2026) : le nombre de matchs
        // passe à côté du jour.
        height: 50 * echelle,
        child: ListView.separated(
          controller: _ctrl,
          scrollDirection: Axis.horizontal,
          // Toutes les pastilles construites : la longueur de la bande est
          // alors exacte, et le saut vers le jour choisi ne bute plus sur une
          // estimation.
          cacheExtent: (widget.dates.length + 1) * (_largeur(context) + _ecart),
          itemCount: widget.dates.length,
          separatorBuilder: (_, _) => const SizedBox(width: _ecart),
          itemBuilder: (_, i) {
            final date       = widget.dates[i];
            final isSelected = _isSameDay(date, widget.selectedDate);
            final isToday    = _isSameDay(date, now);
            final count      = _countForDate(date);
            final hasMatches = count > 0;
            // Le 1er du mois porte le nom du mois : sans repère, « sam. 5 »
            // d'un autre mois se confondait avec le 5 du mois en cours.
            final dayName    = isToday
                ? tr(context, "Auj.")
                : date.day == 1
                    ? DateFormat('MMM').format(date)
                    : DateFormat('E').format(date);

            return GestureDetector(
              onTap: () {
                HapticFeedback.selectionClick();
                widget.onSelect(date);
              },
              child: AnimatedContainer(
                duration: const Duration(milliseconds: 200),
                width: _largeur(context),
                decoration: BoxDecoration(
                  color: isSelected
                      ? AppColors.primary
                      : hasMatches
                          ? context.cl.surface
                          : context.cl.surfaceD,
                  borderRadius: BorderRadius.circular(14),
                  border: Border.all(
                    color: isSelected
                        ? AppColors.primary
                        : isToday
                            ? AppColors.primary.withValues(alpha: 0.4)
                            : context.cl.borderSoft,
                    width: isSelected ? 0 : 0.8),
                  boxShadow: isSelected
                      ? [BoxShadow(color: AppColors.primary.withValues(alpha: 0.35),
                          blurRadius: 10, offset: const Offset(0, 3))]
                      : null,
                ),
                child: Column(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Text(dayName, style: TextStyle(
                      color: isSelected
                          ? Colors.white.withValues(alpha: 0.85)
                          : hasMatches ? context.cl.textS : context.cl.textM,
                      fontSize: 11, fontWeight: FontWeight.w500)),
                    FittedBox(
                      fit: BoxFit.scaleDown,
                      child: Row(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.center, children: [
                        Text('${date.day}', style: TextStyle(
                          color: isSelected
                              ? Colors.white
                              : hasMatches ? context.cl.textP : context.cl.textM,
                          fontSize: 16, fontWeight: FontWeight.w700)),
                        // Le nombre de matchs, à côté du jour, dans une
                        // pastille teintée (28 novembre 2026) : collé au
                        // quantième, « 21 59 » se lisait comme une heure.
                        if (hasMatches) ...[
                          const SizedBox(width: 4),
                          Container(
                            key: ValueKey('compte-$count'),
                            padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
                            decoration: BoxDecoration(
                              color: isSelected
                                  ? Colors.white.withValues(alpha: 0.22)
                                  : context.cl.accent.withValues(alpha: 0.12),
                              borderRadius: BorderRadius.circular(6)),
                            child: Text('$count',
                              semanticsLabel: tr(context, "{arg0} matchs", [count]),
                              style: TextStyle(
                                color: isSelected ? Colors.white : context.cl.accent,
                                fontSize: 11, fontWeight: FontWeight.w700, height: 1.1)),
                          ),
                        ],
                      ]),
                    ),
                  ],
                ),
              ),
            );
          },
        ),
        )),
        // Revenir à aujourd'hui d'un geste, une fois parti dans le calendrier
        // ou trente jours en arrière.
        if (!aujourdhuiChoisi) Padding(
          padding: const EdgeInsets.only(left: 8),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 104),
            child: ActionChip(
              key: const Key('retour-aujourdhui'),
              label: FittedBox(fit: BoxFit.scaleDown, child: Text(tr(context, "Aujourd'hui"))),
              labelStyle: TextStyle(color: context.cl.accent, fontSize: 12, fontWeight: FontWeight.w700),
              backgroundColor: AppColors.primary.withValues(alpha: 0.12),
              side: BorderSide(color: AppColors.primary.withValues(alpha: 0.4)),
              visualDensity: VisualDensity.compact,
              padding: const EdgeInsets.symmetric(horizontal: 4),
              onPressed: () {
                HapticFeedback.selectionClick();
                widget.onSelect(aujourdhui);
              },
            ),
          ),
        ),
      ]),
    );
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// BARRE STATS DU JOUR
// ══════════════════════════════════════════════════════════════════════════════
class _DayStatsBar extends StatelessWidget {
  final int total;
  final int pronos;
  final int live;
  final bool showOnlyPronos;
  final VoidCallback onToggleShowOnlyPronos;
  const _DayStatsBar({
    required this.total,
    required this.pronos,
    required this.live,
    required this.showOnlyPronos,
    required this.onToggleShowOnlyPronos,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.fromLTRB(0, 10, 0, 6),
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
      decoration: BoxDecoration(
        color: context.cl.surface,
        border: Border(
          bottom: BorderSide(color: context.cl.border, width: 0.5),
          top:    BorderSide(color: context.cl.border, width: 0.5),
        ),
      ),
      child: Row(children: [
        _StatPill(
          icon: Icons.sports_soccer_rounded,
          label: AppStrings.of(context).count(total, one: "{arg0} match", other: "{arg0} matchs"),
          color: showOnlyPronos ? context.cl.textM : context.cl.textS,
          selected: !showOnlyPronos,
          onTap: showOnlyPronos ? onToggleShowOnlyPronos : null),
        _StatDivider(),
        _StatPill(
          icon: Icons.analytics_outlined,
          label: AppStrings.of(context).count(pronos, one: "{arg0} prono", other: "{arg0} pronos"),
          color: AppColors.primary,
          selected: showOnlyPronos,
          onTap: showOnlyPronos ? null : onToggleShowOnlyPronos),
        if (live > 0) ...[
          _StatDivider(),
          _StatPill(
            icon: Icons.radio_button_checked_rounded,
            label: '$live LIVE',
            color: context.cl.error,
            pulse: true),
        ],
      ]),
    ).animate(value: _apparitionPronos).fadeIn(duration: 300.ms).slideY(begin: -0.05, end: 0);
  }
}

class _StatPill extends StatelessWidget {
  final IconData icon;
  final String label;
  final Color color;
  final bool pulse;
  final bool selected;
  final VoidCallback? onTap;
  const _StatPill({
    required this.icon,
    required this.label,
    required this.color,
    this.pulse = false,
    this.selected = false,
    this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    Widget iconWidget = Icon(icon, size: 13, color: color);
    if (pulse) {
      iconWidget = iconWidget
        .animate(onPlay: (c) { if (!context.animationsReduites) c.repeat(reverse: true); })
        .fade(begin: 1, end: 0.3, duration: 700.ms);
    }
    final content = Container(
      padding: onTap != null || selected
          ? const EdgeInsets.symmetric(horizontal: 8, vertical: 4)
          : EdgeInsets.zero,
      decoration: selected && onTap == null
          ? BoxDecoration(
              color: color.withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(20))
          : null,
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        iconWidget,
        const SizedBox(width: 5),
        Text(label, style: TextStyle(
          color: color, fontSize: 12, fontWeight: FontWeight.w600)),
      ]),
    );

    if (onTap == null) return content;
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(20),
      child: content,
    );
  }
}

class _StatDivider extends StatelessWidget {
  @override
  Widget build(BuildContext context) => Container(
    width: 1, height: 14,
    margin: const EdgeInsets.symmetric(horizontal: 12),
    color: context.cl.border);
}

// ══════════════════════════════════════════════════════════════════════════════
// EN-TÊTE DE PALIER (En direct / Pronostics du jour / Analyse en cours / Terminés)
// ══════════════════════════════════════════════════════════════════════════════
class _TierSectionHeader extends StatelessWidget {
  final String label;
  final IconData icon;
  final Color color;
  final int count;

  const _TierSectionHeader({
    required this.label,
    required this.icon,
    required this.color,
    required this.count,
  });

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(2, 18, 2, 4),
    child: Row(children: [
      Icon(icon, size: 16, color: color),
      const SizedBox(width: 7),
      Text(label.toUpperCase(), style: TextStyle(
        color: color, fontSize: 12, fontWeight: FontWeight.w700, letterSpacing: 0.6)),
      const SizedBox(width: 8),
      Expanded(child: Container(height: 1, color: color.withValues(alpha: 0.18))),
      const SizedBox(width: 8),
      Text('$count', style: TextStyle(
        color: context.cl.textM, fontSize: 12, fontWeight: FontWeight.w600)),
    ]),
  );
}

// ══════════════════════════════════════════════════════════════════════════════
// EN-TÊTE DE SECTION LIGUE
// ══════════════════════════════════════════════════════════════════════════════
class _LeagueSectionHeader extends StatelessWidget {
  final String league;
  final String leagueCode;
  final int    count;
  final bool        isFav;
  final VoidCallback? onToggleFav;

  const _LeagueSectionHeader({
    required this.league,
    required this.leagueCode,
    required this.count,
    this.isFav      = false,
    this.onToggleFav,
  });

  String get _leagueEmoji => switch (leagueCode.toUpperCase()) {
    'PL'  => '🏴󠁧󠁢󠁥󠁮󠁧󠁿',
    'BL1' => '🇩🇪',
    'SA'  => '🇮🇹',
    'PD'  => '🇪🇸',
    'FL1' => '🇫🇷',
    'CL'  => '⭐',
    'WC'  => '🌍',
    _     => '⚽',
  };

  @override
  Widget build(BuildContext context) => Container(
    margin: const EdgeInsets.only(top: 12, bottom: 8),
    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
    decoration: BoxDecoration(
      color: context.cl.surface,
      borderRadius: BorderRadius.circular(12),
      border: Border.all(color: context.cl.border, width: 0.5)),
    child: Row(children: [
      Text(_leagueEmoji, style: const TextStyle(fontSize: 16)),
      const SizedBox(width: 8),
      Expanded(child: Text(league, style: TextStyle(
        color: context.cl.textP, fontSize: 13, fontWeight: FontWeight.w700))),
      Container(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
        decoration: BoxDecoration(
          color: AppColors.primary.withValues(alpha: 0.12),
          borderRadius: BorderRadius.circular(8)),
        child: Text(AppStrings.of(context).count(count, one: "{arg0} match", other: "{arg0} matchs"),
          style: TextStyle(
            color: context.cl.accent, fontSize: 11, fontWeight: FontWeight.w600))),
      if (onToggleFav != null) ...[
        const SizedBox(width: 8),
        Semantics(
          label:  isFav ? tr(context, "Désépingler cette ligue") : tr(context, "Épingler cette ligue"),
          button: true,
          child: GestureDetector(
            onTap: () {
              HapticFeedback.selectionClick();
              onToggleFav!();
            },
            child: ExcludeSemantics(
              child: AnimatedSwitcher(
                duration: const Duration(milliseconds: 200),
                child: Icon(
                  isFav ? Icons.push_pin_rounded : Icons.push_pin_outlined,
                  key: ValueKey(isFav),
                  size: 16,
                  color: isFav ? AppColors.primary : context.cl.textM,
                ),
              ),
            ),
          ),
        ),
      ],
    ]),
  );
}

// ══════════════════════════════════════════════════════════════════════════════
// BARRE FILTRES ACTIFS
// ══════════════════════════════════════════════════════════════════════════════
class _ActiveFiltersBar extends StatelessWidget {
  final MatchStatus? statusFilter;
  final String? leagueFilter;
  final OddsRange oddsRange;
  final VoidCallback onClear;
  const _ActiveFiltersBar({
    required this.statusFilter,
    required this.leagueFilter,
    required this.oddsRange,
    required this.onClear,
  });

  @override
  Widget build(BuildContext context) {
    final chips = <String>[];
    if (statusFilter != null) {
      chips.add(switch (statusFilter!) {
        MatchStatus.upcoming => tr(context, "À venir"),
        MatchStatus.live     => 'LIVE',
        MatchStatus.finished => tr(context, "Terminés"),
      });
    }
    if (leagueFilter != null) chips.add(leagueFilter!);
    if (oddsRange != OddsRange.all) {
      chips.add(switch (oddsRange) {
        OddsRange.under15    => tr(context, "Cote < 1.5"),
        OddsRange.from15to25 => tr(context, "Cote 1.5–2.5"),
        OddsRange.from25to4  => tr(context, "Cote 2.5–4"),
        OddsRange.over4      => tr(context, "Cote > 4"),
        OddsRange.all        => '',
      });
    }

    return Container(
      margin: const EdgeInsets.only(bottom: 6),
      padding: const EdgeInsets.symmetric(horizontal: 2, vertical: 6),
      child: Row(children: [
        Expanded(
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(children: chips.map((label) => Container(
              margin: const EdgeInsets.only(right: 6),
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
              decoration: BoxDecoration(
                color: AppColors.primary.withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(14),
                border: Border.all(color: AppColors.primary.withValues(alpha: 0.3), width: 0.5)),
              child: Text(label, style: TextStyle(
                color: context.cl.accent, fontSize: 11, fontWeight: FontWeight.w600)),
            )).toList()),
          ),
        ),
        GestureDetector(
          onTap: onClear,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              Icon(Icons.close_rounded, size: 13, color: context.cl.textM),
              const SizedBox(width: 3),
              Text(tr(context, "Tout effacer"), style: TextStyle(
                color: context.cl.textM, fontSize: 11, fontWeight: FontWeight.w500)),
            ]),
          ),
        ),
      ]),
    ).animate(value: _apparitionPronos).fadeIn(duration: 250.ms).slideY(begin: -0.1, end: 0);
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// SHEET FILTRES AVANCÉS
// ══════════════════════════════════════════════════════════════════════════════
class _AdvancedFilterSheet extends StatefulWidget {
  final List<String> availableLeagues;

  /// Matchs du jour **avant** filtres avancés. Sert uniquement à compter les
  /// résultats de la sélection en cours : un bouton « Fermer » ne disait pas
  /// si les filtres choisis allaient donner trente matchs ou aucun.
  final List<MatchEntity> matchsDuJour;

  final String? currentLeague;
  final OddsRange currentOdds;

  /// Le filtre par cote — absent sur iPhone (`sansPariProvider`).
  final bool afficherCotes;
  final void Function(String? league, OddsRange odds) onApply;
  final VoidCallback onReset;

  const _AdvancedFilterSheet({
    required this.availableLeagues,
    required this.matchsDuJour,
    required this.currentLeague,
    required this.currentOdds,
    this.afficherCotes = true,
    required this.onApply,
    required this.onReset,
  });

  @override
  State<_AdvancedFilterSheet> createState() => _AdvancedFilterSheetState();
}

class _AdvancedFilterSheetState extends State<_AdvancedFilterSheet> {
  late String? _league;
  late OddsRange _odds;

  @override
  void initState() {
    super.initState();
    _league = widget.currentLeague;
    _odds   = widget.currentOdds;
  }

  @override
  Widget build(BuildContext context) {
    final oddsOptions = <OddsRange, String>{
      OddsRange.all:        tr(context, "Toutes"),
      OddsRange.under15:    '< 1.50',
      OddsRange.from15to25: '1.50 – 2.50',
      OddsRange.from25to4:  '2.50 – 4.00',
      OddsRange.over4:      '> 4.00',
    };

    return Container(
      decoration: BoxDecoration(
        color: context.cl.surface,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(24)),
        border: Border.all(color: context.cl.border, width: 0.5),
      ),
      padding: const EdgeInsets.fromLTRB(20, 16, 20, 32),
      child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
        // Handle + titre
        Center(child: Container(
          width: 36, height: 4,
          margin: const EdgeInsets.only(bottom: 20),
          decoration: BoxDecoration(color: context.cl.borderS, borderRadius: BorderRadius.circular(2)),
        )),
        Row(children: [
          Icon(Icons.tune_rounded, color: AppColors.primary, size: 20),
          const SizedBox(width: 10),
          Text(tr(context, "Filtres avancés"), style: TextStyle(
            color: context.cl.textP, fontSize: 16, fontWeight: FontWeight.w700)),
          const Spacer(),
          TextButton(
            onPressed: () {
              HapticFeedback.lightImpact();
              setState(() { _league = null; _odds = OddsRange.all; });
              widget.onReset();
              Navigator.pop(context);
            },
            child:  Text(tr(context, "Réinitialiser"))),
        ]),
        const SizedBox(height: 20),

        // Section Ligue
        if (widget.availableLeagues.isNotEmpty) ...[
          Text(tr(context, "LIGUE"), style: TextStyle(
            color: context.cl.textM, fontSize: 11,
            fontWeight: FontWeight.w600, letterSpacing: 1)),
          const SizedBox(height: 10),
          Wrap(spacing: 8, runSpacing: 8, children: [
            _FilterChip(
              label: tr(context, "Toutes"),
              active: _league == null,
              onTap: () => setState(() => _league = null),
            ),
            ...widget.availableLeagues.map((l) => _FilterChip(
              label: l,
              active: _league == l,
              onTap: () => setState(() => _league = _league == l ? null : l),
            )),
          ]),
          const SizedBox(height: 24),
        ],

        // Section Cote
        if (widget.afficherCotes) ...[
          Text(tr(context, "COTE RECOMMANDÉE"), style: TextStyle(
            color: context.cl.textM, fontSize: 11,
            fontWeight: FontWeight.w600, letterSpacing: 1)),
          const SizedBox(height: 10),
          Wrap(spacing: 8, runSpacing: 8, children: oddsOptions.entries.map((e) =>
            _FilterChip(
              label: e.value,
              active: _odds == e.key,
              color: e.key == OddsRange.all ? null : _oddsColor(e.key),
              onTap: () => setState(() => _odds = e.key),
            ),
          ).toList()),
          const SizedBox(height: 28),
        ],

        // Bouton Appliquer
        SizedBox(
          width: double.infinity, height: 50,
          child: ElevatedButton(
            onPressed: () {
              HapticFeedback.mediumImpact();
              widget.onApply(_league, _odds);
              Navigator.pop(context);
            },
            // Le bouton annonce le résultat plutôt que l'action : on sait
            // avant de valider si la sélection donne trente matchs ou aucun.
            child: Text(
              switch (_nbResultats) {
                0 => tr(context, "Aucun match — ajuster"),
                1 => tr(context, "Voir le match"),
                final n => tr(context, "Voir les {arg0} matchs", [n]),
              },
              style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600)),
          ),
        ),
      ]),
    );
  }

  /// Nombre de matchs que donnerait la sélection en cours. Même logique de
  /// filtrage que la page — dupliquée ici en connaissance de cause : la sortir
  /// obligerait à faire remonter les providers dans la feuille modale, pour
  /// deux conditions tenant en cinq lignes.
  int get _nbResultats => widget.matchsDuJour.where((m) {
        if (_league != null && m.league != _league) return false;
        final o = m.oddsRecommended;
        return switch (_odds) {
          OddsRange.under15    => o > 0 && o < 1.5,
          OddsRange.from15to25 => o >= 1.5 && o < 2.5,
          OddsRange.from25to4  => o >= 2.5 && o < 4.0,
          OddsRange.over4      => o >= 4.0,
          OddsRange.all        => true,
        };
      }).length;

  Color _oddsColor(OddsRange range) => switch (range) {
    OddsRange.under15    => context.cl.success,
    OddsRange.from15to25 => const Color(0xFF84CC16),
    OddsRange.from25to4  => context.cl.warning,
    OddsRange.over4      => context.cl.error,
    OddsRange.all        => AppColors.primary,
  };
}

class _FilterChip extends StatelessWidget {
  final String label;
  final bool active;
  final Color? color;
  final VoidCallback onTap;
  const _FilterChip({required this.label, required this.active,
    required this.onTap, this.color});

  @override
  Widget build(BuildContext context) {
    final c = color ?? AppColors.primary;
    return Semantics(
      label:    label,
      selected: active,
      button:   true,
      child: GestureDetector(
        onTap: () { HapticFeedback.selectionClick(); onTap(); },
        child: ExcludeSemantics(
          child: AnimatedContainer(
            duration: const Duration(milliseconds: 160),
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
            decoration: BoxDecoration(
              color: active ? c.withValues(alpha: 0.15) : context.cl.surfaceD,
              borderRadius: BorderRadius.circular(20),
              border: Border.all(
                color: active ? c : context.cl.borderSoft,
                width: active ? 1.2 : 0.5)),
            child: Text(label, style: TextStyle(
              color: active ? c : context.cl.textS,
              fontSize: 13,
              fontWeight: active ? FontWeight.w700 : FontWeight.w400)),
          ),
        ),
      ),
    );
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// TAB TOGGLE
// ══════════════════════════════════════════════════════════════════════════════
class _TabToggle extends StatelessWidget {
  final _PronosticsTab tab;
  final int favCount;
  /// Masqués quand il n'y a rien à y voir (`delaiSectionVivante`) — sauf
  /// l'onglet ouvert, qu'un lien peut demander.
  final bool combines, montante;
  final void Function(_PronosticsTab) onTab;

  const _TabToggle({
    required this.tab,
    required this.favCount,
    required this.combines,
    required this.montante,
    required this.onTab,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      color: context.cl.bg,
      padding: const EdgeInsets.fromLTRB(margeEcran, 10, margeEcran, 0),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Row(children: [
          _Tab(
            label:  tr(context, "Pronos"),
            icon:   Icons.analytics_outlined,
            active: tab == _PronosticsTab.all,
            onTap:  () => onTab(_PronosticsTab.all),
          ),
          const SizedBox(width: 8),
          _Tab(
            label:  tr(context, "Pour Toi"),
            icon:   Icons.auto_awesome_rounded,
            active: tab == _PronosticsTab.forYou,
            color:  const Color(0xFFAB7CF6),
            onTap:  () => onTab(_PronosticsTab.forYou),
          ),
          const SizedBox(width: 8),
          _Tab(
            label:  tr(context, "Suivis"),
            icon:   iconeMatchSuivi,
            active: tab == _PronosticsTab.favorites,
            badge:  favCount > 0 ? '$favCount' : null,
            onTap:  () => onTab(_PronosticsTab.favorites),
          ),
          if (combines || tab == _PronosticsTab.combines) ...[
            const SizedBox(width: 8),
            _Tab(
              key:    const Key('onglet-combines'),
              label:  tr(context, "Combinés"),
              icon:   Icons.receipt_long_rounded,
              active: tab == _PronosticsTab.combines,
              onTap:  () => onTab(_PronosticsTab.combines),
            ),
          ],
          if (montante || tab == _PronosticsTab.montante) ...[
            const SizedBox(width: 8),
            _Tab(
              key:    const Key('onglet-montante'),
              label:  tr(context, "Montante"),
              icon:   Icons.trending_up_rounded,
              active: tab == _PronosticsTab.montante,
              onTap:  () => onTab(_PronosticsTab.montante),
            ),
          ],
        ]),
      ),
    );
  }
}

class _Tab extends StatelessWidget {
  final String label;
  final IconData icon;
  final bool active;
  final String? badge;
  final Color? color;
  final VoidCallback onTap;
  const _Tab({super.key, required this.label, required this.icon, required this.active,
    required this.onTap, this.badge, this.color});

  @override
  Widget build(BuildContext context) {
    return Semantics(
      label:    badge != null ? tr(context, "{arg0}, {arg1} élément{arg2}", [label, badge, int.tryParse(badge!) == 1 ? "" : "s"]) : label,
      selected: active,
      button:   true,
      child: GestureDetector(
        onTap: onTap,
        child: ExcludeSemantics(
          child: Builder(builder: (context) {
            final c = color ?? AppColors.primary;
            return AnimatedContainer(
              duration: const Duration(milliseconds: 200),
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
              decoration: BoxDecoration(
                color: active ? c : context.cl.surface,
                borderRadius: BorderRadius.circular(20),
                border: Border.all(
                  color: active ? c : context.cl.borderSoft,
                  width: 0.8),
                boxShadow: active ? [BoxShadow(
                  color: c.withValues(alpha: 0.3),
                  blurRadius: 8, offset: const Offset(0, 2))] : null,
              ),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                Icon(icon, size: 14, color: active ? Colors.white : context.cl.textS),
                const SizedBox(width: 6),
                Text(label, style: TextStyle(
                  color: active ? Colors.white : context.cl.textS,
                  fontSize: 12, fontWeight: active ? FontWeight.w700 : FontWeight.w400)),
                if (badge != null) ...[
                  const SizedBox(width: 6),
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
                    decoration: BoxDecoration(
                      color: active ? Colors.white.withValues(alpha: 0.25)
                          : c.withValues(alpha: 0.15),
                      borderRadius: BorderRadius.circular(8)),
                    child: Text(badge!, style: TextStyle(
                      color: active ? Colors.white : c,
                      fontSize: 11, fontWeight: FontWeight.w700)),
                  ),
                ],
              ]),
            );
          }),
        ),
      ),
    );
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// VUE POUR TOI (IA PERSONNALISÉ)
// ══════════════════════════════════════════════════════════════════════════════
class _ForYouView extends StatelessWidget {
  final ForYouData data;
  final bool isPremium;
  const _ForYouView({required this.data, required this.isPremium});

  @override
  Widget build(BuildContext context) {
    final profile = data.profile;
    final recs    = data.recommendations;

    return ListView(
      padding: const EdgeInsets.fromLTRB(margeEcran, 8, margeEcran, 100),
      children: [

        // ── Carte profil IA ──────────────────────────────────────────────
        _ForYouProfileCard(profile: profile)
          .animate(value: _apparitionPronos).fadeIn(duration: 300.ms).slideY(begin: -0.04, end: 0),

        const SizedBox(height: 12),

        // ── Titre section ────────────────────────────────────────────────
        Row(children: [
          const Icon(Icons.auto_awesome_rounded, color: Color(0xFFAB7CF6), size: 14),
          const SizedBox(width: 6),
          Text(tr(context, "{arg0} pronos sélectionnés pour toi", [recs.length]),
            style: TextStyle(color: context.cl.textP, fontSize: 13,
                fontWeight: FontWeight.w700)),
        ]).animate(delay: 60.ms, value: _apparitionPronos).fadeIn(duration: 250.ms),

        const SizedBox(height: 10),

        // ── Liste recommandations ────────────────────────────────────────
        if (recs.isEmpty)
          const _ForYouEmpty()
        else
          ...recs.asMap().entries.map((e) => context.entree(
            _ForYouCard(rec: e.value, isPremium: isPremium), e.key, ecran: 'pronos')),
      ],
    );
  }
}

class _ForYouProfileCard extends StatelessWidget {
  final ForYouProfile profile;
  const _ForYouProfileCard({required this.profile});

  @override
  Widget build(BuildContext context) {
    if (profile.isNewUser) {
      return Container(
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          gradient: const LinearGradient(
            colors: [Color(0xFF7C3AED), Color(0xFFAB7CF6)],
            begin: Alignment.topLeft, end: Alignment.bottomRight),
          borderRadius: BorderRadius.circular(16)),
        child: Row(children: [
          const Icon(Icons.auto_awesome_rounded, color: Colors.white, size: 22),
          const SizedBox(width: 12),
          Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
             Text(tr(context, "Pronostics personnalisés"),
              style: TextStyle(color: Colors.white, fontSize: 13,
                  fontWeight: FontWeight.w700)),
            const SizedBox(height: 4),
            Text(tr(context, "Parie sur quelques pronos pour affiner tes recommandations."),
              style: TextStyle(color: Colors.white.withValues(alpha: 0.8),
                  fontSize: 11, height: 1.4)),
          ])),
        ]),
      );
    }

    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        gradient: const LinearGradient(
          colors: [Color(0xFF5B21B6), Color(0xFF7C3AED)],
          begin: Alignment.topLeft, end: Alignment.bottomRight),
        borderRadius: BorderRadius.circular(16),
        boxShadow: [BoxShadow(
          color: const Color(0xFF7C3AED).withValues(alpha: 0.3),
          blurRadius: 12, offset: const Offset(0, 4))]),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          const Icon(Icons.query_stats_rounded, color: Colors.white, size: 20),
          const SizedBox(width: 8),
           Text(tr(context, "Ton profil"), style: TextStyle(
            color: Colors.white, fontSize: 13, fontWeight: FontWeight.w700)),
          const Spacer(),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
            decoration: BoxDecoration(
              color: Colors.white.withValues(alpha: 0.2),
              borderRadius: BorderRadius.circular(10)),
            child: Text(tr(context, "{arg0} % de réussite", [profile.winRate]),
              style: const TextStyle(color: Colors.white, fontSize: 11,
                  fontWeight: FontWeight.w700))),
        ]),
        const SizedBox(height: 10),
        Text(tr(context, "{arg0} paris analysés · Cote préférée {arg1}–{arg2}", [profile.totalBets, profile.oddsSweetMin.toStringAsFixed(1), profile.oddsSweetMax.toStringAsFixed(1)]),
          style: TextStyle(color: Colors.white.withValues(alpha: 0.8), fontSize: 11)),
        if (profile.topLeagues.isNotEmpty) ...[
          const SizedBox(height: 8),
          Wrap(spacing: 6, children: profile.topLeagues.map((l) => Container(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
            decoration: BoxDecoration(
              color: Colors.white.withValues(alpha: 0.15),
              borderRadius: BorderRadius.circular(8)),
            child: Text(l, style: const TextStyle(
              color: Colors.white, fontSize: 11, fontWeight: FontWeight.w600)),
          )).toList()),
        ],
      ]),
    );
  }
}

class _ForYouCard extends StatelessWidget {
  final ForYouRec rec;
  final bool      isPremium;
  const _ForYouCard({required this.rec, required this.isPremium});

  @override
  Widget build(BuildContext context) {
    final p        = rec.pronostic;
    final isLocked = p.isPremium && !isPremium;

    return GestureDetector(
      onTap: () => context.push('/pronostics/${p.id}'),
      child: Container(
        margin: const EdgeInsets.only(bottom: 10),
        decoration: BoxDecoration(
          color: context.cl.surface,
          borderRadius: BorderRadius.circular(16),
          border: Border.all(
            color: const Color(0xFFAB7CF6).withValues(alpha: 0.3),
            width: 0.8)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [

          // ── Header avec score IA ─────────────────────────────────────
          Container(
            padding: const EdgeInsets.fromLTRB(14, 10, 14, 8),
            decoration: BoxDecoration(
              color: const Color(0xFF7C3AED).withValues(alpha: 0.07),
              borderRadius: const BorderRadius.vertical(top: Radius.circular(16))),
            child: Row(children: [
              const Icon(Icons.auto_awesome_rounded,
                color: Color(0xFFAB7CF6), size: 13),
              const SizedBox(width: 6),
              Text(p.league, style: TextStyle(
                color: context.cl.textM, fontSize: 11, fontWeight: FontWeight.w600),
                maxLines: 1, overflow: TextOverflow.ellipsis),
              const Spacer(),
              // Score de match IA
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                decoration: BoxDecoration(
                  color: const Color(0xFF7C3AED).withValues(alpha: 0.15),
                  borderRadius: BorderRadius.circular(8)),
                child: Text('${p.aiProbability}% est.',
                  style: const TextStyle(color: Color(0xFFAB7CF6),
                      fontSize: 11, fontWeight: FontWeight.w700))),
              if (isLocked) ...[
                const SizedBox(width: 6),
                Icon(Icons.lock_rounded, color: context.cl.warning, size: 14)],
            ])),

          // ── Match teams ──────────────────────────────────────────────
          Padding(
            padding: const EdgeInsets.fromLTRB(14, 10, 14, 6),
            child: Row(children: [
              Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('${p.homeTeam} vs ${p.awayTeam}',
                  style: TextStyle(color: context.cl.textP, fontSize: 14,
                      fontWeight: FontWeight.w700),
                  maxLines: 1, overflow: TextOverflow.ellipsis),
                const SizedBox(height: 3),
                Row(children: [
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                    decoration: BoxDecoration(
                      color: AppColors.primary.withValues(alpha: 0.12),
                      borderRadius: BorderRadius.circular(8)),
                    child: Text(MatchEntity.applyTeamNames(p.predictionLabel, homeTeam: p.homeTeam, awayTeam: p.awayTeam), style: TextStyle(
                      color: context.cl.accent, fontSize: 11,
                      fontWeight: FontWeight.w700))),
                  const SizedBox(width: 8),
                  Text('@ ${p.oddsRecommended.toStringAsFixed(2)}',
                    style: TextStyle(color: context.cl.textM, fontSize: 11,
                        fontWeight: FontWeight.w600)),
                ]),
              ])),
            ]),
          ),

          // ── Raisons IA ───────────────────────────────────────────────
          Padding(
            padding: const EdgeInsets.fromLTRB(14, 0, 14, 12),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              ...rec.reasons.map((r) => Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Row(children: [
                  const Icon(Icons.check_circle_rounded,
                    color: Color(0xFFAB7CF6), size: 12),
                  const SizedBox(width: 5),
                  Expanded(child: Text(r, style: TextStyle(
                    color: context.cl.textS, fontSize: 11))),
                ]),
              )),
            ]),
          ),
        ]),
      ),
    );
  }
}

/// « Pour toi » sans recommandation.
///
/// Le serveur écarte les pronostics déjà misés : ils sont dans la bankroll,
/// les proposer de nouveau n'aurait pas de sens. Mais l'écran annonçait alors
/// « Aucun prono disponible pour toi aujourd'hui », et invitait à parier —
/// vu le 5 octobre 2026, le jour où le seul pronostic publié, qui
/// correspondait exactement au profil, était déjà misé. Il dit désormais
/// pourquoi la liste est vide.
class _ForYouEmpty extends ConsumerWidget {
  const _ForYouEmpty();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    // Sur iPhone, pas de bankroll : rien n'a pu être « déjà misé ».
    final enCours = ref.watch(sansPariProvider) ? 0 : ref.watch(bankrollProvider).valueOrNull
        ?.bets.where((b) => b.result == null).length ?? 0;

    return Center(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 32, vertical: 48),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          const Text('🤖', style: TextStyle(fontSize: 48)),
          const SizedBox(height: 16),
          Text(enCours > 0
              ? tr(context, "Tu as déjà misé sur les pronostics qui te correspondent")
              : tr(context, "Aucun prono disponible pour toi aujourd'hui"),
            style: TextStyle(color: context.cl.textP, fontSize: 15,
                fontWeight: FontWeight.w700),
            textAlign: TextAlign.center),
          const SizedBox(height: 8),
          Text(enCours > 0
              ? tr(context, "Les pronostics déjà misés n'apparaissent plus ici : ils sont suivis dans ta bankroll.")
              : tr(context, "Reviens demain : de nouveaux pronostics sont publiés chaque jour."),
            style: TextStyle(color: context.cl.textM, fontSize: 12, height: 1.4),
            textAlign: TextAlign.center),
          if (enCours > 0) ...[
            const SizedBox(height: 16),
            OutlinedButton.icon(
              onPressed: () => context.go('/bankroll'),
              icon: const Icon(Icons.account_balance_wallet_outlined, size: 18),
              label: Text(tr(context, "Voir ma bankroll"))),
          ],
        ]),
      ),
    ).animate(value: _apparitionPronos).fadeIn(duration: 350.ms);
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// VUE FAVORIS
// ══════════════════════════════════════════════════════════════════════════════
/// Les trois rangements de « Suivis » (10 novembre 2026), comme Sofascore et
/// 1xBet (« Événements / Équipes / Championnats ») : matchs, équipes et ligues
/// suivis s'empilaient dans une seule liste.
enum _VueSuivis { matchs, equipes, ligues }

class _FavoritesView extends StatefulWidget {
  final List<MatchEntity> favMatches;
  final EtatFavoris favState;
  final bool isPremium;
  final void Function(String) onToggleLeague;
  /// Proposés quand on ne suit encore rien (`matchs_recommandes.dart`).
  final List<MatchEntity> recommandes;

  const _FavoritesView({
    required this.favMatches,
    required this.favState,
    required this.isPremium,
    required this.onToggleLeague,
    this.recommandes = const [],
  });

  @override
  State<_FavoritesView> createState() => _FavoritesViewState();
}

class _FavoritesViewState extends State<_FavoritesView> {
  _VueSuivis? _vue;

  @override
  Widget build(BuildContext context) {
    final favState = widget.favState;
    // Matchs suivis (déjà filtrés par le serveur). Pas de tri par
    // identifiant : le serveur renvoie l'id du pronostic quand il y en a un.
    final pinnedMatches = List<MatchEntity>.from(widget.favMatches)
      ..sort((a, b) => a.matchDate.compareTo(b.matchDate));

    // Ligues épinglées — leurs matchs, hors ceux déjà épinglés un par un.
    final pinnedLeagues = favState.ligues;
    final Map<String, List<MatchEntity>> byPinnedLeague = {};
    for (final league in pinnedLeagues) {
      final lm = widget.favMatches
          .where((m) => m.league == league && !favState.matchIds.contains(m.id))
          .toList()
        ..sort((a, b) => a.matchDate.compareTo(b.matchDate));
      if (lm.isNotEmpty) byPinnedLeague[league] = lm;
    }

    // Par défaut : ce qu'on suit en premier lieu.
    final vue = _vue ?? (pinnedMatches.isNotEmpty || favState.equipes.isEmpty
        ? _VueSuivis.matchs : _VueSuivis.equipes);

    Widget puce(_VueSuivis v, String libelle, int compte) => Padding(
      padding: const EdgeInsets.only(right: 8),
      child: ChoiceChip(
        key: Key('vue-suivis-${v.name}'),
        label: Text(compte > 0 ? '$libelle · $compte' : libelle),
        selected: vue == v,
        showCheckmark: false,
        labelStyle: TextStyle(
          color: vue == v ? context.cl.accent : context.cl.textS,
          fontSize: 13, fontWeight: vue == v ? FontWeight.w700 : FontWeight.w500),
        selectedColor: AppColors.primary.withValues(alpha: 0.15),
        backgroundColor: context.cl.surface,
        side: BorderSide(color: vue == v ? AppColors.primary.withValues(alpha: 0.5) : context.cl.border),
        onSelected: (_) => setState(() => _vue = v),
      ),
    );

    final List<Widget> contenu = switch (vue) {
      _VueSuivis.matchs => pinnedMatches.isNotEmpty
          ? [
              ...pinnedMatches.asMap().entries.map((e) => context.entree(
                MatchCardWidget(
                  match: e.value,
                  isPremiumUser: widget.isPremium,
                  showDate: true,
                ), e.key, ecran: 'pronos')),
            ]
          : [
              _FavoritesEmpty(),
              // « Recommandés », comme l'onglet Favoris vide de 1xBet.
              if (widget.recommandes.isNotEmpty) ...[
                _FavSection(
                  title: tr(context, "Recommandés"),
                  icon:  Icons.auto_awesome_rounded,
                  count: widget.recommandes.length,
                ),
                Padding(
                  padding: const EdgeInsets.only(bottom: 10),
                  child: Text(
                    tr(context, "Touche la cloche d'un match pour le suivre : coup d'envoi, buts et résultat."),
                    style: TextStyle(color: context.cl.textS, fontSize: 13, height: 1.35)),
                ),
                BlocLignesMatch(key: const Key('matchs-recommandes'), matchs: widget.recommandes),
              ],
            ],
      _VueSuivis.equipes => const [EquipesSuiviesSection()],
      _VueSuivis.ligues => pinnedLeagues.isEmpty
          ? [
              Padding(
                key: const Key('aucune-ligue-suivie'),
                padding: const EdgeInsets.fromLTRB(16, 40, 16, 0),
                child: Column(children: [
                  Icon(Icons.push_pin_outlined, size: 40, color: context.cl.textM),
                  const SizedBox(height: 12),
                  Text(tr(context, "Aucune ligue suivie"),
                    style: TextStyle(color: context.cl.textP, fontSize: 15, fontWeight: FontWeight.w700)),
                  const SizedBox(height: 6),
                  Text(tr(context, "Touche la punaise d'une ligue dans Pronos pour retrouver ses matchs ici."),
                    textAlign: TextAlign.center,
                    style: TextStyle(color: context.cl.textS, fontSize: 13, height: 1.4)),
                ]),
              ),
            ]
          : [
              for (final league in pinnedLeagues) ...[
                _LeagueSectionHeader(
                  league:      league,
                  leagueCode:  byPinnedLeague[league]?.first.leagueCountry ?? '',
                  count:       byPinnedLeague[league]?.length ?? 0,
                  isFav:       true,
                  onToggleFav: () => widget.onToggleLeague(league),
                ),
                if (byPinnedLeague[league] != null)
                  ...byPinnedLeague[league]!.asMap().entries.map((e) =>
                    context.entree(
                      MatchCardWidget(
                        match: e.value,
                        isPremiumUser: widget.isPremium,
                        showDate: true,
                      ), e.key, ecran: 'pronos'))
                else
                  Padding(
                    padding: const EdgeInsets.only(bottom: 12),
                    child: Center(child: Text(
                      tr(context, "Aucun match disponible cette semaine"),
                      style: TextStyle(color: context.cl.textM, fontSize: 12))),
                  ),
              ],
            ],
    };

    return ListView(
      padding: const EdgeInsets.fromLTRB(margeEcran, 8, margeEcran, 100),
      children: [
        SingleChildScrollView(
          key: const Key('vues-suivis'),
          scrollDirection: Axis.horizontal,
          child: Row(children: [
            puce(_VueSuivis.matchs, tr(context, "Matchs"), pinnedMatches.length),
            puce(_VueSuivis.equipes, tr(context, "Équipes"), favState.equipes.length),
            puce(_VueSuivis.ligues, tr(context, "Ligues"), pinnedLeagues.length),
          ]),
        ),
        const SizedBox(height: 12),
        ...contenu,
      ],
    );
  }
}

class _FavSection extends StatelessWidget {
  final String title;
  final IconData icon;
  final int count;
  const _FavSection({required this.title, required this.icon, required this.count});

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: 10, top: 4),
    child: Row(children: [
      Icon(icon, size: 14, color: AppColors.primary),
      const SizedBox(width: 6),
      Text(title, style: TextStyle(
        color: context.cl.textP, fontSize: 13, fontWeight: FontWeight.w700)),
      const SizedBox(width: 8),
      Container(
        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
        decoration: BoxDecoration(
          color: AppColors.primary.withValues(alpha: 0.12),
          borderRadius: BorderRadius.circular(8)),
        child: Text('$count', style: TextStyle(
          color: context.cl.accent, fontSize: 11, fontWeight: FontWeight.w600))),
    ]),
  ).animate(value: _apparitionPronos).fadeIn(duration: 250.ms);
}

class _FavoritesEmpty extends StatelessWidget {
  @override
  Widget build(BuildContext context) => Center(
    child: Padding(
      padding: const EdgeInsets.symmetric(horizontal: 32, vertical: 48),
      child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
        Stack(alignment: Alignment.center, children: [
          Container(
            width: 120, height: 120,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              gradient: RadialGradient(colors: [
                AppColors.primary.withValues(alpha: 0.15),
                AppColors.primary.withValues(alpha: 0.0),
              ]),
            ),
          ),
          Container(
            width: 88, height: 88,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: AppColors.primary.withValues(alpha: 0.10),
              border: Border.all(color: AppColors.primary.withValues(alpha: 0.2), width: 1.5),
            ),
            child: const Center(
              child: Icon(iconeMatchNonSuivi,
                size: 40, color: AppColors.primaryLight)),
          ),
        ]).animate(value: _apparitionPronos).scale(
          begin: const Offset(0.4, 0.4), end: const Offset(1, 1),
          duration: 600.ms, curve: Curves.easeOutBack).fadeIn(duration: 400.ms),

        const SizedBox(height: 24),

        Text(tr(context, "Aucun match suivi pour l'instant"),
          style: TextStyle(
            color: context.cl.textP, fontSize: 18, fontWeight: FontWeight.w700),
          textAlign: TextAlign.center)
          .animate(delay: 150.ms, value: _apparitionPronos).fadeIn(duration: 300.ms).slideY(begin: 0.15, end: 0),

        const SizedBox(height: 10),

        Text(
          tr(context, "Suis un match avec la cloche pour recevoir le coup d'envoi, les buts et le résultat, ou épingle tes ligues préférées avec 📌 pour les retrouver ici."),
          style: TextStyle(color: context.cl.textS, fontSize: 13, height: 1.5),
          textAlign: TextAlign.center)
          .animate(delay: 230.ms, value: _apparitionPronos).fadeIn(duration: 300.ms),
      ]),
    ),
  );
}

// ══════════════════════════════════════════════════════════════════════════════
// SHIMMER / ERROR / EMPTY
// ══════════════════════════════════════════════════════════════════════════════
class _ShimmerList extends StatelessWidget {
  @override
  Widget build(BuildContext context) => ListView.builder(
    padding: const EdgeInsets.fromLTRB(margeEcran, 12, margeEcran, 20),
    itemCount: 3,
    itemBuilder: (_, _) => const MatchCardSkeleton(),
  );
}

// Connexion ou Premium requis (401/403), affiché à la place du DioException
// brut — réutilisé par l'onglet "Pour Toi" (401/403) et "Favoris" (401).
class _AuthGateView extends StatelessWidget {
  final IconData icon;
  final String title;
  final String message;
  final String buttonLabel;
  final VoidCallback onAction;
  const _AuthGateView({
    required this.icon,
    required this.title,
    required this.message,
    required this.buttonLabel,
    required this.onAction,
  });

  @override
  Widget build(BuildContext context) => Center(
    child: Padding(
      padding: const EdgeInsets.all(32),
      child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
        Container(
          width: 80, height: 80,
          decoration: BoxDecoration(
            color: AppColors.primary.withValues(alpha: 0.12),
            shape: BoxShape.circle),
          child: Icon(icon, color: AppColors.primary, size: 36)),
        const SizedBox(height: 20),
        Text(title,
          textAlign: TextAlign.center,
          style: TextStyle(color: context.cl.textP, fontSize: 16, fontWeight: FontWeight.w700)),
        const SizedBox(height: 8),
        Text(message,
          textAlign: TextAlign.center,
          style: TextStyle(color: context.cl.textS, fontSize: 13, height: 1.5)),
        const SizedBox(height: 24),
        ElevatedButton(
          onPressed: onAction,
          style: ElevatedButton.styleFrom(
            backgroundColor: AppColors.primaryBouton,
            foregroundColor: Colors.white,
            padding: const EdgeInsets.symmetric(horizontal: 28, vertical: 14),
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14))),
          child: Text(buttonLabel,
            style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w700))),
      ]),
    ),
  );
}

class _ErrorView extends StatelessWidget {
  final String message;
  final VoidCallback onRetry;
  const _ErrorView({required this.message, required this.onRetry});

  @override
  Widget build(BuildContext context) => Center(
    child: Padding(
      padding: const EdgeInsets.all(24),
      child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
        Icon(Icons.wifi_off_rounded, color: context.cl.textM, size: 48),
        const SizedBox(height: 16),
        Text(message, textAlign: TextAlign.center,
          style: TextStyle(color: context.cl.textS, fontSize: 14)),
        const SizedBox(height: 20),
        ElevatedButton.icon(
          onPressed: onRetry,
          icon: const Icon(Icons.refresh_rounded, size: 18),
          label:  Text(tr(context, "Réessayer"))),
      ]),
    ),
  ).animate(value: _apparitionPronos).fadeIn(duration: 350.ms).scale(begin: const Offset(0.92, 0.92), end: const Offset(1, 1), duration: 350.ms, curve: Curves.easeOutBack);
}

class _EmptyView extends StatelessWidget {
  final DateTime date;
  final bool hasFilter;
  final VoidCallback onClearFilter;
  const _EmptyView({
    required this.date,
    required this.hasFilter,
    required this.onClearFilter,
  });

  @override
  Widget build(BuildContext context) {
    final isToday = _isSameDay(date, DateTime.now());
    final label   = hasFilter
        ? tr(context, "Aucun match pour ce filtre")
        : isToday
            ? tr(context, "Pas de pronostic aujourd'hui")
            : tr(context, "Pas de pronostic ce jour");
    return Center(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 32, vertical: 48),
        child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
          // Illustration
          Stack(alignment: Alignment.center, children: [
            Container(
              width: 120, height: 120,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                gradient: RadialGradient(colors: [
                  AppColors.primary.withValues(alpha: 0.18),
                  AppColors.primary.withValues(alpha: 0.0),
                ]),
              ),
            ),
            Container(
              width: 88, height: 88,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: AppColors.primary.withValues(alpha: 0.10),
                border: Border.all(color: AppColors.primary.withValues(alpha: 0.2), width: 1.5),
              ),
              child: const Center(
                child: Text('⚽', style: TextStyle(fontSize: 40)),
              ),
            ),
          ])
          .animate(value: _apparitionPronos)
          .scale(begin: const Offset(0.4, 0.4), end: const Offset(1, 1),
              duration: 600.ms, curve: Curves.easeOutBack)
          .fadeIn(duration: 400.ms),

          const SizedBox(height: 24),

          Text(label, style: TextStyle(
            color: context.cl.textP, fontSize: 18, fontWeight: FontWeight.w700),
            textAlign: TextAlign.center)
            .animate(delay: 150.ms, value: _apparitionPronos).fadeIn(duration: 300.ms).slideY(begin: 0.15, end: 0),

          const SizedBox(height: 10),

          Text(
            hasFilter
              ? tr(context, "Essayez un autre filtre pour découvrir des matchs disponibles.")
              : isToday
                ? tr(context, "Nos analystes préparent les meilleures sélections.\nRevenez plus tard !")
                : tr(context, "Pas de pronostics pour le {arg0}.\nConsultez une autre date.", [DateFormat("d MMMM").format(date)]),
            style: TextStyle(color: context.cl.textS, fontSize: 13, height: 1.5),
            textAlign: TextAlign.center)
            .animate(delay: 230.ms, value: _apparitionPronos).fadeIn(duration: 300.ms),

          const SizedBox(height: 8),

          if (!hasFilter && isToday)
            Container(
              margin: const EdgeInsets.only(top: 8),
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
              decoration: BoxDecoration(
                color: AppColors.primary.withValues(alpha: 0.08),
                borderRadius: BorderRadius.circular(20),
                border: Border.all(color: AppColors.primary.withValues(alpha: 0.2), width: 0.5),
              ),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                const Icon(Icons.arrow_downward_rounded, color: AppColors.primaryLight, size: 14),
                const SizedBox(width: 6),
                Text(tr(context, "Tirez vers le bas pour actualiser"),
                  style: TextStyle(color: context.cl.dore, fontSize: 12, fontWeight: FontWeight.w500)),
              ]),
            ).animate(delay: 320.ms, value: _apparitionPronos).fadeIn(duration: 300.ms),

          if (hasFilter) ...[
            const SizedBox(height: 20),
            TextButton.icon(
              onPressed: onClearFilter,
              icon: const Icon(Icons.filter_alt_off_rounded, size: 16),
              label:  Text(tr(context, "Effacer le filtre")))
              .animate(delay: 300.ms, value: _apparitionPronos).fadeIn(duration: 300.ms),
          ],
        ]),
      ),
    );
  }

  bool _isSameDay(DateTime a, DateTime b) =>
      a.year == b.year && a.month == b.month && a.day == b.day;
}
