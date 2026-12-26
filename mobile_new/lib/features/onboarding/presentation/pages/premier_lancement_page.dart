import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:pronowin/l10n/app_strings.dart';
import '../../../../core/router/app_router.dart' show onboardingDoneProvider;
import '../../../../core/services/analyse_usage.dart';
import '../../../../core/services/reglages_systeme.dart';
import '../../../../core/theme/app_theme.dart';
import '../../../../core/widgets/team_logo_widget.dart';
import '../../../../shared/providers/favoris_provider.dart';
import '../../../../shared/widgets/logotype_pronowin.dart';
import '../../../auth/presentation/providers/auth_provider.dart';
import '../../../notifications/presentation/demande_notifications.dart';
import '../../../parametres/presentation/providers/settings_provider.dart';
import '../../../pronostics/presentation/providers/recherche_provider.dart';
import '../../data/equipes_proposees.dart';

/// Le premier lancement (25 décembre 2026) : bienvenue, tes équipes, tes
/// alertes.
///
/// Six écrans de texte menaient à un accueil identique pour tous : sur 117
/// inscrits en deux mois, 39 ne sont pas revenus après la première heure, et 4
/// suivaient une équipe ou un match. La présentation complète reste dans
/// Paramètres (`onboarding_page.dart`).
///
/// Rien n'est obligatoire, et rien ne demande de compte : les équipes
/// choisies sont gardées sur le téléphone, puis rejoignent le compte à sa
/// création (`favoris_provider.dart`).
class PremierLancementPage extends ConsumerStatefulWidget {
  const PremierLancementPage({super.key});

  @override
  ConsumerState<PremierLancementPage> createState() => _PremierLancementPageState();
}

enum _Etape { bienvenue, equipes, alertes }

class _PremierLancementPageState extends ConsumerState<PremierLancementPage> {
  _Etape _etape = _Etape.bienvenue;

  /// Dans l'ordre où elles sont choisies.
  final _choisies = <int, EquipeSuivie>{};
  final _recherche = TextEditingController();
  String _terme = '';
  EtatNotifications _etat = EtatNotifications.inconnu;
  bool _enCours = false;

  @override
  void dispose() {
    _recherche.dispose();
    super.dispose();
  }

  bool get _connecte => ref.read(effectiveLoggedInProvider);

  /// Les alertes d'une équipe viennent du serveur : il lui faut un compte.
  bool get _compteUtile => _choisies.isNotEmpty && !_connecte;

  void _basculer(EquipeSuivie e) {
    HapticFeedback.selectionClick();
    setState(() => _choisies.containsKey(e.id) ? _choisies.remove(e.id) : _choisies[e.id] = e);
  }

  Future<void> _versAlertes() async {
    if (_enCours) return;
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() => _enCours = true);
    await ref.read(favorisProvider.notifier).suivreEquipes(_choisies.values.toList());
    AnalyseUsage.equipesChoisies(_choisies.length);
    final etat = await ReglagesSysteme.lireEtat();
    if (!mounted) return;
    // Rien à demander ni à proposer : l'écran n'aurait rien à dire.
    if (etat != EtatNotifications.aDemander && !_compteUtile) return _terminer();
    setState(() { _enCours = false; _etat = etat; _etape = _Etape.alertes; });
  }

  Future<void> _activer() async {
    if (_enCours) return;
    setState(() => _enCours = true);
    var compte = _compteUtile;
    if (_etat == EtatNotifications.aDemander) {
      await DemandeNotifications.noterProposee();
      final oui = await ReglagesSysteme.demander();
      AnalyseUsage.alertesPremierLancement(oui);
      // Refusées : le compte ne servirait pas à ce qui vient d'être promis.
      compte = compte && oui;
    }
    if (mounted) await _terminer(creerCompte: compte);
  }

  Future<void> _plusTard() async {
    if (_enCours) return;
    if (_etat == EtatNotifications.aDemander) await DemandeNotifications.noterProposee();
    if (mounted) await _terminer();
  }

  Future<void> _terminer({bool creerCompte = false}) async {
    final routeur = GoRouter.of(context);
    final fini = ref.read(onboardingDoneProvider.notifier);
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setBool('onboarding_done', true);
    } catch (_) {
      // Stockage indisponible : la présentation reviendra, rien de plus.
    }
    fini.state = true;
    routeur.go('/home');
    if (creerCompte) {
      // Par-dessus l'accueil : la croix y ramène.
      WidgetsBinding.instance.addPostFrameCallback((_) => routeur.push('/auth/email?from=%2Fhome'));
    }
  }

  void _retour() => setState(() => _etape = _Etape.values[_etape.index - 1]);

  @override
  Widget build(BuildContext context) {
    // Chargés dès l'ouverture : le choix s'y écrit à l'étape suivante.
    ref.watch(favorisProvider);
    return PopScope(
      canPop: _etape == _Etape.bienvenue,
      onPopInvokedWithResult: (sorti, _) { if (!sorti && !_enCours) _retour(); },
      child: Scaffold(
        backgroundColor: context.cl.bg,
        body: SafeArea(child: Column(children: [
          _BarreHaute(etape: _etape.index, onRetour: _etape == _Etape.bienvenue || _enCours ? null : _retour),
          Expanded(child: AnimatedSwitcher(
            duration: const Duration(milliseconds: 220),
            child: KeyedSubtree(key: ValueKey(_etape), child: switch (_etape) {
              _Etape.bienvenue => const _Bienvenue(),
              _Etape.equipes   => _vueEquipes(context),
              _Etape.alertes   => _Alertes(equipes: _choisies.values.toList(), compteUtile: _compteUtile),
            }),
          )),
          _bas(context),
        ])),
      ),
    );
  }

  Widget _bas(BuildContext context) {
    final n = _choisies.length;
    final (libelle, action) = switch (_etape) {
      _Etape.bienvenue => (tr(context, "Commencer"), () => setState(() => _etape = _Etape.equipes)),
      _Etape.equipes => (
        n == 0 ? tr(context, "Choisis au moins une équipe")
          : n == 1 ? tr(context, "Suivre cette équipe") : tr(context, "Suivre ces {arg0} équipes", [n]),
        n == 0 ? null : _versAlertes),
      _Etape.alertes => (
        _etat == EtatNotifications.aDemander
          ? tr(context, "Activer les alertes") : tr(context, "Créer mon compte gratuit"), _activer),
    };
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 10, 20, 12),
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        SizedBox(
          width: double.infinity,
          child: ElevatedButton(
            key: const Key('premier-lancement-suite'),
            style: ElevatedButton.styleFrom(minimumSize: const Size(0, 52)),
            onPressed: _enCours ? null : action,
            child: Text(libelle, textAlign: TextAlign.center, style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700)),
          ),
        ),
        if (_etape != _Etape.bienvenue)
          TextButton(
            key: const Key('premier-lancement-passer'),
            onPressed: _enCours ? null : _etape == _Etape.equipes
                ? () { _choisies.clear(); _versAlertes(); } : _plusTard,
            child: Text(_etape == _Etape.equipes ? tr(context, "Passer") : tr(context, "Plus tard"),
              style: TextStyle(color: context.cl.textS, fontSize: 14)),
          ),
      ]),
    );
  }

  // ─── Tes équipes ────────────────────────────────────────────────────────────

  Widget _vueEquipes(BuildContext context) {
    final cherche = _terme.trim().length >= 2;
    final proposees = equipesProposees();
    final ids = {for (final e in proposees) e.id};
    // Une équipe trouvée par la recherche reste sous les yeux, en tête.
    final grille = [for (final e in _choisies.values) if (!ids.contains(e.id)) e, ...proposees];
    return Column(children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(20, 4, 20, 0),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          _Titre(tr(context, "Quelles équipes suis-tu ?")),
          const SizedBox(height: 6),
          Text(tr(context, "Leurs matchs s'afficheront en premier sur ton accueil."),
            style: TextStyle(color: context.cl.textS, fontSize: 14, height: 1.4)),
          const SizedBox(height: 14),
          TextField(
            key: const Key('premier-lancement-recherche'),
            controller: _recherche,
            onChanged: (v) => setState(() => _terme = v),
            textInputAction: TextInputAction.search,
            style: TextStyle(color: context.cl.textP, fontSize: 15),
            decoration: InputDecoration(
              hintText: tr(context, "Chercher une autre équipe"),
              prefixIcon: const Icon(Icons.search_rounded, size: 20),
              suffixIcon: _terme.isEmpty ? null : IconButton(
                tooltip: tr(context, "Effacer"),
                icon: const Icon(Icons.close_rounded, size: 18),
                onPressed: () => setState(() { _recherche.clear(); _terme = ''; })),
            ),
          ),
          const SizedBox(height: 12),
        ]),
      ),
      Expanded(child: cherche ? _resultats(context) : _Grille(equipes: grille, choisies: _choisies.keys.toSet(), onTap: _basculer)),
    ]);
  }

  Widget _resultats(BuildContext context) => ref.watch(rechercheEquipesJoueursProvider(_terme)).when(
    loading: () => const Center(child: CircularProgressIndicator(strokeWidth: 2)),
    error: (_, _) => const SizedBox.shrink(),
    data: (r) => r.equipes.isEmpty
        ? Padding(
            padding: const EdgeInsets.all(24),
            child: Text(tr(context, "Aucune équipe trouvée."), key: const Key('premier-lancement-aucune'),
              style: TextStyle(color: context.cl.textS, fontSize: 14)))
        : _Grille(
            choisies: _choisies.keys.toSet(), onTap: _basculer,
            equipes: [for (final e in r.equipes)
              EquipeSuivie(id: e.id, nom: e.nom, logo: e.logo, competition: e.competition)]),
  );
}

/// Le retour, l'avancement, et la langue sur le premier écran.
class _BarreHaute extends ConsumerWidget {
  final int etape;
  final VoidCallback? onRetour;
  const _BarreHaute({required this.etape, this.onRetour});

  @override
  Widget build(BuildContext context, WidgetRef ref) => SizedBox(
    height: 56,
    child: Stack(alignment: Alignment.center, children: [
      Semantics(
        label: tr(context, "Étape {arg0} sur {arg1}", [etape + 1, _Etape.values.length]),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          for (var i = 0; i < _Etape.values.length; i++)
            AnimatedContainer(
              duration: const Duration(milliseconds: 220),
              margin: const EdgeInsets.symmetric(horizontal: 3),
              width: i == etape ? 22 : 7, height: 7,
              decoration: BoxDecoration(
                color: i <= etape ? AppColors.primary : context.cl.border,
                borderRadius: BorderRadius.circular(4))),
        ]),
      ),
      Align(alignment: Alignment.centerLeft, child: etape > 0
        ? IconButton(
            key: const Key('premier-lancement-retour'),
            tooltip: tr(context, "Retour"),
            onPressed: onRetour,
            icon: Icon(Icons.arrow_back_rounded, color: context.cl.textS))
        : PopupMenuButton<String>(
            tooltip: tr(context, "Choisir la langue"),
            initialValue: ref.watch(settingsProvider).lang,
            onSelected: (langue) => ref.read(settingsProvider.notifier).setLang(langue),
            itemBuilder: (_) => const [
              PopupMenuItem(value: 'fr', child: Text('Français')),
              PopupMenuItem(value: 'en', child: Text('English')),
            ],
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
              child: Icon(Icons.language_rounded, size: 22, color: context.cl.textS,
                semanticLabel: ref.watch(settingsProvider).langName)))),
    ]),
  );
}

class _Titre extends StatelessWidget {
  final String texte;
  final TextAlign? align;
  const _Titre(this.texte, {this.align});

  @override
  Widget build(BuildContext context) => Semantics(header: true, child: Text(texte, textAlign: align,
    style: TextStyle(color: context.cl.textP, fontSize: 24, fontWeight: FontWeight.w700, height: 1.2, letterSpacing: -0.3)));
}

/// Centré quand il y a la place, défilant quand le texte est agrandi.
class _Centre extends StatelessWidget {
  final List<Widget> children;
  const _Centre({required this.children});

  @override
  Widget build(BuildContext context) => LayoutBuilder(builder: (_, c) => SingleChildScrollView(
    child: ConstrainedBox(
      constraints: BoxConstraints(minHeight: c.maxHeight),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 12),
        child: Column(mainAxisAlignment: MainAxisAlignment.center, children: children)),
    )));
}

class _Ligne extends StatelessWidget {
  final IconData icone;
  final String titre;
  final String? detail;
  const _Ligne({super.key, required this.icone, required this.titre, this.detail});

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: 10),
    child: Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(color: context.cl.surface, borderRadius: BorderRadius.circular(16),
        border: Border.all(color: context.cl.border, width: 0.6)),
      child: Row(children: [
        Container(
          width: 40, height: 40,
          decoration: BoxDecoration(color: AppColors.primary.withValues(alpha: 0.14), shape: BoxShape.circle),
          child: Icon(icone, color: AppColors.primary, size: 21)),
        const SizedBox(width: 14),
        Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(titre, style: TextStyle(color: context.cl.textP, fontSize: 15, fontWeight: FontWeight.w600, height: 1.3)),
          if (detail != null) ...[
            const SizedBox(height: 3),
            Text(detail!, style: TextStyle(color: context.cl.textS, fontSize: 13, height: 1.35)),
          ],
        ])),
      ]),
    ),
  );
}

class _Bienvenue extends StatelessWidget {
  const _Bienvenue();

  @override
  Widget build(BuildContext context) => _Centre(children: [
    const LogotypePronoWin(taille: 40),
    const SizedBox(height: 10),
    Text(tr(context, "Pronostics et analyses football"), textAlign: TextAlign.center,
      style: TextStyle(color: context.cl.textS, fontSize: 16, height: 1.4)),
    const SizedBox(height: 32),
    _Ligne(icone: Icons.analytics_rounded, titre: tr(context, "Pronostics d'experts, avec leurs résultats")),
    _Ligne(icone: Icons.leaderboard_rounded, titre: tr(context, "Compos, statistiques et classements sur chaque match")),
    _Ligne(icone: Icons.notifications_active_rounded, titre: tr(context, "Les buts et les résultats de tes équipes")),
  ]);
}

/// Les équipes, trois par rangée ; un appui choisit, un second retire.
class _Grille extends StatelessWidget {
  final List<EquipeSuivie> equipes;
  final Set<int> choisies;
  final void Function(EquipeSuivie) onTap;
  const _Grille({required this.equipes, required this.choisies, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final texte = MediaQuery.textScalerOf(context).scale(13) / 13;
    return GridView.builder(
      key: const Key('premier-lancement-grille'),
      keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
      padding: const EdgeInsets.fromLTRB(20, 2, 20, 12),
      gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
        // Texte agrandi : deux colonnes, un nom coupé en trois ne se lit plus.
        crossAxisCount: texte > 1.4 ? 2 : 3,
        mainAxisSpacing: 10, crossAxisSpacing: 10,
        mainAxisExtent: 74 + 36 * texte),
      itemCount: equipes.length,
      itemBuilder: (_, i) {
        final e = equipes[i];
        final choisie = choisies.contains(e.id);
        return Semantics(
          button: true, selected: choisie, label: e.nom, excludeSemantics: true,
          onTap: () => onTap(e),
          child: Material(
            color: choisie ? AppColors.primary.withValues(alpha: 0.12) : context.cl.surface,
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(16),
              side: BorderSide(color: choisie ? AppColors.primary : context.cl.border, width: choisie ? 1.6 : 0.6)),
            clipBehavior: Clip.antiAlias,
            child: InkWell(
              key: Key('choix-equipe-${e.id}'),
              onTap: () => onTap(e),
              child: Stack(children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(6, 14, 6, 8),
                  child: Column(children: [
                    TeamLogoWidget(url: e.logo, size: 42),
                    const SizedBox(height: 8),
                    Expanded(child: Center(child: Text(e.nom, maxLines: 2, overflow: TextOverflow.ellipsis, textAlign: TextAlign.center,
                      style: TextStyle(color: context.cl.textP, fontSize: 13, height: 1.15,
                        fontWeight: choisie ? FontWeight.w700 : FontWeight.w500)))),
                  ]),
                ),
                if (choisie) const Positioned(top: 7, right: 7,
                  child: Icon(Icons.check_circle_rounded, color: AppColors.primary, size: 19)),
              ]),
            ),
          ),
        );
      },
    );
  }
}

class _Alertes extends StatelessWidget {
  final List<EquipeSuivie> equipes;
  final bool compteUtile;
  const _Alertes({required this.equipes, required this.compteUtile});

  @override
  Widget build(BuildContext context) => _Centre(children: [
    if (equipes.isEmpty)
      Container(
        width: 76, height: 76,
        decoration: BoxDecoration(color: AppColors.primary.withValues(alpha: 0.14), shape: BoxShape.circle),
        child: const Icon(Icons.notifications_active_rounded, color: AppColors.primary, size: 38))
    else
      Wrap(spacing: 12, runSpacing: 12, alignment: WrapAlignment.center, children: [
        for (final e in equipes.take(5)) TeamLogoWidget(url: e.logo, size: 48),
      ]),
    const SizedBox(height: 22),
    _Titre(tr(context, "Ne rate rien"), align: TextAlign.center),
    const SizedBox(height: 24),
    if (equipes.isNotEmpty)
      _Ligne(
        key: const Key('alertes-equipes'),
        icone: Icons.sports_soccer_rounded,
        titre: tr(context, "Coup d'envoi, buts et résultat de tes équipes"),
        detail: compteUtile ? tr(context, "Avec un compte gratuit, à créer juste après.") : null),
    _Ligne(
      icone: Icons.analytics_rounded,
      titre: tr(context, "Les nouveaux pronostics et leurs résultats"),
      detail: compteUtile ? tr(context, "Même sans compte.") : null),
    const SizedBox(height: 6),
    Text(tr(context, "Tu choisis ensuite quoi recevoir dans Paramètres."), textAlign: TextAlign.center,
      style: TextStyle(color: context.cl.textS, fontSize: 13, height: 1.4)),
  ]);
}
