import 'package:pronowin/l10n/app_strings.dart';
import 'dart:async';
import 'dart:convert';
import '../../../../core/utils/motion.dart';
import 'dart:io';
import 'package:country_picker/country_picker.dart';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:go_router/go_router.dart';
import 'package:image_picker/image_picker.dart';
import 'package:in_app_purchase/in_app_purchase.dart';
import 'package:url_launcher/url_launcher.dart';
import '../../../../core/config/bookmaker_affiliation.dart';
import '../../../../core/config/contact_support.dart';
import '../../../../core/theme/app_theme.dart';
import '../../../../core/utils/date_formatter.dart';
import '../../domain/essai_gratuit.dart';
import '../../../../shared/utils/code_ussd.dart';
import '../../../../shared/utils/montant.dart';
import '../../../../shared/widgets/country_pill_selector.dart';
import '../../../../shared/widgets/chiffres_vip.dart';
import '../../domain/tarifs_premium.dart';
import '../providers/subscription_provider.dart';
import '../providers/iap_provider.dart';
import '../../../../core/config/distribution_channel.dart';
import '../../data/iap_service.dart';
import '../../../auth/presentation/providers/auth_provider.dart';
import '../../../../shared/utils/premium_nav.dart';
import '../../../compte/presentation/pages/compte_page.dart' show rafraichirDonneesCompte;
import '../../../../shared/utils/retour.dart';
import '../widgets/confirmation_premium_active.dart';
import '../widgets/carte_paiement_a_reprendre.dart';
import '../widgets/choix_paiement.dart';
import '../../data/moyens_paiement.dart';
import '../../data/paiement_a_reprendre.dart';
import '../../../../core/config/pages_legales.dart';
import '../../../../core/network/dio_client.dart';
import '../../../../core/services/analyse_usage.dart';
import '../../../../shared/utils/messages.dart';
import 'package:pronowin/core/config/sans_pari.dart';

/// Ou revenir quand la page a ete ouverte sans historique —
/// par un lien profond de notification, qui remplace la pile.
const _repli = '/compte';


// Aucun numéro n'est compilé dans ce fichier — et c'est délibéré.
//
// Il y en avait un (`_paymentPhone = '22645568158'`), présenté comme un repli.
// Il annulait en silence une protection du serveur : `payment_method.service`
// écarte volontairement les entrées sans téléphone, pour qu'une installation
// mal configurée n'affiche **aucun** moyen de paiement plutôt qu'un faux
// numéro. L'application recollait alors sa constante — et un utilisateur
// pouvait envoyer son argent à un numéro que le serveur avait refusé de
// publier. Le jour d'un changement de numéro, les anciennes versions
// continuaient d'envoyer vers l'ancien.
//
// Les numéros viennent désormais uniquement de `payment_methods`, géré depuis
// l'administration. Liste vide ⇒ l'écran le dit.

/// La méthode réellement proposée, pour une durée et un état donnés.
///
/// L'offre « code promo » porte sur le **premier mois** : elle n'a pas de sens
/// en face d'une formule annuelle, et sa carte y est masquée.
///
/// Masquer ne suffit pas. Remettre `_method` à « direct » au changement de
/// durée ne suffit pas non plus : l'onglet « Code Promo » du formulaire repose
/// cet état, et revenir en arrière ramène au paywall sans repasser par le
/// sélecteur de durée. L'écran affichait alors aucune option sélectionnée et
/// un bouton « Continuer avec le code (annuel) » — un libellé qui existait
/// déjà, preuve que la combinaison avait été anticipée sans être empêchée.
///
/// D'où une valeur **dérivée** plutôt que mémorisée : il n'y a plus d'état à
/// penser à remettre, quel que soit le chemin emprunté.
@visibleForTesting
String methodeProposee({required String duree, required String choisie}) =>
    duree == 'annuel' ? 'direct' : choisie;

/// Les mois que l'annuel offre, d'après les deux prix réellement proposés.
///
/// « 2 mois offerts » était écrit en dur à trois endroits, alors que chaque
/// grille publiée — 10 $ et 90 $, 6 000 et 54 000 FCFA, 14,99 $ et 134,99 $ au
/// store — fait payer l'année neuf mois : trois sont offerts. L'arrondi garde
/// ce mois aux prix en paliers du store (12 × 14,99 $ = 179,88 $, soit 2,99
/// mois d'écart).
@visibleForTesting
int moisOffertsAnnuel(num mensuel, num annuel) {
  if (mensuel <= 0 || annuel <= 0) return 0;
  return (12 - annuel / mensuel).round().clamp(0, 11);
}

/// « 3 mois offerts », ou `null` quand l'annuel n'offre rien.
@visibleForTesting
String? libelleMoisOfferts(int mois) => mois <= 0
    ? null
    : trCurrent(mois > 1 ? "{arg0} mois offerts" : "{arg0} mois offert", [mois]);

class ActiverPremiumPage extends ConsumerStatefulWidget {
  final Map<String, dynamic>? subData;

  /// Renouveler en un geste (23 novembre 2026) : la formule à reprendre,
  /// `premium_monthly` ou `premium_annual`. Le rappel « Ton Premium expire
  /// demain » et le bouton « Renouveler » du Compte la portent : l'écran
  /// s'ouvre alors sur l'étape de paiement de cette formule, sans repasser
  /// par l'offre. En achat intégré (iPhone), l'offre s'ouvre sur la formule.
  final String? renouveler;
  const ActiverPremiumPage({super.key, this.subData, this.renouveler});

  @override
  ConsumerState<ActiverPremiumPage> createState() => _ActiverPremiumPageState();
}

class _ActiverPremiumPageState extends ConsumerState<ActiverPremiumPage>
    with SingleTickerProviderStateMixin, WidgetsBindingObserver {
  late TabController _tab;
  final _picker = ImagePicker();

  // Paywall state — deux axes indépendants : durée × méthode de paiement
  bool   _showPaywall = true;
  String _duration    = 'mensuel'; // 'mensuel' | 'annuel'
  String _method      = 'direct';  // 'direct' | 'code'

  // Achat intégré : verrou pendant qu'une transaction est en cours.
  bool _iapBusy = false;
  StreamSubscription<IapResult>? _iapSub;

  // Champs partagés (preuve de paiement Mobile Money) — utilisés par les 2 onglets
  final _amountCtrl = TextEditingController();
  final _phoneCtrl  = TextEditingController();
  File?   _imagePayment;
  /// Le pays que l'utilisateur a explicitement choisi, ou `null` s'il n'a
  /// rien touché. Distinguer les deux est ce qui permet de proposer un défaut
  /// sensé sans jamais écraser une décision.
  Country? _paysChoisi;

  /// Le pays du champ « numéro Mobile Money utilisé pour le transfert ».
  ///
  /// Il valait la locale de l'appareil. Un téléphone réglé en anglais
  /// américain affichait donc **+1** juste au-dessus d'un exemple
  /// « 70 00 00 00 » qui est burkinabè — et l'utilisateur déclarait un numéro
  /// que la vérification ne pouvait rapprocher de rien.
  ///
  /// Il suit désormais le numéro **qui reçoit** l'argent : l'expéditeur est
  /// chez le même opérateur, par construction. La locale ne reste qu'en
  /// dernier recours, quand le serveur ne publie aucun numéro.
  Country get _selectedCountry =>
      _paysChoisi ??
      paysDuNumero(_methodesPaiement.isEmpty
          ? null
          : (_methodesPaiement.first['phone'] ?? '').toString()) ??
      deviceDefaultCountry();

  // Onglet "Code Promo" — spécifique au compte partenaire
  File?  _imageAccount;
  String _platform = '1xbet';

  /// Tarifs, délais, code promo et moyens de paiement.
  ///
  /// Les quatre prix étaient relus ici avec leurs propres replis (`?? 6000`…),
  /// en double du fournisseur, et ni l'un ni l'autre ne contrôlait le
  /// « 5 000 FCFA » écrit en dur dans la feuille d'accroche.
  ///
  /// ── Ils ne venaient que de `subData`, donc de qui ouvrait l'écran ─────────
  ///
  /// Cinq chemins mènent ici ; un seul passait les données. `performance_page`
  /// et `premium_gate_sheet` poussent la route nue, et le retour depuis
  /// « compléter le profil » aussi. Dans ces cas `subData` valait `null`, et
  /// l'écran annonçait **tout** indisponible : « Offre momentanément
  /// indisponible » pour le code promo, « Momentanément indisponible » pour le
  /// paiement direct.
  ///
  /// Le défaut ne ressemblait pas à un défaut. Ces deux messages existent
  /// exprès — ils disent l'absence plutôt que d'inventer un code qui ne
  /// crédite personne — donc un écran vide passait pour un écran honnête. Le
  /// code `PRONOWIN2026` était pourtant en base et publié par l'API.
  ///
  /// Les données viennent maintenant du serveur, quel que soit l'appelant.
  /// `subData` ne sert plus qu'à éviter un clignotement quand il est là.
  ///
  /// `read` et non `watch` : cet accesseur est aussi atteint depuis les
  /// rappels d'envoi. Le redessin est assuré par le `watch` explicite en tête
  /// de `build`.
  TarifsPremium get _tarifs => TarifsPremium.depuis(_donnees);

  /// La réponse de `/subscriptions/current`, d'où qu'elle vienne.
  ///
  /// Le fournisseur d'abord — il interroge le serveur, retombe sur son cache,
  /// puis sur ses valeurs de repli. `subData` ensuite, quand l'appelant a pris
  /// la peine de le passer, pour éviter un clignotement.
  ///
  /// Tout ce que cet écran affiche doit passer par ici. Les prix en dollars le
  /// contournaient encore, avec leurs propres replis compilés (`?? 10`,
  /// `?? 90`…) : c'est ce « $10 » qui s'affichait quand `subData` manquait,
  /// pendant que le serveur en publiait un autre.
  Map<String, dynamic>? get _donnees =>
      ref.read(currentSubscriptionProvider).valueOrNull ?? widget.subData;

  // Prix FCFA à collecter selon durée × méthode — c'est le SEUL endroit de
  // l'app où le FCFA est affiché à l'utilisateur.
  int get _fcfaAmountForSelectedPlan =>
      _tarifs.prix(annuel: _duration == 'annuel');

  /// Montant saisi s'il diffère de l'attendu, `null` sinon.
  ///
  /// Un champ vide n'est pas un écart : l'utilisateur n'a simplement pas encore
  /// répondu, et l'alerter à ce moment-là serait du bruit.
  int? get _ecartMontant {
    final saisi = int.tryParse(_amountCtrl.text.trim());
    if (saisi == null) return null;
    return saisi == _fcfaAmountForSelectedPlan ? null : saisi;
  }

  String get _planIdForSelectedPlan =>
    _duration == 'annuel' ? 'premium_annual' : 'premium_monthly';

  @override
  void initState() {
    super.initState();
    _tab = TabController(length: 2, vsync: this);
    _tab.addListener(_onTabChanged);
    WidgetsBinding.instance.addObserver(this);
    AnalyseUsage.paywallVu();
    final formule = widget.renouveler;
    if (formule == 'premium_monthly' || formule == 'premium_annual') {
      _duration = formule == 'premium_annual' ? 'annuel' : 'mensuel';
      _method   = 'direct';
      // Hors achat intégré : droit à l'étape de paiement.
      if (!ref.read(achatIntegreProvider)) _showPaywall = false;
    }
    if (ref.read(achatIntegreProvider)) {
      _iapSub = ref.read(iapServiceProvider).results.listen(_onIapResult);
    }
    // Rediriger si le profil est incomplet (filet de sécurité, APK direct)
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (profilACompleterAvantPremium(ref)) {
        context.replace('/compte/completer-profil', extra: '/compte/activer-premium');
      }
    });
    _retrouverPaiement();
  }

  // Garde `_method` synchronisé quand l'utilisateur change d'onglet (tap ou swipe)
  void _onTabChanged() {
    if (_tab.indexIsChanging) return;
    final newMethod = _tab.index == 1 ? 'code' : 'direct';
    if (newMethod != _method) {
      setState(() {
        _method = newMethod;
          });
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _gpMinuteur?.cancel();
    _iapSub?.cancel();
    _tab.removeListener(_onTabChanged);
    _tab.dispose();
    _amountCtrl.dispose(); _phoneCtrl.dispose();
    super.dispose();
  }

  void _goToForm() {
    setState(() {
      _showPaywall      = false;
      _tab.index        = _method == 'code' ? 1 : 0;
    });
  }

  // ─── Sélectionner image ───────────────────────────────────────────────────
  Future<void> _showImagePicker(ValueChanged<File> onPicked) async {
    showModalBottomSheet(
      context: context,
      backgroundColor: context.cl.surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20))),
      builder: (_) => SafeArea(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Container(width: 40, height: 4, margin: EdgeInsets.symmetric(vertical: 12),
            decoration: BoxDecoration(color: context.cl.borderSoft, borderRadius: BorderRadius.circular(2))),
          Text(tr(context, "Ajouter une image"), style: TextStyle(
            color: context.cl.textP, fontSize: 16, fontWeight: FontWeight.w600)),
          SizedBox(height: 6),
          Text(tr(context, "Choisis ta capture d'écran"), style: TextStyle(color: context.cl.textM, fontSize: 12)),
          const SizedBox(height: 12),
          _PickerOption(
            icon: Icons.photo_library_rounded, color: AppColors.primary,
            title: tr(context, "Galerie photo"), subtitle: tr(context, "Choisir depuis tes photos"),
            onTap: () async {
              Navigator.pop(context);
              final f = await _pickFrom(ImageSource.gallery);
              if (f != null) setState(() => onPicked(f));
            },
          ),
          _PickerOption(
            icon: Icons.camera_alt_rounded, color: context.cl.info,
            title: tr(context, "Appareil photo"), subtitle: tr(context, "Prendre une nouvelle photo"),
            onTap: () async {
              Navigator.pop(context);
              final f = await _pickFrom(ImageSource.camera);
              if (f != null) setState(() => onPicked(f));
            },
          ),
          const SizedBox(height: 12),
        ]),
      ),
    );
  }

  Future<File?> _pickFrom(ImageSource src) async {
    try {
      final p = await _picker.pickImage(
        source:       src,
        imageQuality: 75,
        maxWidth:     1280,
        maxHeight:    1280,
      );
      return p != null ? File(p.path) : null;
    } catch (_) { return null; }
  }

  @override
  Widget build(BuildContext context) {
    final submitState = ref.watch(submitProofProvider);
    // Le parcours « code promo » (compte partenaire 1xBet) : APK seulement.
    // Google Play paie par Mobile Money depuis le 23 novembre 2026, sans lui.
    final codePromo = !ref.watch(isStoreBuildProvider);

    // Redessine quand les tarifs et le code promo arrivent du serveur. Sans
    // cela, un écran ouvert sans `subData` resterait figé sur « momentanément
    // indisponible » alors que la réponse est déjà là.
    ref.watch(currentSubscriptionProvider);
    // Demandés dès l'offre : la liste est là quand l'abonné arrive au paiement.
    // Jamais sur iPhone, où l'achat intégré est le seul paiement.
    if (_paiementAutomatique) ref.watch(moyensPaiementProvider);

    ref.listen<SubmitProofState>(submitProofProvider, (_, state) {
      if (state is ProofSubmitted) {
        AnalyseUsage.preuveEnvoyee(methode: _method, duree: _duration);
        _showSuccessDialog(state.estimatedTime);
      }
      if (state is ProofError)     _showSnack(state.message, isError: true);
    });

    if (_showPaywall) return _buildPaywallPage();

    return Scaffold(
      appBar: AppBar(
        leading: IconButton(
          icon: const Icon(Icons.arrow_back_ios_new_rounded, size: 20),
          onPressed: () => setState(() => _showPaywall = true),
        ),
        title: Text(_method == 'code' ? tr(context, "Activation Code Promo") : tr(context, "Paiement Mobile")),
        bottom: !codePromo ? null : TabBar(
          controller: _tab,
          indicatorColor: AppColors.primary,
          labelColor: context.cl.accent,
          unselectedLabelColor: context.cl.textS,
          labelStyle: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
          tabs:  [
            Tab(icon: Icon(Icons.phone_android_rounded, size: 16), text: tr(context, "Paiement Direct")),
            Tab(icon: Icon(Icons.confirmation_number_rounded, size: 16), text: tr(context, "Code Promo")),
          ],
        ),
      ),
      body: !codePromo ? _buildPaymentTab(submitState) : TabBarView(
        controller: _tab,
        children: [
          _buildPaymentTab(submitState),
          _buildXbetTab(submitState),
        ],
      ),
    );
  }

  // ══════════════════════════════════════════════════════
  // PAGE PAYWALL (landing d'activation premium)
  // ══════════════════════════════════════════════════════
  Widget _buildPaywallPage() {
    // Les tarifs en dollars vivaient ici, relus à la main avec leurs propres
    // replis, alors que les FCFA passaient déjà par `TarifsPremium`. Une seule
    // source pour les deux monnaies, désormais.
    //
    // Les deux « tarifs code » qui figuraient ici sont supprimés : le serveur
    // ne publie ni `premium_price_monthly_code_usd` ni son annuel — un test du
    // backend vérifie même leur absence, le parcours « code promo » ne
    // facturant rien. Leurs replis `?? 7` et `?? 63` étaient donc les seules
    // valeurs possibles : deux prix qui n'existaient nulle part ailleurs, et
    // que `_PaywallPage` recevait sans jamais les afficher.

    // Sur un build store, Apple (3.1.1) et Google imposent l'achat intégré
    // pour déverrouiller du contenu numérique — et interdisent d'afficher un
    // moyen de paiement externe à côté. Les deux chemins ne coexistent donc
    // jamais sur le même écran.
    // Sur l'annuel, la méthode est nécessairement le paiement direct.
    //
    // La réinitialisation au changement de durée ne suffit pas : l'onglet
    // « Code Promo » du formulaire repose `_method` à « code », et revenir en
    // arrière ramène ici avec une durée annuelle et une méthode qui n'a plus
    // de carte. L'écran affichait alors aucune option sélectionnée et un
    // bouton « Continuer avec le code (annuel) » — pour une offre qui ne
    // porte que sur le premier mois.
    //
    // Dérivée plutôt que mémorisée : il n'y a plus d'état à penser à remettre.
    final isStore = ref.watch(isStoreBuildProvider);
    // L'achat intégré : iPhone seulement. Google Play paie par Mobile Money
    // comme l'APK (23 novembre 2026), sans le parcours code promo.
    final achatIntegre = ref.watch(achatIntegreProvider);
    final methode = isStore ? 'direct' : methodeProposee(duree: _duration, choisie: _method);
    final iapReady = achatIntegre ? (ref.watch(iapReadyProvider).value ?? false) : false;
    // L'abonnement tel que le serveur le connaît (`/subscriptions/current`) :
    // relu après chaque achat, il dit si l'utilisateur est déjà abonné.
    final finPremium = _donnees?['plan'] == 'premium'
        ? DateTime.tryParse(_donnees?['expires_at'] as String? ?? '')?.toLocal() : null;
    final dejaPremium = finPremium != null && finPremium.isAfter(DateTime.now());

    // Le paywall est toujours sombre (fond de stade) : son contenu lit le thème
    // sombre, sinon les couleurs d'état passent à leurs variantes pour fond blanc.
    return SurfaceSombre(builder: (context) => _PaywallPage(
      monthlyPrice:     _tarifs.mensuelUsd,
      annualPrice:      _tarifs.annuelUsd,
      moisOfferts:      _moisOfferts(iapReady),
      promoCode:        _tarifs.promoCode,
      tarifs:           _tarifs,
      duration:         _duration,
      method:           methode,
      // Passer à l'annuel retire l'offre « code promo » : elle ne vaut que
      // pour le premier mois. La méthode revient donc sur le paiement direct
      // — laissée sur « code », elle serait sélectionnée sans être affichée,
      // et le bouton emmènerait vers un parcours que l'écran ne propose plus.
      onSelectDuration: (d) => setState(() {
        _duration = d;
        if (d == 'annuel' && _method == 'code') _method = 'direct';
      }),
      onSelectMethod:   (m) {
        AnalyseUsage.methodeChoisie(m);
        setState(() => _method = m);
      },
      onConfirm:        _goToForm,
      onClose:          () => retourOuAller(context, repli: _repli),
      iapMode:          achatIntegre,
      iapLoading:       achatIntegre && ref.watch(iapReadyProvider).isLoading,
      iapUnavailable:   achatIntegre && !iapReady,
      codePromo:        !isStore,
      canalStore:       isStore,
      iapProduct:       iapReady ? _iapProductForDuration() : null,
      iapBusy:          _iapBusy,
      onIapBuy:         _startIapPurchase,
      onIapRestore:     _restoreIap,
      onIapRetry:       _retryIap,
      dejaPremium:      dejaPremium,
      reprise:          _carteReprise(),
      premiumJusquau:   finPremium,
      // L'essai gratuit ne s'accorde qu'une fois : pas d'annonce à un compte
      // qui a déjà acheté sur un store (`/subscriptions/current`).
      essaiUtilise:     _donnees?['essai_utilise'] == true,
    ));
  }

  /// Au store, d'après les prix du catalogue — ceux que l'acheteur paiera ;
  /// sinon, d'après les tarifs publiés par le serveur.
  int _moisOfferts(bool catalogueStore) {
    if (catalogueStore) {
      final iap = ref.read(iapServiceProvider);
      final mensuel = iap.productFor('com.pronowin.premium.monthly');
      final annuel  = iap.productFor('com.pronowin.premium.annual');
      if (mensuel != null && annuel != null) {
        return moisOffertsAnnuel(mensuel.rawPrice, annuel.rawPrice);
      }
    }
    return moisOffertsAnnuel(_tarifs.mensuelUsd, _tarifs.annuelUsd);
  }

  // ─── Paiement Mobile Money automatique (GeniusPay) ─────────────────────────
  //
  // L'abonné paie sur la page GeniusPay ; le serveur confirme le paiement
  // auprès de GeniusPay et accorde le Premium. L'écran ne fait que suivre :
  // il interroge l'état toutes les quelques secondes, et tout de suite quand
  // l'abonné revient dans l'application.

  /// Proposé par le serveur à ce compte, partout sauf en achat intégré
  /// (iPhone) : APK direct, et Google Play depuis le 23 novembre 2026.
  bool get _paiementAutomatique =>
      !ref.read(achatIntegreProvider) && _tarifs.paiementAutomatique;

  /// Le numéro du compte, proposé pour payer ; l'abonné peut le changer.
  String? get _telephoneCompte {
    final session = ref.read(authProvider);
    return session is AuthAuthenticated ? session.user.phoneNumber : null;
  }

  bool    _gpOuverture = false;

  /// Le paiement ouvert et pas encore confirmé. Il reste proposé tant qu'il
  /// n'a pas abouti : l'abonné reprend le même lien, donc le même paiement.
  PaiementAReprendre? _gp;

  /// L'abonné est revenu de la page de paiement.
  bool    _gpRevenu = false;

  /// Un moyen de paiement a été choisi chez GeniusPay (« processing »).
  bool    _gpEnCours = false;
  Timer?  _gpMinuteur;
  int     _gpEssais = 0;

  /// 150 × 4 s : dix minutes. Au-delà, le rapprochement côté serveur prend
  /// le relais et l'abonné est prévenu par notification.
  static const _gpEssaisMax = 150;

  /// [demande] : le pays, le numéro et l'opérateur choisis sur cet écran.
  Future<void> _payerParGeniusPay({String? plan, DemandePaiement? demande}) async {
    setState(() => _gpOuverture = true);
    try {
      final formule = plan ?? _planIdForSelectedPlan;
      final r = await ref.read(dioProvider).post('/subscriptions/geniuspay',
          data: {'plan': formule, ...?demande?.corps},
          // L'opérateur peut être lent, et le serveur passe ensuite par la
          // page GeniusPay s'il refuse. Abandonner avant lui laisserait
          // l'abonné rouvrir un second paiement.
          options: Options(receiveTimeout: const Duration(seconds: 45)));
      final lien = r.data['checkout_url'] as String?;
      final p = PaiementAReprendre(
        id:       r.data['id'] as String,
        lien:     lien == null ? null : Uri.parse(lien),
        plan:     formule,
        montant:  (r.data['montant'] as num?)?.toInt() ?? _fcfaAmountForSelectedPlan,
        ouvertLe: DateTime.now(),
      );
      // Avant d'ouvrir la page : un téléphone à court de mémoire peut fermer
      // l'application pendant que l'abonné paie. Sans l'attendre : le stockage
      // du téléphone ne doit jamais retarder le paiement.
      unawaited(p.garder());
      if (mounted && r.data['repli'] == true && demande?.moyen != null) {
        await _prevenirRepli(demande!.moyen!.nom);
      }
      if (mounted) await _ouvrirPagePaiement(p);
    } on DioException catch (e) {
      if (mounted) {
        final donnees = e.response?.data;
        _showSnack(donnees is Map && donnees['message'] is String
            ? donnees['message'] as String
            : tr(context, "Le paiement n'a pas pu être ouvert. Réessaie dans un instant."),
            isError: true);
      }
    } finally {
      if (mounted) setState(() => _gpOuverture = false);
    }
  }

  /// L'opérateur choisi n'a pas pu être ouvert : dit avant d'arriver sur une
  /// page qui redemande un moyen de paiement.
  Future<void> _prevenirRepli(String operateur) => showDialog<void>(
    context: context,
    builder: (ctx) => AlertDialog(
      title: Text(tr(ctx, "{arg0} n'est pas disponible", [operateur])),
      content: Text(tr(ctx, "Rien n'a été débité. Choisis un autre moyen de paiement sur la page de GeniusPay.")),
      actions: [
        TextButton(
          key: const Key('continuer-geniuspay'),
          onPressed: () => Navigator.pop(ctx),
          child: Text(tr(ctx, "Continuer"))),
      ],
    ),
  );

  Future<void> _ouvrirPagePaiement(PaiementAReprendre p) async {
    final lien = p.lien;
    if (lien == null) {
      setState(() { _gp = p; _gpRevenu = false; });
      return _suivrePaiement();
    }
    var ouvert = false;
    try {
      ouvert = await launchUrl(lien, mode: LaunchMode.inAppBrowserView);
    } catch (_) {}
    if (!ouvert) {
      try { ouvert = await launchUrl(lien, mode: LaunchMode.externalApplication); } catch (_) {}
    }
    if (!mounted) return;
    // Page non ouverte : le paiement existe déjà, le bouton « Reprendre »
    // rouvre le même au lieu d'en créer un autre.
    setState(() { _gp = p; _gpRevenu = !ouvert; });
    if (!ouvert) {
      _showSnack(tr(context, "Impossible d'ouvrir la page de paiement. Vérifie qu'un navigateur est installé."),
          isError: true);
      return;
    }
    _suivrePaiement();
  }

  void _suivrePaiement() {
    _gpEssais = 0;
    _gpMinuteur?.cancel();
    _gpMinuteur = Timer.periodic(const Duration(seconds: 4), (_) {
      if (++_gpEssais <= _gpEssaisMax) { _verifierGeniusPay(); return; }
      _gpMinuteur?.cancel();
      if (!mounted || _gp == null) return;
      setState(() => _gpRevenu = true);
      _showSnack(tr(context, "Toujours pas de confirmation. Si tu as payé, ton Premium s'activera dès que l'opérateur confirmera : tu recevras une notification."));
    });
  }

  /// Rouvre la page là où l'abonné s'était arrêté. Même lien, même paiement :
  /// rien ne peut être débité deux fois.
  Future<void> _reprendrePaiement() async {
    final p = _gp;
    if (p == null || _gpOuverture) return;
    if (!p.valable) {
      _oublierPaiement();
      return _payerParGeniusPay(plan: p.plan);
    }
    setState(() => _gpOuverture = true);
    try {
      await _ouvrirPagePaiement(p);
    } finally {
      if (mounted) setState(() => _gpOuverture = false);
    }
  }

  /// Laisse ce paiement de côté et revient au bouton « Payer ».
  Future<void> _nouveauPaiement() async {
    if (_gpEnCours) {
      final sur = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(tr(ctx, "Faire un nouveau paiement ?")),
          content: Text(tr(ctx, "Un paiement attend encore la confirmation de l'opérateur. Si tu l'as validé sur ton téléphone, patiente : un nouveau paiement s'ajouterait au premier.")),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx, false),
              child: Text(tr(ctx, "Patienter"))),
            TextButton(
              key: const Key('confirmer-nouveau-paiement'),
              onPressed: () => Navigator.pop(ctx, true),
              child: Text(tr(ctx, "Nouveau paiement"))),
          ],
        ),
      );
      if (sur != true || !mounted) return;
    }
    _oublierPaiement();
  }

  void _oublierPaiement() {
    _gpMinuteur?.cancel();
    PaiementAReprendre.oublier();
    setState(() { _gp = null; _gpRevenu = false; _gpEnCours = false; });
  }

  /// À l'ouverture de la page : un paiement commencé plus tôt et resté en
  /// plan est proposé, s'il l'est toujours pour le serveur.
  Future<void> _retrouverPaiement() async {
    if (ref.read(achatIntegreProvider)) return;
    final p = await PaiementAReprendre.lire();
    if (p == null || !mounted || _gp != null) return;
    try {
      final r = await ref.read(dioProvider).get('/subscriptions/geniuspay/${p.id}');
      if (!mounted || _gp != null) return;
      final statut = r.data['statut'] as String? ?? '';
      if (r.data['premium_active'] == true) {
        // Payé pendant l'absence : le Premium est déjà là.
        await PaiementAReprendre.oublier();
        if (mounted) ref.invalidate(currentSubscriptionProvider);
      } else if (statut == 'pending' || statut == 'processing') {
        setState(() { _gp = p; _gpRevenu = true; _gpEnCours = statut == 'processing'; });
        if (_gpEnCours) _suivrePaiement();
      } else {
        await PaiementAReprendre.oublier();
      }
    } on DioException catch (e) {
      // Le paiement d'un autre compte sur ce téléphone, ou effacé.
      if (e.response?.statusCode == 404) await PaiementAReprendre.oublier();
    } catch (_) {}
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // De retour de la page de paiement : vérifier sans attendre le minuteur.
    if (state == AppLifecycleState.resumed && _gp != null) {
      setState(() => _gpRevenu = true);
      _verifierGeniusPay();
    }
  }

  /// [demande] : l'abonné a touché « vérifier maintenant », il attend une
  /// réponse même si rien n'a changé.
  Future<void> _verifierGeniusPay({bool demande = false}) async {
    final id = _gp?.id;
    if (id == null || !mounted) return;
    try {
      final r = await ref.read(dioProvider).get('/subscriptions/geniuspay/$id');
      if (!mounted || _gp?.id != id) return;
      final statut = r.data['statut'] as String? ?? 'pending';
      if (r.data['premium_active'] == true) {
        _oublierPaiement();
        final expire = DateTime.tryParse(r.data['expire_le'] as String? ?? '')?.toLocal();
        _premiumActifApresPaiement(expire);
      } else if (const ['failed', 'cancelled', 'expired', 'refunded', 'anomalie'].contains(statut)) {
        _oublierPaiement();
        _showSnack(statut == 'anomalie'
            ? tr(context, "Le paiement reçu ne correspond pas à la formule choisie. Notre équipe vérifie et te recontacte.")
            : tr(context, "Le paiement n'a pas abouti. Aucun montant n'a été validé : tu peux réessayer."),
            isError: true);
      } else {
        final enCours = statut == 'processing';
        if (enCours != _gpEnCours) setState(() => _gpEnCours = enCours);
        if (demande) {
          _showSnack(tr(context, "Pas encore de confirmation. Cela peut prendre quelques minutes."));
        }
      }
    } catch (_) {
      // Réseau : on réessaie au prochain tour.
      if (demande && mounted) {
        _showSnack(tr(context, "Vérification impossible pour l'instant. Regarde ta connexion, puis réessaie."), isError: true);
      }
    }
  }

  /// La carte du paiement à reprendre, ou `null` s'il n'y en a pas.
  Widget? _carteReprise() {
    final p = _gp;
    if (p == null || !_paiementAutomatique) return null;
    return CartePaiementAReprendre(
      paiement:    p,
      revenu:      _gpRevenu,
      enCours:     _gpEnCours,
      occupe:      _gpOuverture,
      onReprendre: _reprendrePaiement,
      onVerifier:  () => _verifierGeniusPay(demande: true),
      onNouveau:   _nouveauPaiement,
    );
  }

  /// La confirmation « Premium activé ! », puis la sortie de la page.
  ///
  /// Seul le bouton « Découvrir le Premium » quittait la page. Refermée d'un
  /// glissé, la feuille laissait l'abonné devant « S'abonner — USD 14.99 »
  /// et la FAQ de paiement, comme s'il n'avait rien acheté (vidéo du
  /// 8 novembre 2026, achat de test sur TestFlight). On sort maintenant à la
  /// fermeture de la feuille, quelle qu'en soit la manière.
  void _afficherPremiumActive({required DateTime expireLe, bool parStore = true}) {
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (feuille) => ConfirmationPremiumActive(
        expireLe: expireLe,
        parStore: parStore,
        onContinuer: () => Navigator.pop(feuille),
      ),
    ).whenComplete(() {
      if (mounted) retourOuAller(context, repli: _repli);
    });
  }

  /// Même confirmation qu'un achat intégré : le Premium est déjà actif.
  void _premiumActifApresPaiement(DateTime? expire) {
    ref.read(authProvider.notifier).refreshUser();
    rafraichirDonneesCompte(ref);
    _afficherPremiumActive(
      expireLe: expire ?? DateTime.now().add(Duration(days: _duration == 'annuel' ? 365 : 30)),
      parStore: false,
    );
  }

  // ─── Achat intégré ────────────────────────────────────────────────────────
  ProductDetails? _iapProductForDuration() {
    final id = _duration == 'annuel'
      ? 'com.pronowin.premium.annual'
      : 'com.pronowin.premium.monthly';
    return ref.read(iapServiceProvider).productFor(id);
  }

  Future<void> _startIapPurchase() async {
    final product = _iapProductForDuration();
    if (product == null) {
      _showSnack(tr(context, "Ce forfait n'est pas disponible sur le store."), isError: true);
      return;
    }
    AnalyseUsage.achatStoreLance(_duration);
    setState(() => _iapBusy = true);
    try {
      await ref.read(iapServiceProvider).buy(product);
    } catch (e) {
      // L'exception du store s'affichait telle quelle : « Achat impossible :
      // PlatformException(unknown, StoreKitError, Stacktrace… » — vu dans la
      // vidéo destinée à Apple, après « Vous êtes déjà abonné ». Elle va au
      // journal ; l'écran dit quoi faire.
      debugPrint('[IAP] achat refusé : $e');
      if (mounted) {
        setState(() => _iapBusy = false);
        _showSnack(tr(context,
            "L'achat n'a pas abouti. Si tu es déjà abonné avec ce compte Apple ou Google, touche « Restaurer mes achats »."),
            isError: true);
      }
    }
  }

  /// Recharge le catalogue du store.
  ///
  /// `init()` ne court-circuite plus quand le catalogue est vide : invalider
  /// le provider relance donc une vraie tentative, au lieu de rendre
  /// instantanement le meme echec.
  void _retryIap() => ref.invalidate(iapReadyProvider);

  Future<void> _restoreIap() async {
    setState(() => _iapBusy = true);
    try {
      await ref.read(iapServiceProvider).restore();
    } catch (e) {
      debugPrint('[IAP] restauration refusée : $e');
      if (mounted) {
        _showSnack(tr(context, "La restauration n'a pas abouti. Vérifie ta connexion et réessaie."),
            isError: true);
      }
    }
    // Le résultat arrive par le flux ; si rien ne vient, on relâche le verrou.
    await Future<void>.delayed(const Duration(seconds: 4));
    if (mounted && _iapBusy) {
      setState(() => _iapBusy = false);
      _showSnack(tr(context, "Aucun achat à restaurer sur ce compte."));
    }
  }

  void _onIapResult(IapResult r) {
    if (!mounted) return;
    setState(() => _iapBusy = false);
    switch (r) {
      case IapSuccess(:final expiresAt):
        // Rafraîchir le profil : c'est lui qui porte subscriptionExpiresAt et
        // qui déverrouille le reste de l'app.
        ref.read(authProvider.notifier).refreshUser();
        // Et tout ce que l'onglet Compte affiche. Seul l'abonnement était
        // relu : l'onglet lit son plan dans `profileProvider`, et affichait
        // « Gratuit · Passer à Premium » sous « Premium activé ! » (vidéo du
        // 2 octobre 2026, 5:16 puis 5:26).
        rafraichirDonneesCompte(ref);
        // Pas la confirmation du Mobile Money (« Preuve soumise… en attente ») :
        // le store a confirmé l'achat, le Premium est déjà actif.
        _afficherPremiumActive(expireLe: expiresAt);
      case IapCancelled():
        break; // L'utilisateur a annulé : pas de message d'erreur.
      case IapFailure(:final message):
        _showSnack(message, isError: true);
    }
  }

  // ══════════════════════════════════════════════════════'
  // CHAMPS PARTAGÉS — preuve de paiement Mobile Money (utilisés par les 2 onglets)
  // ══════════════════════════════════════════════════════'
  /// Méthodes de paiement servies par l'API, filtrées de tout ce qui serait
  /// inexploitable (numéro vide) plutôt que d'afficher une ligne creuse.
  ///
  /// Ce filtrage existait ici **et** dans `TarifsPremium.moyensPaiement`, mot
  /// pour mot. Le doublon n'était pas seulement inutile : cette copie-ci lisait
  /// `widget.subData` en direct, donc elle rendait une liste vide pour les
  /// quatre chemins qui ouvrent l'écran sans données — d'où le « Paiement
  /// Direct · Momentanément indisponible » affiché alors que rien ne
  /// manquait au serveur.
  List<Map<String, dynamic>> get _methodesPaiement => _tarifs.moyensPaiement;

  /// [etapeTransfert] : numéro de l'étape « envoie l'argent ».
  ///
  /// La numérotation démarrait à « 1. Montant envoyé » alors que la première
  /// action réelle — le transfert — figurait au-dessus, sans numéro. L'écran
  /// comptait donc à partir de sa deuxième étape.
  List<Widget> _buildPaymentFieldsSection({required bool isCode, required int etapeTransfert}) {
    final price = _fcfaAmountForSelectedPlan;
    final planLabel = (_duration == 'annuel' ? tr(context, "Plan Annuel") : tr(context, "Plan Mensuel")) +
      (isCode ? tr(context, " · Tarif réduit") : '');
    return [
      _PaymentRecipientCard(
        price: price, planLabel: planLabel, methodes: _methodesPaiement,
        priceUsd: _tarifs.prixUsd(annuel: _duration == 'annuel'),
        etape: etapeTransfert),
      const SizedBox(height: 20),

      _FieldLabel(tr(context, "{arg0}. Montant envoyé (FCFA)", [etapeTransfert + 1])),
      // Champ volontairement vide.
      //
      // Il était pré-rempli avec le montant attendu, sous une étiquette qui
      // demandait « le montant exact que vous avez envoyé ». Personne ne le
      // modifiait : le montant déclaré était donc toujours égal à l'attendu,
      // par construction, et la comparaison faite en administration ne pouvait
      // rien détecter. Un envoi de 50 000 au lieu de 54 000, ou des frais
      // transfrontaliers, passaient inaperçus.
      //
      // Vide, avec l'attendu en indication grise, l'écart redevient visible.
      TextField(
        controller: _amountCtrl,
        keyboardType: TextInputType.number,
        inputFormatters: [FilteringTextInputFormatter.digitsOnly],
        style: Theme.of(context).textTheme.bodyLarge,
        onChanged: (_) => setState(() {}),   // rafraîchit l'alerte d'écart
        decoration: InputDecoration(
          hintText: '$price',
          prefixIcon: Icon(Icons.payments_rounded, size: 20, color: context.cl.textM),
          helperText: tr(context, "Attendu : {arg0} FCFA", [montantExact(price)]),
          helperStyle: TextStyle(color: context.cl.textM, fontSize: 11),
        ),
      ),

      // Écart signalé tout de suite, pas découvert par l'administrateur deux
      // heures plus tard. L'utilisateur peut encore compléter son envoi.
      if (_ecartMontant != null) ...[
        const SizedBox(height: 8),
        _AlerteEcartMontant(saisi: _ecartMontant!, attendu: price),
      ],
      const SizedBox(height: 20),

      _FieldLabel(tr(context, "{arg0}. Numéro Mobile Money utilisé pour le transfert", [etapeTransfert + 2])),
      Text(
        tr(context, "Entrez le numéro depuis lequel vous avez envoyé l'argent"),
        style: TextStyle(color: context.cl.textM, fontSize: 11),
      ),
      const SizedBox(height: 8),
      Row(children: [
        // Sélecteur pays — liste exhaustive avec recherche
        CountryPillSelector(
          country: _selectedCountry,
          onSelect: (c) => setState(() {
            _paysChoisi = c;
            _phoneCtrl.clear();
          }),
        ),
        const SizedBox(width: 10),
        Expanded(
          child: TextField(
            controller: _phoneCtrl,
            keyboardType: TextInputType.phone,
            inputFormatters: [
              FilteringTextInputFormatter.digitsOnly,
              LengthLimitingTextInputFormatter(15), // max E.164
            ],
            style: Theme.of(context).textTheme.bodyLarge,
            decoration: InputDecoration(
              hintText: '70 00 00 00',
              helperText: tr(context, "Sans l'indicatif"),
              helperStyle: TextStyle(color: context.cl.textM, fontSize: 11),
            ),
          ),
        ),
      ]),

      // Aperçu du numéro complet
      ValueListenableBuilder(
        valueListenable: _phoneCtrl,
        builder: (_, val, _) {
          if (val.text.isEmpty) return const SizedBox.shrink();
          return Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Row(children: [
              Icon(Icons.check_circle_outline_rounded, color: context.cl.success, size: 14),
              const SizedBox(width: 6),
              Text(
                tr(context, "Numéro complet : +{arg0}{arg1}", [_selectedCountry.phoneCode, val.text]),
                style: TextStyle(color: context.cl.success, fontSize: 12, fontWeight: FontWeight.w500),
              ),
            ]),
          );
        },
      ),
      const SizedBox(height: 20),

      _FieldLabel(tr(context, "{arg0}. Capture d'écran de la confirmation de paiement", [etapeTransfert + 3])),
      _ImagePickerWidget(image: _imagePayment, onTap: () => _showImagePicker((f) => _imagePayment = f)),
    ];
  }

  // ══════════════════════════════════════════════════════'
  // ONGLET PAIEMENT DIRECT
  // ══════════════════════════════════════════════════════'
  Widget _buildPaymentTab(SubmitProofState submitState) {
    // Paiement automatique proposé : plus de preuve à envoyer ni de
    // vérification manuelle (13 octobre 2026). Le parcours par capture
    // revient de lui-même si le serveur ne propose plus GeniusPay — personne
    // ne reste sans moyen de payer.
    if (_paiementAutomatique) {
      final moyens = ref.watch(moyensPaiementProvider);
      return ListView(
        padding: const EdgeInsets.all(20),
        children: [
          _carteReprise() ?? ChoixPaiement(
            montant:         _fcfaAmountForSelectedPlan,
            pays:            moyens.valueOrNull,
            chargement:      moyens.isLoading,
            telephoneCompte: _telephoneCompte,
            occupe:          _gpOuverture,
            onPayer:         (d) => _payerParGeniusPay(demande: d),
          ),
          const SizedBox(height: 18),
          const _AidePaiementAutomatique(),
        ],
      );
    }
    return ListView(
      padding: const EdgeInsets.all(20),
      children: [
        ..._buildPaymentFieldsSection(isCode: false, etapeTransfert: 1),
        const SizedBox(height: 16),

        // Récapitulatif avant envoi
        if (_imagePayment != null && _phoneCtrl.text.isNotEmpty)
          _RecapCard(
            amount:  double.tryParse(_amountCtrl.text) ?? 0,
            phone:   '+${_selectedCountry.phoneCode}${_phoneCtrl.text}',
            xbetId:  '',
            plateforme: _platform,
          ),
        const SizedBox(height: 20),

        // Bouton
        _SubmitButton(
          label:     tr(context, "Envoyer la preuve"),
          icon:      Icons.upload_rounded,
          isLoading: submitState is ProofLoading,
          // Le montant fait désormais partie des conditions : il n'est plus
          // pré-rempli, donc son absence est un vrai manque.
          enabled:   _imagePayment != null &&
                     _phoneCtrl.text.length >= 7 &&
                     _montantSaisi,
          onTap:     _submitPayment,
        ),
        if (_raisonBlocagePaiement != null) ...[
          const SizedBox(height: 8),
          Text(_raisonBlocagePaiement!,
            textAlign: TextAlign.center,
            style: TextStyle(color: context.cl.textM, fontSize: 12)),
        ],

        const SizedBox(height: 18),
        const _SortieDeSecours(),
      ],
    );
  }

  bool get _montantSaisi => (int.tryParse(_amountCtrl.text.trim()) ?? 0) > 0;

  /// Ce qui manque encore, dans l'ordre où l'utilisateur remplit l'écran.
  ///
  /// Un bouton désactivé sans raison affichée oblige à deviner ; l'énoncer
  /// coûte une ligne.
  String? get _raisonBlocagePaiement {
    if (!_montantSaisi) return tr(context, "Indique le montant que tu as envoyé pour continuer");
    if (_phoneCtrl.text.length < 7) return tr(context, "Entrez un numéro de téléphone valide pour continuer");
    if (_imagePayment == null) return tr(context, "Ajoutez une capture d'écran pour continuer");
    return null;
  }

  // ══════════════════════════════════════════════════════
  // ONGLET CODE PROMO
  // ══════════════════════════════════════════════════════
  Widget _buildXbetTab(SubmitProofState submitState) {
    // Le code suit la plateforme selectionnee : chaque enseigne peut avoir
    // le sien, et un code d'une autre enseigne ne credite rien.
    final promoCode = _tarifs.codePour(_platform);
    final platforms = _tarifs.plateformes;

    return ListView(
      padding: const EdgeInsets.fromLTRB(20, 16, 20, 40),
      children: [

        // ── L'offre, en deux phrases ──────────────────────────────
        //
        // Un bandeau haut de 120 pixels occupait cette place : grande pastille
        // ronde, dégradé violet, « Rejoins un partenaire ». Il annonçait une
        // action — rejoindre — au lieu de l'avantage, et repoussait le
        // formulaire si bas qu'il fallait défiler longuement pour soumettre.
        //
        // Ce qui décide quelqu'un tient en une ligne : ce qu'il gagne, et à
        // quelle condition.
        Text(tr(context, "Active ton mois Premium avec {arg0}", [_tarifs.libellePlateformes]),
          style: TextStyle(
            color: context.cl.textP, fontSize: 19,
            fontWeight: FontWeight.w700, letterSpacing: -0.3, height: 1.25)),
        const SizedBox(height: 8),
        Text(
          tr(context, "{arg0} après ton premier dépôt. Une seule fois par compte ; ensuite, le tarif normal s'applique.", [_tarifs.libelleOffreCode]),
          style: TextStyle(color: context.cl.textS, fontSize: 13, height: 1.5)),

        const SizedBox(height: 22),

        // ── Le choix de plateforme, seulement s'il en est un ──────
        //
        // Avec une seule enseigne, le sélecteur affichait une pastille isolée
        // sans libellé : cela ressemblait à un champ vide, pas à une
        // information. L'enseigne est nommée dans le titre ci-dessus et dans
        // le bouton ci-dessous, là où elle sert.
        if (_tarifs.plusieursPlateformes) ...[
          _FieldLabel(tr(context, "Plateforme partenaire")),
          _PlatformSelector(
            platforms: platforms,
            selected: _platform,
            onSelect: (p) => setState(() => _platform = p),
          ).animate(delay: 60.ms).fadeIn(duration: 300.ms),
          const SizedBox(height: 22),
        ],

        // ── La seule carte violette de l'écran ────────────────────
        //
        // Elle en portait quatre, chacune avec son dégradé et son halo : plus
        // rien ne ressortait. Le violet est réservé à ce qui doit l'être — le
        // code à recopier chez le partenaire, qui est l'objet de cet écran.
        //
        // Vide, on le dit. Le repli valait `PRONOWIN2025` alors que le code en
        // service etait `PRONOWIN2026` : l'ecran affichait donc celui de l'an
        // dernier des que le serveur ne repondait pas. L'utilisateur ouvrait
        // son compte avec, nous n'etions jamais credites, et son mois offert
        // n'avait plus de justification.
        if (promoCode.isEmpty)
          const _CodePromoIndisponible()
        else ...[
          _PromoCodeCard(promoCode: promoCode)
            .animate(delay: 80.ms).fadeIn(duration: 300.ms).slideY(begin: 0.04, end: 0),

          // Ouvrir le partenaire depuis ici, avec le lien d'affiliation.
          //
          // `BookmakerAffiliation.ouvrir` et non une adresse écrite ici : le
          // lien porte l'identifiant de compte et l'étiquette de campagne. Un
          // lien nu ouvrirait la même page sans rien créditer, et cela ne se
          // verrait que des semaines plus tard, sur le relevé.
          //
          // Absent quand le serveur ne publie aucun lien : un bouton mort sur
          // l'écran qui demande d'ouvrir un compte vaut moins que pas de
          // bouton.
          if (BookmakerAffiliation.disponible) ...[
            const SizedBox(height: 10),
            _BoutonSecondaire(
              icone: Icons.open_in_new_rounded,
              libelle: tr(context, "Ouvrir {arg0}", [BookmakerAffiliation.nom]),
              onTap: BookmakerAffiliation.ouvrir,
            ).animate(delay: 110.ms).fadeIn(duration: 300.ms),
          ],
        ],

        const SizedBox(height: 26),

        // ── Ce qui se passe hors de l'application ─────────────────
        _XbetSteps(tarifs: _tarifs)
          .animate(delay: 140.ms).fadeIn(duration: 300.ms),

        const SizedBox(height: 26),

        const SizedBox(height: 20),

        // ── L'identifiant du compte n'est plus demandé ───────────────
        //
        // Un champ « 1. ID de ton compte » précédait la capture. Il réclamait
        // une information **déjà lisible sur l'image** que l'utilisateur joint
        // juste après : deux fois le même travail, sur le dernier écran avant
        // la conversion, là où chaque champ supplémentaire fait renoncer.
        //
        // Il est relevé à la validation par l'administrateur, qui regarde la
        // capture de toute façon. Le serveur l'exige pour approuver — pas pour
        // refuser — afin que ce travail déplacé soit réellement fait :
        // déplacer sans exiger, c'est supprimer.
        // ── Zone upload capture du compte ───────────────────────────
        //
        // Une seule capture désormais. La seconde prouvait un versement Mobile
        // Money vers nous ; ce parcours n'en comporte plus. Ce qu'il faut voir
        // sur l'image, c'est l'identifiant **et** le dépôt : c'est le dépôt qui
        // ouvre droit au mois offert, pas l'inscription seule.
        // Sans numéro : c'est la seule étape de cette soumission depuis
        // que l'identifiant n'est plus demandé, et un « 1. » solitaire
        // annonce un « 2. » qui n'existe pas.
        _FieldLabel(tr(context, "Capture de ton compte (ID et dépôt visibles)")),
        _ImagePickerWidget(image: _imageAccount, onTap: () => _showImagePicker((f) => _imageAccount = f)),

        const SizedBox(height: 20),

        // ── Bouton soumettre ──────────────────────────────────────
        _XbetSubmitButton(
          isLoading: submitState is ProofLoading,
          enabled:   _imageAccount != null,
          onTap:     _submitCode,
        ).animate(delay: 240.ms).fadeIn(duration: 300.ms).slideY(begin: 0.06, end: 0),
        const SizedBox(height: 8),
        // Ce qui manque, ou ce qui va se passer — jamais les deux.
        //
        // Le délai attendait sur l'écran de confirmation, après l'envoi. Il
        // répond pourtant à la question qu'on se pose *avant* d'appuyer :
        // combien de temps vais-je attendre. L'annoncer là évite le message de
        // support qui arrive dix minutes plus tard.
        //
        // `tarifs.delaiCode` et non « 30 minutes » : c'est le serveur qui le
        // publie, et quatre copies manuelles de ce délai ont déjà été retirées
        // de cet écran. La dernière annonçait « 2h » sans lien avec la valeur
        // réelle.
        Text(
          _raisonBlocageCode ?? tr(context, "Validation sous {arg0}.", [tr(context, _tarifs.delaiCode)]),
          textAlign: TextAlign.center,
          style: TextStyle(color: context.cl.textM, fontSize: 12)),

        const SizedBox(height: 18),
        const _SortieDeSecours(),
      ],
    );
  }

  String? get _raisonBlocageCode {
    if (_imageAccount == null)       return tr(context, "Ajoutez la capture de ton compte pour continuer");
    return null;
  }

  // ─── Actions ─────────────────────────────────────────────────────────────
  Future<void> _submitPayment() async {
    // Le champ n'est plus pre-rempli : une soumission sans montant
    // repartirait silencieusement sur l'attendu, ce qui reconstituerait
    // exactement le defaut corrige.
    final montant = double.tryParse(_amountCtrl.text.trim());
    if (montant == null || montant <= 0) {
      _showSnack(tr(context, "Indique le montant que tu as envoye."), isError: true); return;
    }
    final phone = '+${_selectedCountry.phoneCode}${_phoneCtrl.text.trim()}';
    if (_phoneCtrl.text.trim().length < 7) {
      _showSnack(tr(context, "Numéro de téléphone trop court."), isError: true); return;
    }
    final base64 = await _toBase64(_imagePayment!);
    if (base64 == null) return;
    ref.read(submitProofProvider.notifier).submit(
      type:        'payment_screenshot',
      imageBase64: base64,
      xbetId:      '',
      amount:      montant,
      senderPhone: phone,
      planId:      _planIdForSelectedPlan,
    );
  }

  /// Parcours « code promo » : rien à payer, donc rien à saisir sur l'argent.
  ///
  /// Ce formulaire réclamait un montant, un numéro Mobile Money et une seconde
  /// capture prouvant le versement. L'offre ne comporte plus de versement : ne
  /// restent que ce qui la justifie — l'identifiant du compte partenaire, la
  /// plateforme, et une capture où le premier dépôt apparaît.
  Future<void> _submitCode() async {
    if (_imageAccount == null) {
      _showSnack(tr(context, "Ajoute la capture de ton compte partenaire."), isError: true);
      return;
    }
    final accountBase64 = await _toBase64(_imageAccount!);
    if (accountBase64 == null) return;

    ref.read(submitProofProvider.notifier).submit(
      type:        'xbet_account_screenshot',
      imageBase64: accountBase64,
      platform:    _platform,
      // Ni `amount`, ni `senderPhone`, ni `planId` : l'offre porte sur une
      // durée fixe décidée par le serveur, pas sur une formule choisie ici.
    );
  }

  Future<String?> _toBase64(File file) async {
    try {
      final bytes = await file.readAsBytes();
      final ext   = file.path.split('.').last.toLowerCase();
      final mime  = ext == 'png' ? 'image/png' : 'image/jpeg';
      return 'data:$mime;base64,${base64Encode(bytes)}';
    } catch (e) {
      _showSnack(trCurrent("Erreur lecture image: {arg0}", [e]), isError: true);
      return null;
    }
  }

  void _showSuccessDialog(String estimatedTime) {
    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      isDismissible: false,
      backgroundColor: Colors.transparent,
      builder: (_) => Container(
        decoration: BoxDecoration(
          color: context.cl.bg,
          borderRadius: const BorderRadius.vertical(top: Radius.circular(28)),
        ),
        padding: EdgeInsets.fromLTRB(24, 12, 24,
          MediaQuery.of(context).viewInsets.bottom + 36),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Container(width: 40, height: 4,
            decoration: BoxDecoration(
              color: context.cl.border, borderRadius: BorderRadius.circular(2))),
          const SizedBox(height: 28),
          // Icône animée
          Container(
            width: 88, height: 88,
            decoration: BoxDecoration(
              gradient: RadialGradient(colors: [
                AppColors.primary.withValues(alpha: 0.2),
                AppColors.primary.withValues(alpha: 0.0),
              ]),
              shape: BoxShape.circle,
            ),
            child: Center(child: Container(
              width: 72, height: 72,
              decoration: BoxDecoration(
                gradient: const LinearGradient(
                  colors: AppColors.degradeMarque,
                  begin: Alignment.topLeft, end: Alignment.bottomRight),
                shape: BoxShape.circle,
                boxShadow: [BoxShadow(
                  color: AppColors.primary.withValues(alpha: 0.4),
                  blurRadius: 20, offset: const Offset(0, 8))],
              ),
              child: const Icon(Icons.workspace_premium_rounded,
                color: Colors.white, size: 36),
            )),
          ).animate()
           .scale(begin: const Offset(0.55, 0.55), end: const Offset(1, 1),
               duration: 500.ms, curve: Curves.easeOutBack)
           .fadeIn(duration: 400.ms),
          const SizedBox(height: 20),
          Text(tr(context, "Preuve soumise !"), style: TextStyle(
            color: context.cl.textP, fontSize: 22, fontWeight: FontWeight.w700),
            textAlign: TextAlign.center),
          const SizedBox(height: 10),
          Text(
            tr(context, "Ta demande est en cours de vérification."),
            style: TextStyle(color: context.cl.textS, fontSize: 14),
            textAlign: TextAlign.center),
          const SizedBox(height: 16),
          // Délai estimé
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
            decoration: BoxDecoration(
              color: context.cl.warning.withValues(alpha: 0.06),
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: context.cl.warning.withValues(alpha: 0.2))),
            child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
              Icon(Icons.schedule_rounded, color: context.cl.warning, size: 18),
              const SizedBox(width: 8),
              Text(tr(context, "Activation sous {arg0}", [estimatedTime]),
                style: TextStyle(
                  color: context.cl.warning, fontSize: 13, fontWeight: FontWeight.w600)),
            ]),
          ),
          const SizedBox(height: 10),
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: context.cl.info.withValues(alpha: 0.06),
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: context.cl.info.withValues(alpha: 0.15))),
            child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Icon(Icons.notifications_rounded, color: context.cl.info, size: 16),
              const SizedBox(width: 8),
              Expanded(child: Text(
                tr(context, "Vous recevrez une notification push dès que ton Premium est activé."),
                style: TextStyle(color: context.cl.textS, fontSize: 12, height: 1.4))),
            ]),
          ),
          const SizedBox(height: 24),
          SizedBox(
            width: double.infinity, height: 52,
            child: ElevatedButton.icon(
              onPressed: () {
                ref.read(submitProofProvider.notifier).reset();
                ref.invalidate(currentSubscriptionProvider);
                context.pop();
                retourOuAller(context, repli: _repli);
              },
              icon: const Icon(Icons.check_rounded, size: 20),
              label:  Text(tr(context, "Compris, j'attends la validation"),
                style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700)),
            ),
          ),
        ]),
      ),
    );
  }

  void _showSnack(String msg, {bool isError = false}) =>
    afficherMessage(context, msg, type: isError ? TypeMessage.erreur : TypeMessage.succes);
}

// ─── WIDGETS ─────────────────────────────────────────────────────────────────

// ─── Sélecteur de plateforme partenaire ────────────────────────────────────────
class _PlatformSelector extends StatelessWidget {
  final List<String> platforms;
  final String selected;
  final ValueChanged<String> onSelect;
  const _PlatformSelector({required this.platforms, required this.selected, required this.onSelect});

  // Les noms d'enseigne vivent dans `TarifsPremium` : une seconde carte ici
  // aurait pu nommer autrement une clé que les textes nomment déjà.

  static String _labelFor(String id) => TarifsPremium.nomPlateforme(id);

  @override
  Widget build(BuildContext context) {
    const purple = Color(0xFFA78BFA);
    return Row(children: platforms.map((id) {
      final label = _labelFor(id);
      final isSelected = selected == id;
      final isLast = id == platforms.last;
      return Expanded(
        child: Padding(
          padding: EdgeInsets.only(right: isLast ? 0 : 8),
          child: GestureDetector(
            onTap: () { HapticFeedback.selectionClick(); onSelect(id); },
            child: AnimatedContainer(
              duration: const Duration(milliseconds: 200),
              padding: const EdgeInsets.symmetric(vertical: 12),
              decoration: BoxDecoration(
                color: isSelected ? purple.withValues(alpha: 0.15) : context.cl.surface,
                borderRadius: BorderRadius.circular(12),
                border: Border.all(
                  color: isSelected ? purple : context.cl.border,
                  width: isSelected ? 1.5 : 0.5)),
              child: Text(label, textAlign: TextAlign.center, style: TextStyle(
                color: isSelected ? purple : context.cl.textS,
                fontSize: 13, fontWeight: isSelected ? FontWeight.w700 : FontWeight.w500)),
            ),
          ),
        ),
      );
    }).toList());
  }
}

// ─── Carte numéro de réception ────────────────────────────────────────────────
/// Carte « envoie l'argent à ce numéro ».
///
/// Affichait un numéro compilé dans le binaire. Elle reçoit désormais la liste
/// servie par l'API : un seul opérateur se comporte comme avant, plusieurs font
/// apparaître un sélecteur, aucun retombe sur la constante de repli.
class _PaymentRecipientCard extends StatefulWidget {
  /// Le montant réellement viré, en FCFA. C'est celui que l'utilisateur doit
  /// saisir chez son opérateur, au franc près.
  final dynamic price;

  /// Le même abonnement, tel qu'on l'annonce. Le titre parle en dollars pour
  /// s'accorder au paywall ; le FCFA reste affiché à côté du numéro, parce
  /// qu'un virement Mobile Money ne se fait pas en dollars.
  final num priceUsd;

  final String  planLabel;
  final List<Map<String, dynamic>> methodes;
  /// Numéro de cette étape dans le parcours — c'est la **première** action que
  /// l'utilisateur accomplit, et elle n'en portait aucun.
  final int etape;
  const _PaymentRecipientCard({
    required this.price, required this.priceUsd, required this.planLabel,
    required this.methodes, required this.etape});

  @override
  State<_PaymentRecipientCard> createState() => _PaymentRecipientCardState();
}

class _PaymentRecipientCardState extends State<_PaymentRecipientCard> {
  int _choix = 0;

  @override
  void didUpdateWidget(covariant _PaymentRecipientCard old) {
    super.didUpdateWidget(old);
    // La liste peut rétrécir entre deux chargements : garder un index périmé
    // ferait planter l'accès.
    if (_choix >= widget.methodes.length) _choix = 0;
  }

  /// Numéro courant, ou `null` si le serveur n'en publie aucun.
  ///
  /// Volontairement nullable : le type oblige tout appelant à traiter le cas
  /// « pas de numéro », là où un repli en dur le faisait disparaître.
  String? get _numero {
    if (widget.methodes.isEmpty) return null;
    final n = (widget.methodes[_choix]['phone'] ?? '').toString().trim();
    return n.isEmpty ? null : n;
  }

  String get _operateur => widget.methodes.isEmpty
      ? ''
      : (widget.methodes[_choix]['label'] ?? '').toString();

  /// Le code à composer pour cet opérateur et cette formule, s'il y en a un.
  ///
  /// Nul quand l'opérateur n'a pas de modèle configuré : l'écran affiche alors
  /// le numéro seul, comme avant.
  String? get _codeUssd {
    final n = _numero;
    if (n == null) return null;
    return construireCodeUssd(
      modele:  (widget.methodes[_choix]['ussd'] as String?),
      numero:  n,
      montant: (widget.price as num).round());
  }

  /// `22645568158` → `+226 45 56 81 58`.
  ///
  /// Onze chiffres d'affilée se recopient mal et se vérifient encore plus mal
  /// — or c'est le seul écran où une erreur de chiffre envoie l'argent à
  /// quelqu'un d'autre.
  static String formaterNumero(String brut) {
    final chiffres = brut.replaceAll(RegExp(r'\D'), '');
    if (chiffres.length < 8) return brut;
    // Indicatif UEMOA à trois chiffres (226, 225, 221…) suivi de l'abonné.
    //
    // La découpe vient de `numeroAbonne`, celle-là même qui alimente le code
    // USSD. Deux découpes — une pour montrer, une pour composer — laisseraient
    // l'écran afficher un numéro et en composer un autre.
    final abonne    = numeroAbonne(brut);
    final indicatif = chiffres.substring(0, chiffres.length - abonne.length);
    final paires = <String>[];
    for (var i = 0; i < abonne.length; i += 2) {
      paires.add(abonne.substring(i, i + 2));
    }
    final corps = paires.join(' ');
    return indicatif.isEmpty ? corps : '+$indicatif $corps';
  }

  /// Ouvre le composeur avec le code déjà saisi.
  ///
  /// `ACTION_DIAL` — le code est prêt, l'abonné appuie sur appeler. Composer
  /// lui-même exigerait la permission d'appeler, que cette application n'a pas
  /// et n'a aucune raison de demander.
  ///
  /// Le repli est copié, pas silencieux : un bouton qui ne fait rien sur un
  /// écran de paiement laisse croire que le versement a échoué.
  Future<void> _composer() async {
    final code = _codeUssd;
    if (code == null) return;
    HapticFeedback.selectionClick();
    final messager = ScaffoldMessenger.maybeOf(context);

    // Le « # » doit être encodé : laissé tel quel, il est lu comme un fragment
    // d'URL et le code arrive tronqué dans le composeur — sans erreur, juste
    // incomplet. `encodeComponent` conserve les « * », qui ne sont pas réservés.
    var ouvert = false;
    try {
      ouvert = await launchUrl(
        Uri.parse('tel:${Uri.encodeComponent(code)}'),
        mode: LaunchMode.externalApplication);
    } catch (e) {
      debugPrint('[USSD] composeur indisponible : $e');
    }
    if (ouvert) return;

    await Clipboard.setData(ClipboardData(text: code));
    afficherMessageVia(messager,
      trCurrent("Code copié : {arg0}\nCollez-le dans votre composeur.", [code]),
      duree: const Duration(seconds: 6));
  }

  void _copier() {
    final n = _numero;
    if (n == null) return;
    // Le presse-papiers reçoit les chiffres bruts — c'est ce que le clavier de
    // l'application Mobile Money attend ; l'écran, lui, montre la forme
    // groupée pour que l'œil puisse vérifier.
    Clipboard.setData(ClipboardData(text: n));
    afficherMessage(context, tr(context, "Numéro {arg0} copié !", [_operateur]), type: TypeMessage.succes, duree: Duration(seconds: 2));
  }

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.all(16),
    decoration: BoxDecoration(
      gradient: LinearGradient(
        colors: [
          AppColors.primary.withValues(alpha: 0.12),
          AppColors.primary.withValues(alpha: 0.04),
        ],
        begin: Alignment.topLeft, end: Alignment.bottomRight),
      borderRadius: BorderRadius.circular(14),
      border: Border.all(color: AppColors.primary.withValues(alpha: 0.35)),
    ),
    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Row(children: [
        const Icon(Icons.send_to_mobile_rounded, color: AppColors.primary, size: 16),
        const SizedBox(width: 8),
        Expanded(child: Text(
          tr(context, "{arg0}. Paiement de {arg1} ({arg2})", [widget.etape, montantDollars(widget.priceUsd), widget.planLabel]),
          style: TextStyle(
            color: context.cl.accent, fontSize: 13, fontWeight: FontWeight.w700))),
      ]),

      // Sélecteur affiché seulement s'il y a un choix à faire.
      if (widget.methodes.length > 1) ...[
        const SizedBox(height: 12),
        Wrap(spacing: 8, runSpacing: 8, children: [
          for (var i = 0; i < widget.methodes.length; i++)
            GestureDetector(
              onTap: () => setState(() => _choix = i),
              child: AnimatedContainer(
                duration: const Duration(milliseconds: 160),
                padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                decoration: BoxDecoration(
                  color: i == _choix
                    ? AppColors.primary
                    : AppColors.primary.withValues(alpha: 0.08),
                  borderRadius: BorderRadius.circular(99),
                  border: Border.all(
                    color: i == _choix
                      ? AppColors.primary
                      : AppColors.primary.withValues(alpha: 0.25)),
                ),
                child: Text(
                  (widget.methodes[i]['label'] ?? '').toString(),
                  style: TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w700,
                    color: i == _choix ? Colors.white : context.cl.textP),
                ),
              ),
            ),
        ]),
      ],

      const SizedBox(height: 10),

      // Aucun numéro publié : le dire, plutôt que d'en afficher un compilé.
      //
      // Ce cas n'était pas atteignable auparavant — la constante le masquait —
      // et c'est précisément ce qui le rendait dangereux : un serveur mal
      // configuré envoyait l'argent vers un numéro qu'il refusait de publier.
      if (_numero == null)
        _AucunMoyenPaiement()

      // Le numéro, quand il n'y a pas de code à composer.
      //
      // Le code USSD le contient déjà — « *144*10*45568158*6000# ». L'afficher
      // en grand juste au-dessus faisait lire deux fois la même chose, et
      // proposait de copier un numéro que plus personne n'a à saisir.
      //
      // Il reste indispensable dans l'autre cas : tous les opérateurs n'ont
      // pas de modèle configuré, et sans code composable ce bloc est le seul
      // moyen de payer. Le masquer partout aurait rendu le paiement
      // impossible chez eux.
      else if (_codeUssd == null)
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          decoration: BoxDecoration(
            color: AppColors.primary.withValues(alpha: 0.08),
            borderRadius: BorderRadius.circular(10)),
          child: Row(children: [
            Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(formaterNumero(_numero!), style: const TextStyle(
                fontSize: 21, fontWeight: FontWeight.w700, letterSpacing: 0.5)),
              const SizedBox(height: 2),
              Text(_operateur, style: TextStyle(
                fontSize: 11, color: context.cl.textS)),
              const SizedBox(height: 6),
              // Le titre annonce le tarif en dollars ; ceci est le montant à
              // virer. `montantExact` : « 54 000 », pas « 54000 » — c'est le
              // seul endroit de l'app où l'utilisateur recopie un montant, et
              // il doit le saisir au franc près chez son opérateur.
              Text(tr(context, "Montant à envoyer : {arg0} FCFA", [montantExact(widget.price)]),
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w700,
                  color: context.cl.accent)),
            ])),
            GestureDetector(
              onTap: _copier,
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                decoration: BoxDecoration(
                  color: AppColors.primaryBouton,
                  borderRadius: BorderRadius.circular(8)),
                child:  Row(mainAxisSize: MainAxisSize.min, children: [
                  Icon(Icons.copy_rounded, color: Colors.white, size: 14),
                  SizedBox(width: 6),
                  Text(tr(context, "Copier"), style: TextStyle(
                    color: Colors.white, fontSize: 12, fontWeight: FontWeight.w700)),
                ]),
              ),
            ),
          ]),
        ),

      // Le code composable, quand l'opérateur en publie un.
      //
      // Il porte déjà le numéro et le montant : c'est trois erreurs de saisie
      // en moins sur le seul écran où une erreur envoie l'argent ailleurs.
      if (_codeUssd != null) ...[
        const SizedBox(height: 10),
        GestureDetector(
          onTap: _composer,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
            decoration: BoxDecoration(
              color: AppColors.primary.withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(10),
              border: Border.all(
                color: AppColors.primary.withValues(alpha: 0.4))),
            child: Row(children: [
              Expanded(child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  // Sur un écran étroit, « *144*10*45568158*6000# » se
                  // coupait au milieu du montant : « …*60 » puis « 00# ». Un
                  // code qu'on lit pour le vérifier avant de composer ne doit
                  // pas être scindé — il se rétrécit plutôt que de passer à
                  // la ligne.
                  FittedBox(
                    fit: BoxFit.scaleDown,
                    alignment: Alignment.centerLeft,
                    child: Text(_codeUssd!,
                      maxLines: 1,
                      softWrap: false,
                      style: const TextStyle(
                        fontSize: 17,
                        fontWeight: FontWeight.w700,
                        letterSpacing: 0.5,
                        fontFamily: 'monospace')),
                  ),
                  const SizedBox(height: 2),
                  // Ce que le code ne dit pas de lui-même : chez quel
                  // opérateur composer, et quelle somme part réellement. Les
                  // deux vivaient dans le bloc du numéro, retiré ici.
                  Text('$_operateur · ${montantExact(widget.price)} FCFA',
                    style: TextStyle(fontSize: 12, color: context.cl.textS)),
                ])),
              const SizedBox(width: 10),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                decoration: BoxDecoration(
                  color: AppColors.primaryBouton,
                  borderRadius: BorderRadius.circular(8)),
                child:  Row(mainAxisSize: MainAxisSize.min, children: [
                  Icon(Icons.dialpad_rounded, color: Colors.white, size: 14),
                  SizedBox(width: 6),
                  Text(tr(context, "Composer"), style: TextStyle(
                    color: Colors.white, fontSize: 12, fontWeight: FontWeight.w700)),
                ]),
              ),
            ]),
          ),
        ),
      ],

      if (_numero != null) ...[
        const SizedBox(height: 8),
        Text(tr(context, "Puis remplissez le formulaire ci-dessous et joignez la capture d'écran."),
          style: TextStyle(color: context.cl.textS, fontSize: 11, height: 1.4)),
      ],
    ]),
  );
}

/// Sortie de secours pour qui a déjà payé.
///
/// L'écran n'en offrait aucune. Celui qui avait envoyé son argent puis perdu
/// sa capture — galerie vidée, téléphone changé, capture jamais prise — se
/// retrouvait devant un bouton définitivement désactivé, sans personne à qui
/// s'adresser. C'est le pire moment possible pour un cul-de-sac : l'argent est
/// déjà parti.
/// Le recours quand un paiement automatique ne s'active pas : écrire au
/// support, avec ce qu'il faut pour retrouver le paiement chez GeniusPay.
class _AidePaiementAutomatique extends StatelessWidget {
  const _AidePaiementAutomatique();

  @override
  Widget build(BuildContext context) => Center(
    child: TextButton.icon(
      onPressed: () => ContactSupport.ouvrirEmail(
        sujet: tr(context, "Paiement Mobile Money — Premium non activé"),
        corps: tr(context, "Bonjour,\n\nJ'ai payé par Mobile Money mais mon Premium n'est pas activé.\n\nNuméro utilisé pour le paiement : \nMontant : \nDate et heure approximatives : \n\nMerci de vérifier."),
      ),
      icon: Icon(Icons.help_outline_rounded, size: 17, color: context.cl.textS),
      label: Text(tr(context, "Un souci avec ton paiement ? Écris-nous"),
        style: TextStyle(
          color: context.cl.textS, fontSize: 13, fontWeight: FontWeight.w600)),
    ),
  );
}

class _SortieDeSecours extends StatelessWidget {
  const _SortieDeSecours();

  @override
  Widget build(BuildContext context) => Center(
    child: TextButton.icon(
      onPressed: () => ContactSupport.ouvrirEmail(
        sujet: tr(context, "Paiement envoyé — capture manquante"),
        // Pré-remplir la demande évite un aller-retour : sans ces éléments,
        // le support doit les réclamer avant de pouvoir chercher quoi que ce
        // soit.
        corps: tr(context, "Bonjour,\n\nJ'ai envoyé mon paiement mais je n'ai pas la capture d'écran.\n\nNuméro utilisé pour l'envoi : \nMontant envoyé : \nDate et heure approximatives : \nIdentifiant de la transaction (si connu) : \n\nMerci d'activer mon compte Premium."),
      ),
      icon: Icon(Icons.help_outline_rounded, size: 17, color: context.cl.textS),
      label: Text(tr(context, "J'ai payé mais je n'ai pas la capture"),
        style: TextStyle(
          color: context.cl.textS, fontSize: 13, fontWeight: FontWeight.w600)),
    ),
  );
}

/// Signale un montant saisi différent de celui attendu.
///
/// Ni bloquant ni accusateur : un envoi partiel se complète, un envoi
/// supérieur se rembourse. Ce qui compte, c'est que l'écart soit dit **avant**
/// la soumission plutôt que découvert par l'administrateur.
class _AlerteEcartMontant extends StatelessWidget {
  final int saisi;
  final int attendu;
  const _AlerteEcartMontant({required this.saisi, required this.attendu});

  @override
  Widget build(BuildContext context) {
    final manque = attendu - saisi;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        color: context.cl.warning.withValues(alpha: 0.10),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: context.cl.warning.withValues(alpha: 0.30)),
      ),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Icon(Icons.error_outline_rounded, color: context.cl.warning, size: 17),
        const SizedBox(width: 9),
        Expanded(child: Text(
          manque > 0
            ? tr(context, "Il manque {arg0} FCFA pour activer ce plan. Complète ton envoi avant de soumettre, sinon la validation sera refusée.", [montantExact(manque)])
            : tr(context, "Tu as envoyé {arg0} FCFA de plus que le tarif. Soumets quand même : nous régularisons à la validation.", [montantExact(-manque)]),
          style: TextStyle(color: context.cl.textP, fontSize: 12, height: 1.4)),
        ),
      ]),
    );
  }
}

/// Ce que voit l'utilisateur quand le serveur ne publie aucun numéro.
///
/// Un message franc vaut mieux qu'un numéro de repli : il n'expose personne à
/// envoyer de l'argent vers une destination périmée, et il dit quoi faire.
class _AucunMoyenPaiement extends StatelessWidget {
  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
    decoration: BoxDecoration(
      color: context.cl.warning.withValues(alpha: 0.10),
      borderRadius: BorderRadius.circular(10),
      border: Border.all(color: context.cl.warning.withValues(alpha: 0.35)),
    ),
    child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Icon(Icons.info_outline_rounded, color: context.cl.warning, size: 18),
      const SizedBox(width: 10),
      Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
         Text(tr(context, "Paiement mobile momentanément indisponible"),
          style: TextStyle(
            fontSize: 13, fontWeight: FontWeight.w700, color: context.cl.warning)),
        const SizedBox(height: 4),
        Text(tr(context, "Aucun numéro de réception n'est publié pour le moment. Réessaie dans quelques minutes, ou contacte le support."),
          style: TextStyle(color: context.cl.textS, fontSize: 12, height: 1.4)),
      ])),
    ]),
  );
}

class _RecapCard extends StatelessWidget {
  final double amount; final String phone, xbetId;

  /// L'enseigne choisie — le récapitulatif annonçait « ID 1xBet » quelle
  /// qu'elle soit. Exact tant qu'elle est seule, faux le jour où une autre
  /// s'ajoute, et faux au pire moment : sur l'écran qui récapitule ce qu'on
  /// s'apprête à envoyer.
  final String plateforme;

  const _RecapCard({required this.amount, required this.phone,
    required this.xbetId, required this.plateforme});

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.all(14),
    decoration: BoxDecoration(
      color: context.cl.success.withValues(alpha: 0.06),
      borderRadius: BorderRadius.circular(12),
      border: Border.all(color: context.cl.success.withValues(alpha: 0.25), width: 1)),
    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
       Row(children: [
        Icon(Icons.fact_check_rounded, color: context.cl.success, size: 16),
        SizedBox(width: 8),
        Text(tr(context, "Récapitulatif de ta demande"), style: TextStyle(
          color: context.cl.success, fontSize: 12, fontWeight: FontWeight.w600)),
      ]),
      const SizedBox(height: 10),
      _RecapRow(tr(context, "Montant"),      '${montantExact(amount)} FCFA'),
      _RecapRow(tr(context, "N° envoyeur"),  phone),
      if (xbetId.isNotEmpty)
        _RecapRow('ID ${TarifsPremium.nomPlateforme(plateforme)}', xbetId),
    ]),
  );
}

class _RecapRow extends StatelessWidget {
  final String label, value;
  const _RecapRow(this.label, this.value);
  @override
  Widget build(BuildContext context) => Padding(
    padding: EdgeInsets.only(bottom: 4),
    child: Row(children: [
      Text('$label : ', style: TextStyle(color: context.cl.textM, fontSize: 12)),
      Text(value, style: TextStyle(color: context.cl.textP, fontSize: 12, fontWeight: FontWeight.w600)),
    ]),
  );
}

class _PickerOption extends StatelessWidget {
  final IconData icon; final Color color;
  final String title, subtitle; final VoidCallback onTap;
  const _PickerOption({required this.icon, required this.color,
    required this.title, required this.subtitle, required this.onTap});
  @override
  Widget build(BuildContext context) => ListTile(
    leading: Container(width: 40, height: 40,
      decoration: BoxDecoration(color: color.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(10)),
      child: Icon(icon, color: color, size: 22)),
    title: Text(title, style: TextStyle(color: context.cl.textP, fontSize: 14)),
    subtitle: Text(subtitle, style: TextStyle(color: context.cl.textM, fontSize: 11)),
    onTap: onTap,
  );
}

class _FieldLabel extends StatelessWidget {
  final String label;
  const _FieldLabel(this.label);
  @override
  Widget build(BuildContext context) => Padding(
    padding: EdgeInsets.only(bottom: 8),
    child: Text(label, style: TextStyle(
      color: context.cl.textS, fontSize: 12, fontWeight: FontWeight.w600)),
  );
}

class _ImagePickerWidget extends StatefulWidget {
  final File? image; final VoidCallback onTap;
  const _ImagePickerWidget({required this.image, required this.onTap});
  @override State<_ImagePickerWidget> createState() => _ImagePickerWidgetState();
}
class _ImagePickerWidgetState extends State<_ImagePickerWidget>
    with SingleTickerProviderStateMixin {
  late AnimationController _pressCtrl;
  late Animation<double> _scale;
  @override
  void initState() {
    super.initState();
    _pressCtrl = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 85),
      reverseDuration: const Duration(milliseconds: 150));
    _scale = Tween<double>(begin: 1.0, end: 0.97)
      .animate(CurvedAnimation(parent: _pressCtrl, curve: Curves.easeOut));
  }
  @override void dispose() { _pressCtrl.dispose(); super.dispose(); }
  @override
  Widget build(BuildContext context) => GestureDetector(
    onTapDown: (_) => _pressCtrl.forward(),
    onTapUp: (_) { _pressCtrl.reverse(); widget.onTap(); },
    onTapCancel: () => _pressCtrl.reverse(),
    child: ScaleTransition(scale: _scale, child: Container(
      height: 150,
      decoration: BoxDecoration(
        color: widget.image != null ? context.cl.success.withValues(alpha: 0.04) : context.cl.surface,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(
          color: widget.image != null ? context.cl.success.withValues(alpha: 0.4) : context.cl.borderSoft,
          width: widget.image != null ? 1.5 : 0.5)),
      child: widget.image != null
        ? Stack(children: [
            ClipRRect(
              borderRadius: BorderRadius.circular(13),
              child: Image.file(widget.image!, width: double.infinity, height: 150, fit: BoxFit.cover)),
            Positioned(top: 8, right: 8,
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                decoration: BoxDecoration(color: AppColors.fondSucces, borderRadius: BorderRadius.circular(20)),
                child:  Row(mainAxisSize: MainAxisSize.min, children: [
                  Icon(Icons.check_rounded, color: Colors.white, size: 13),
                  SizedBox(width: 4),
                  Text(tr(context, "Ajoutée"), style: TextStyle(color: Colors.white, fontSize: 11, fontWeight: FontWeight.w600)),
                ]))),
            Positioned(bottom: 8, right: 8,
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                decoration: BoxDecoration(color: Colors.black54, borderRadius: BorderRadius.circular(20)),
                child:  Text(tr(context, "Changer"), style: TextStyle(color: Colors.white, fontSize: 11)))),
          ])
        : Column(mainAxisAlignment: MainAxisAlignment.center, children: [
            Container(width: 48, height: 48,
              decoration: BoxDecoration(
                color: AppColors.primary.withValues(alpha: 0.10), borderRadius: BorderRadius.circular(12)),
              child: Icon(Icons.add_photo_alternate_rounded, color: AppColors.primary, size: 26)),
            SizedBox(height: 8),
            Text(tr(context, "Appuyez pour ajouter"), style: TextStyle(color: context.cl.textS, fontSize: 13)),
            SizedBox(height: 3),
            Text(tr(context, "Galerie ou appareil photo"), style: TextStyle(color: context.cl.textM, fontSize: 11)),
          ]),
    )),
  );
}

class _SubmitButton extends StatelessWidget {
  final String label; final IconData icon;
  final bool isLoading, enabled; final VoidCallback onTap;
  const _SubmitButton({required this.label, required this.icon,
    required this.isLoading, required this.enabled, required this.onTap});
  @override
  Widget build(BuildContext context) => SizedBox(
    width: double.infinity, height: 52,
    child: ElevatedButton.icon(
      onPressed: (!isLoading && enabled) ? onTap : null,
      icon: isLoading
          ? const SizedBox(width: 18, height: 18,
              child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
          : Icon(icon, size: 20),
      label: Text(label),
    ),
  );
}

/// Ce qu'on montre quand aucun code n'est configure.
///
/// Annoncer l'indisponibilite plutot que d'inventer un code : c'est la meme
/// regle que pour les numeros de paiement, et pour la meme raison. Un code
/// invente ne produit aucune erreur — il produit une inscription qui ne
/// credite personne.
/// Action secondaire : visible, mais qui ne dispute rien au bouton d'envoi.
///
/// L'orange est réservé à l'action principale et aux alertes. Un second bouton
/// plein, de la même couleur, mettrait « Ouvrir 1xBet » et « Envoyer ma
/// preuve » au même rang alors que l'un précède l'autre de plusieurs jours.
class _BoutonSecondaire extends StatelessWidget {
  final IconData icone;
  final String   libelle;
  final VoidCallback onTap;
  const _BoutonSecondaire({
    required this.icone, required this.libelle, required this.onTap});

  @override
  Widget build(BuildContext context) => SizedBox(
    width: double.infinity,
    child: OutlinedButton.icon(
      onPressed: () { HapticFeedback.selectionClick(); onTap(); },
      icon: Icon(icone, size: 17),
      label: Text(libelle),
      style: OutlinedButton.styleFrom(
        foregroundColor: const Color(0xFFA78BFA),
        side: BorderSide(
          color: const Color(0xFFA78BFA).withValues(alpha: 0.45), width: 1),
        padding: const EdgeInsets.symmetric(vertical: 13),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
        textStyle: const TextStyle(fontSize: 14, fontWeight: FontWeight.w700),
      ),
    ),
  );
}

class _CodePromoIndisponible extends StatelessWidget {
  const _CodePromoIndisponible();

  @override
  Widget build(BuildContext context) => Container(
    width: double.infinity,
    padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 22),
    decoration: BoxDecoration(
      color: context.cl.surfaceD,
      borderRadius: BorderRadius.circular(16),
      border: Border.all(color: context.cl.border, width: 0.8),
    ),
    child: Column(children: [
      Icon(Icons.hourglass_empty_rounded, color: context.cl.textM, size: 26),
      const SizedBox(height: 10),
      Text(tr(context, "Offre momentanément indisponible"),
        textAlign: TextAlign.center,
        style: TextStyle(
          color: context.cl.textP, fontSize: 14, fontWeight: FontWeight.w700)),
      const SizedBox(height: 6),
      Text(
        tr(context, "Le code partenaire nous manque pour le moment. Tu peux passer par le paiement direct, ou réessayer plus tard."),
        textAlign: TextAlign.center,
        style: TextStyle(color: context.cl.textS, fontSize: 12, height: 1.5)),
    ]),
  );
}

// ─── PROMO CODE CARD ──────────────────────────────────────────────────────────
class _PromoCodeCard extends StatefulWidget {
  final String promoCode;
  const _PromoCodeCard({required this.promoCode});
  @override State<_PromoCodeCard> createState() => _PromoCodeCardState();
}
class _PromoCodeCardState extends State<_PromoCodeCard>
    with SingleTickerProviderStateMixin {
  late AnimationController _pressCtrl;
  late Animation<double> _scale;

  @override
  void initState() {
    super.initState();
    _pressCtrl = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 85),
      reverseDuration: const Duration(milliseconds: 150));
    _scale = Tween<double>(begin: 1.0, end: 0.97)
      .animate(CurvedAnimation(parent: _pressCtrl, curve: Curves.easeOut));
  }
  @override void dispose() { _pressCtrl.dispose(); super.dispose(); }

  @override
  Widget build(BuildContext context) => GestureDetector(
    onTapDown: (_) => _pressCtrl.forward(),
    onTapUp: (_) {
      _pressCtrl.reverse();
      HapticFeedback.lightImpact();
      Clipboard.setData(ClipboardData(text: widget.promoCode));
      afficherMessage(context, tr(context, "Code copié !"), duree: Duration(seconds: 2));
    },
    onTapCancel: () => _pressCtrl.reverse(),
    child: ScaleTransition(
      scale: _scale,
      child: Container(
        padding: const EdgeInsets.all(20),
        decoration: BoxDecoration(
          gradient: const LinearGradient(
            colors: [Color(0xFF4C1D95), Color(0xFF7C3AED), Color(0xFFA78BFA)],
            begin: Alignment.topLeft, end: Alignment.bottomRight),
          borderRadius: BorderRadius.circular(18),
          boxShadow: [BoxShadow(
            color: const Color(0xFF7C3AED).withValues(alpha: 0.35),
            blurRadius: 20, offset: const Offset(0, 8))]),
        child: Column(children: [
          Row(mainAxisAlignment: MainAxisAlignment.center, children: [
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
              decoration: BoxDecoration(
                color: Colors.white.withValues(alpha: 0.15),
                borderRadius: BorderRadius.circular(20)),
              child:  Text(tr(context, "CODE PROMO PARTENAIRE"), style: TextStyle(
                color: Colors.white70, fontSize: 11,
                letterSpacing: 1.5, fontWeight: FontWeight.w700)),
            ),
          ]),
          const SizedBox(height: 14),
          Text(widget.promoCode, style: const TextStyle(
            color: Colors.white, fontSize: 32,
            fontWeight: FontWeight.w700, letterSpacing: 5)),
          const SizedBox(height: 12),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
            decoration: BoxDecoration(
              color: Colors.white.withValues(alpha: 0.15),
              borderRadius: BorderRadius.circular(20),
              border: Border.all(color: Colors.white.withValues(alpha: 0.3), width: 0.5)),
            child: Row(mainAxisSize: MainAxisSize.min, children:  [
              Icon(Icons.copy_rounded, color: Colors.white, size: 14),
              SizedBox(width: 6),
              Text(tr(context, "Copier le code"),
                style: TextStyle(color: Colors.white, fontSize: 12, fontWeight: FontWeight.w600)),
            ]),
          ),
        ]),
      ),
    ),
  );
}

// ─── ÉTAPES CODE PROMO ────────────────────────────────────────────────────────
class _XbetSteps extends StatelessWidget {
  final TarifsPremium tarifs;
  const _XbetSteps({required this.tarifs});

  /// Trois étapes, et ce sont celles que l'utilisateur accomplit.
  ///
  /// Il y en avait cinq. « Choisis une plateforme » n'en est plus une depuis
  /// qu'il n'y a qu'une enseigne, et « Soumets ci-dessous » décrivait le
  /// formulaire situé juste dessous — une étape qui ne s'exécute pas ailleurs
  /// n'a pas à occuper une ligne au-dessus de lui.
  ///
  /// Ce qui reste se fait **hors de l'application**, chez le partenaire :
  /// c'est précisément ce qu'une liste d'étapes sert à rappeler.
  List<(IconData, String, String)> get _steps => [
    (Icons.person_add_rounded, trCurrent("Crée ton compte avec le code"),
     trCurrent("Saisis-le au moment de l'inscription")),
    (Icons.account_balance_wallet_rounded, trCurrent("Effectue ton premier dépôt"),
     trCurrent("C'est lui qui ouvre droit au mois offert")),
    (Icons.photo_camera_rounded, trCurrent("Envoie une capture"),
     trCurrent("Ton ID et le dépôt doivent y être visibles")),
  ];

  @override
  Widget build(BuildContext context) {
    const purple     = Color(0xFFA78BFA);
    const purpleDark = Color(0xFF7C3AED);
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: context.cl.surface,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: context.cl.border, width: 0.5)),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(tr(context, "COMMENT ÇA MARCHE"), style: TextStyle(
            color: context.cl.textM, fontSize: 11,
            fontWeight: FontWeight.w700, letterSpacing: 1)),
          const SizedBox(height: 14),
          ...List.generate(_steps.length, (i) {
            final (icon, title, sub) = _steps[i];
            final isLast = i == _steps.length - 1;
            return IntrinsicHeight(
              child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Column(children: [
                  Container(
                    width: 36, height: 36,
                    decoration: BoxDecoration(
                      gradient: const LinearGradient(
                        colors: [purpleDark, purple],
                        begin: Alignment.topLeft, end: Alignment.bottomRight),
                      shape: BoxShape.circle,
                      boxShadow: [BoxShadow(
                        color: purple.withValues(alpha: 0.3),
                        blurRadius: 8, offset: const Offset(0, 3))]),
                    child: Icon(icon, color: Colors.white, size: 18)),
                  if (!isLast)
                    Expanded(child: Container(
                      width: 2, margin: const EdgeInsets.symmetric(vertical: 4),
                      decoration: BoxDecoration(
                        gradient: LinearGradient(
                          colors: [purple.withValues(alpha: 0.4), purple.withValues(alpha: 0.05)],
                          begin: Alignment.topCenter, end: Alignment.bottomCenter)))),
                ]),
                const SizedBox(width: 12),
                Expanded(
                  child: Padding(
                    padding: EdgeInsets.only(bottom: isLast ? 0 : 20),
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      const SizedBox(height: 8),
                      Text(title, style: TextStyle(
                        color: context.cl.textP, fontSize: 13, fontWeight: FontWeight.w700)),
                      const SizedBox(height: 3),
                      Text(sub, style: TextStyle(
                        color: context.cl.textS, fontSize: 12, height: 1.4)),
                    ]),
                  ),
                ),
              ]),
            );
          }),
        ],
      ),
    );
  }
}

// ─── BOUTON SOUMETTRE 1xBET ────────────────────────────────────────────────────
class _XbetSubmitButton extends StatelessWidget {
  final bool isLoading, enabled;
  final VoidCallback onTap;
  const _XbetSubmitButton({
    required this.isLoading, required this.enabled, required this.onTap});

  @override
  Widget build(BuildContext context) {
    const purple = Color(0xFF7C3AED);
    return GestureDetector(
      onTap: (!isLoading && enabled) ? () {
        HapticFeedback.mediumImpact();
        onTap();
      } : null,
      child: AnimatedOpacity(
        opacity: enabled ? 1.0 : 0.45,
        duration: const Duration(milliseconds: 200),
        child: Container(
          width: double.infinity, height: 54,
          decoration: BoxDecoration(
            gradient: enabled
              ? const LinearGradient(
                  colors: [Color(0xFF4C1D95), purple, Color(0xFFA78BFA)],
                  begin: Alignment.topLeft, end: Alignment.bottomRight)
              : null,
            color: enabled ? null : context.cl.surface,
            borderRadius: BorderRadius.circular(16),
            border: enabled ? null : Border.all(color: context.cl.border, width: 0.5),
            boxShadow: enabled ? [BoxShadow(
              color: purple.withValues(alpha: 0.4),
              blurRadius: 16, offset: const Offset(0, 6))] : null),
          child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
            if (isLoading)
              const SizedBox(width: 20, height: 20,
                child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
            else
              const Icon(Icons.send_rounded, color: Colors.white, size: 20),
            const SizedBox(width: 10),
            Text(isLoading ? tr(context, "Envoi en cours…") : tr(context, "Envoyer ma preuve"),
              style: TextStyle(
                color: enabled ? Colors.white : context.cl.textM,
                fontSize: 15, fontWeight: FontWeight.w700)),
          ]),
        ),
      ),
    );
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// PAYWALL PAGE
// ══════════════════════════════════════════════════════════════════════════════
/// « Tu es déjà Premium jusqu'au … » en tête de la page d'abonnement.
class _BandeauDejaPremium extends StatelessWidget {
  final DateTime? jusquau;
  const _BandeauDejaPremium({required this.jusquau});

  @override
  Widget build(BuildContext context) => Container(
    key: const Key('deja-premium'),
    width: double.infinity,
    padding: const EdgeInsets.all(14),
    decoration: BoxDecoration(
      color: context.cl.success.withValues(alpha: 0.12),
      borderRadius: BorderRadius.circular(14),
      border: Border.all(color: context.cl.success.withValues(alpha: 0.4)),
    ),
    child: Row(children: [
      Icon(Icons.verified_rounded, color: context.cl.success, size: 22),
      const SizedBox(width: 12),
      Expanded(child: Text(
        jusquau == null
            ? tr(context, "Ton Premium est actif.")
            : tr(context, "Ton Premium est actif jusqu'au {arg0}.",
                [AppDateFormatter.transactionDate(jusquau!.toLocal())]),
        style: const TextStyle(color: Colors.white, fontSize: 14, fontWeight: FontWeight.w600, height: 1.35))),
    ]),
  );
}

class _PaywallPage extends StatelessWidget {
  final num monthlyPrice;
  final num annualPrice;
  /// Voir [moisOffertsAnnuel].
  final int moisOfferts;
  final String promoCode;

  /// Ce que le serveur publie réellement : opérateurs disponibles, délais de
  /// validation, remise du code promo. Trois choses qui étaient écrites en dur
  /// ici et qui contredisaient la page suivante.
  final TarifsPremium tarifs;

  final String duration; // 'mensuel' | 'annuel'
  final String method;   // 'direct' | 'code'
  final void Function(String) onSelectDuration;
  final void Function(String) onSelectMethod;
  final VoidCallback onConfirm;
  final VoidCallback onClose;

  // ── Achat intégré ──────────────────────────────────────────────────────────
  /// Version iPhone : l'achat intégré remplace intégralement le Mobile Money.
  /// Les deux ne s'affichent jamais ensemble (Apple 3.1.1).
  final bool iapMode;
  final bool iapLoading;
  final bool iapUnavailable;
  final ProductDetails? iapProduct;
  final bool iapBusy;
  final VoidCallback onIapBuy;
  final VoidCallback onIapRestore;
  final VoidCallback onIapRetry;

  /// L'utilisateur est déjà abonné : la page le dit en tête, au lieu de
  /// présenter l'offre comme à un nouveau venu.
  final bool dejaPremium;
  final DateTime? premiumJusquau;

  /// Un paiement commencé et pas terminé : proposé avant l'offre.
  final Widget? reprise;
  final bool essaiUtilise;

  /// Le parcours « code promo » (compte partenaire) est proposé : APK seul.
  final bool codePromo;

  /// Version des boutiques (Google Play ou App Store) : ses CGU n'ont pas
  /// l'article partenaire.
  final bool canalStore;

  const _PaywallPage({
    this.codePromo = true,
    this.canalStore = false,
    this.dejaPremium = false,
    this.premiumJusquau,
    this.reprise,
    this.essaiUtilise = false,
    required this.monthlyPrice,
    required this.annualPrice,
    required this.moisOfferts,
    required this.promoCode,
    required this.tarifs,
    required this.duration,
    this.iapMode        = false,
    this.iapLoading     = false,
    this.iapUnavailable = false,
    this.iapProduct,
    this.iapBusy        = false,
    required this.onIapBuy,
    required this.onIapRestore,
    required this.onIapRetry,
    required this.method,
    required this.onSelectDuration,
    required this.onSelectMethod,
    required this.onConfirm,
    required this.onClose,
  });

  static const _features = [
    (Icons.star_rounded,          'Pronostics VIP illimités'),
    (Icons.query_stats_rounded,    'Analyse statistique par match'),
    (Icons.leaderboard_rounded,   'Classement & statistiques'),
    (Icons.account_balance_wallet_rounded, 'Suivi bankroll avancé'),
  ];

  /// Sur iPhone (`sansPariProvider`), le suivi de bankroll n'existe pas.
  static const _featuresSansPari = [
    (Icons.star_rounded,          'Pronostics VIP illimités'),
    (Icons.query_stats_rounded,    'Analyse statistique par match'),
    (Icons.leaderboard_rounded,   'Classement & statistiques'),
    (Icons.insights_rounded,      'Forme récente des équipes'),
  ];

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: const Color(0xFF0A0E1A),
      body: Stack(children: [
        Positioned.fill(child: CustomPaint(painter: _StadiumBgPainter())),
        SafeArea(
          child: ListView(
            padding: EdgeInsets.zero,
            children: [
              _buildHero(context),
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 0, 20, 28),
                child: Column(children: [
                  if (dejaPremium) ...[
                    _BandeauDejaPremium(jusquau: premiumJusquau),
                    const SizedBox(height: 20),
                  ],
                  if (reprise != null) ...[
                    reprise!,
                    const SizedBox(height: 20),
                  ],
                  _buildFeatures(context),
                  const SizedBox(height: 24),
                  _buildPlanLabel(),
                  const SizedBox(height: 12),
                  _DurationToggle(duration: duration, moisOfferts: moisOfferts, onChanged: onSelectDuration),
                  const SizedBox(height: 14),
                  if (iapMode)
                    _IapSection(
                      essaiUtilise: essaiUtilise,
                      duration:    duration,
                      moisOfferts: moisOfferts,
                      loading:     iapLoading,
                      unavailable: iapUnavailable,
                      product:     iapProduct,
                      busy:        iapBusy,
                      onBuy:       onIapBuy,
                      onRestore:   onIapRestore,
                      onRetry:     onIapRetry,
                    )
                  else ...[
                    _MethodCard(
                      title:      tr(context, "Paiement Direct"),
                      // Les opérateurs réellement publiés, pas une liste figée.
                      //
                      // « Orange Money · Wave · MTN · Moov » était écrit ici
                      // pendant que le serveur n'en publiait qu'un : cet écran
                      // promettait quatre choix, le suivant en offrait un. Et
                      // MTN n'opère même pas au Burkina Faso.
                      subtitle:   tarifs.paiementAutomatique
                        ? tr(context, "Mobile Money · activation immédiate")
                        : tarifs.paiementDisponible
                          ? tarifs.libelleOperateurs
                          : tr(context, "Momentanément indisponible"),
                      price:      duration == 'annuel' ? annualPrice : monthlyPrice,
                      period:     duration == 'annuel' ? tr(context, "/an") : tr(context, "/mois"),
                      badge:      duration == 'annuel' ? libelleMoisOfferts(moisOfferts)?.toUpperCase() : null,
                      color:      const Color(0xFFF59E0B),
                      isSelected: method == 'direct',
                      onTap:      () => onSelectMethod('direct'),
                    ),
                    // L'offre porte sur le **premier mois**, pas sur l'année.
                    //
                    // Elle s'affichait en face de « Annuel · 2 mois offerts »,
                    // à 0 $ et « 1 mois offert » : deux promesses côte à côte
                    // qui ne parlaient pas de la même chose, et dont la moins
                    // chère ne délivrait pas ce que la formule annonçait.
                    //
                    // Elle disparaît donc sur l'annuel. Et le parent remet la
                    // méthode sur « direct » en même temps : masquer une carte
                    // encore sélectionnée aurait laissé l'écran suivant ouvrir
                    // le parcours code promo pour une formule annuelle.
                    if (codePromo && duration != 'annuel') ...[
                      const SizedBox(height: 10),
                      _MethodCard(
                        title:      tr(context, "Avec Code Promo"),
                        subtitle:   tr(context, "Compte partenaire + premier dépôt — rien à payer"),
                        // Ce parcours ne facture plus rien : afficher un prix
                        // barré, un « /mois » ou une remise décrirait une offre
                        // qui n'existe plus.
                        price:      0,
                        period:     '',
                        badge:      tarifs.libelleOffreCode,
                        color:      const Color(0xFF7C3AED),
                        isSelected: method == 'code',
                        onTap:      () => onSelectMethod('code'),
                      ),
                    ],
                    const SizedBox(height: 24),
                    _PaywallCTA(duration: duration, method: method, onTap: onConfirm),
                  ],
                  const SizedBox(height: 14),
                  Text(
                    // Délai annoncé par le serveur (`review_delay_*`).
                    //
                    // Il était recopié à la main ici et à trois autres endroits
                    // de ce fichier. Le raccourcir côté serveur laissait quatre
                    // écrans promettre l'ancien délai — sans qu'aucune erreur
                    // ne le signale. En achat intégré il n'y a aucune
                    // validation manuelle : c'est immédiat.
                    iapMode || (method == 'direct' && tarifs.paiementAutomatique)
                      ? tr(context, "Accès Premium activé immédiatement après le paiement.")
                      : tr(context, "Activation vérifiée par notre équipe sous {arg0}.", [tr(context, method == 'code' ? tarifs.delaiCode : tarifs.delaiDirect)]),
                    style: const TextStyle(color: Colors.white38, fontSize: 11),
                    textAlign: TextAlign.center),
                  const SizedBox(height: 26),
                  _PaywallFaq(promoCode: promoCode, tarifs: tarifs, iapMode: iapMode, codePromo: codePromo),
                  const SizedBox(height: 18),
                  // Trois mentions qui ressemblaient à des liens sans en être :
                  // de simples `Text`, sans aucune zone tactile. Toucher
                  // « Confidentialité » ne faisait rien, et rien ne le disait.
                  //
                  // Les deux pages existaient pourtant, et étaient routées. Il
                  // manquait le geste — sur l'écran précisément où Apple exige
                  // des liens *fonctionnels* vers les conditions d'utilisation
                  // et la politique de confidentialité (3.1.2).
                  //
                  // Ils ouvrent désormais les pages publiées sur le site, et
                  // non la copie embarquée. Sur l'écran où l'on décide de
                  // payer, les conditions que l'on accepte doivent être celles
                  // que tout le monde peut lire, relire et citer — y compris
                  // sans l'application.
                  //
                  // C'est le canal qui décide du texte des CGU : la version
                  // des boutiques ne publie pas l'article consacré à
                  // l'activation par code partenaire, absente de ce build.
                  Wrap(alignment: WrapAlignment.center,
                    crossAxisAlignment: WrapCrossAlignment.center, children: [
                    _LienLegal(
                      libelle: tr(context, "CGU"),
                      onTap: () => PagesLegales.ouvrir(
                        context, PagesLegales.cgu(estStore: canalStore, sansPari: sansPari(context)),
                        titre: PagesLegales.titreCgu)),
                    const _PointSeparateur(),
                    _LienLegal(
                      libelle: tr(context, "Confidentialité"),
                      onTap: () => PagesLegales.ouvrir(
                        context, PagesLegales.confidentialite,
                        titre: PagesLegales.titreConfidentialite)),
                    const _PointSeparateur(),
                    _LienLegal(
                      libelle: 'Contact',
                      onTap: () => ContactSupport.ouvrirEmail(
                        sujet: tr(context, "Question sur l'abonnement Premium"))),
                  ]),
                ]),
              ),
            ],
          ),
        ),
        // Bouton fermer
        Positioned(top: 52, right: 12,
          child: GestureDetector(
            onTap: onClose,
            child: Container(
              width: 32, height: 32,
              decoration: BoxDecoration(
                color: Colors.white.withValues(alpha: 0.15),
                shape: BoxShape.circle),
              child: const Icon(Icons.close_rounded, color: Colors.white70, size: 18)))),
      ]),
    );
  }

  Widget _buildHero(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.fromLTRB(20, 20, 20, 28),
      child: Column(children: [
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
          decoration: BoxDecoration(
            gradient: const LinearGradient(
              colors: [Color(0xFFD97706), Color(0xFFF59E0B)]),
            borderRadius: BorderRadius.circular(20)),
          child: Row(mainAxisSize: MainAxisSize.min, children:  [
            Icon(Icons.workspace_premium_rounded, color: Colors.white, size: 14),
            SizedBox(width: 6),
            Flexible(child: Text(tr(context, "PRONOSTICS PREMIUM"), style: TextStyle(
              color: Colors.white, fontSize: 11,
              fontWeight: FontWeight.w700, letterSpacing: 1.2))),
          ]),
        ).animate().fadeIn(duration: 400.ms).slideY(begin: -0.1, end: 0),
        const SizedBox(height: 16),
        RichText(
          textAlign: TextAlign.center,
          text: const TextSpan(
            style: TextStyle(fontSize: 34, fontWeight: FontWeight.w700, height: 1.1),
            children: [
              TextSpan(text: 'PronoWin ', style: TextStyle(color: Colors.white)),
              TextSpan(text: 'PRO', style: TextStyle(
                color: Color(0xFFF59E0B),
                shadows: [Shadow(color: Color(0x80F59E0B), blurRadius: 12)])),
            ],
          ),
        ).animate(delay: 80.ms).fadeIn(duration: 400.ms).slideY(begin: 0.05, end: 0),
        const SizedBox(height: 10),
         Text(
          sansPari(context)
              ? tr(context, "Suis tes pronostics avec les analyses\nVIP et les statistiques de chaque match.")
              : tr(context, "Gérez tes pronostics avec les analyses\nVIP et le suivi bankroll professionnel."),
          style: TextStyle(color: Colors.white60, fontSize: 14, height: 1.5),
          textAlign: TextAlign.center,
        ).animate(delay: 140.ms).fadeIn(duration: 350.ms),
        // Ce que l'abonnement donne, en chiffres réels (24 novembre 2026) :
        // des comptes, pas un taux, réservé aux abonnés. Rien s'ils sont trop
        // petits pour être annoncés.
        const SizedBox(height: 18),
        const BandeauChiffresVip(surFondSombre: true),
        // La preuve sociale a été retirée, faute d'être vraie.
        //
        // Il y avait ici « 2K+ Utilisateurs Actifs » écrit en dur, précédé de
        // trois pastilles colorées portant les lettres M, A et S — dessinées
        // pour ressembler à des photos de profil d'abonnés réels. Ni le
        // nombre ni les visages ne venaient de quoi que ce soit.
        //
        // Même famille que le « N°1 en Afrique de l'Ouest » et le « +68 % de
        // réussite » déjà retirés, et même règle : sur l'écran qui demande de
        // payer, ce qu'on affirme doit être mesuré. Les chiffres VIP
        // ci-dessus le sont, par le serveur.
        //
        // À rebrancher le jour où un compteur d'abonnés existe côté serveur.
      ]),
    );
  }

  Widget _buildFeatures(BuildContext context) {
    return GridView.count(
      crossAxisCount: 2,
      shrinkWrap: true,
      physics: const NeverScrollableScrollPhysics(),
      crossAxisSpacing: 10, mainAxisSpacing: 10,
      childAspectRatio: 2.6,
      children: (sansPari(context) ? _featuresSansPari : _features).asMap().entries.map((e) {
        final (icon, label) = e.value;
        return Container(
          decoration: BoxDecoration(
            color: Colors.white.withValues(alpha: 0.06),
            borderRadius: BorderRadius.circular(12),
            border: Border.all(color: Colors.white.withValues(alpha: 0.1), width: 0.5)),
          child: Row(children: [
            const SizedBox(width: 10),
            Container(
              width: 24, height: 24,
              decoration: BoxDecoration(
                color: const Color(0xFFF59E0B).withValues(alpha: 0.15),
                shape: BoxShape.circle),
              child: const Icon(Icons.check_rounded, color: Color(0xFFF59E0B), size: 14)),
            const SizedBox(width: 8),
            Expanded(child: Text(tr(context, label), style: const TextStyle(
              color: Colors.white, fontSize: 12, fontWeight: FontWeight.w600), maxLines: 2)),
          ]),
        ).animate(delay: Duration(milliseconds: 300 + e.key * 60))
          .fadeIn(duration: 300.ms).slideY(begin: 0.08, end: 0);
      }).toList(),
    );
  }

  Widget _buildPlanLabel() {
    return LayoutBuilder(builder: (_, c) => Row(children: [
      Expanded(child: Divider(color: Colors.white12, height: 1)),
      // Le texte passe à la ligne avant de pousser les deux traits dehors.
      Container(
        constraints: BoxConstraints(maxWidth: c.maxWidth - 40),
        padding: EdgeInsets.symmetric(horizontal: 12),
        child: Text(trCurrent("CHOISISSEZ VOTRE OPTION"), textAlign: TextAlign.center, style: TextStyle(
          color: Colors.white38, fontSize: 11, fontWeight: FontWeight.w700, letterSpacing: 1))),
      Expanded(child: Divider(color: Colors.white12, height: 1)),
    ]));
  }
}

// ─── MENTIONS LÉGALES DU BAS DE PAYWALL ───────────────────────────────────────
/// Mention légale réellement cliquable.
///
/// La zone tactile fait 44 px de haut alors que le libellé en fait 11 : un lien
/// correctement câblé mais trop petit pour un pouce se comporte, pour celui qui
/// l'utilise, exactement comme un lien mort.
///
/// Le soulignement n'est pas décoratif — c'est ce qui distingue un lien d'une
/// mention grise. L'ancienne version, `Colors.white30` sans soulignement, ne
/// ressemblait ni à l'un ni à l'autre.
class _LienLegal extends StatelessWidget {
  final String libelle;
  final VoidCallback onTap;
  const _LienLegal({required this.libelle, required this.onTap});

  @override
  Widget build(BuildContext context) => Semantics(
    link: true,
    child: InkWell(
      onTap: () {
        HapticFeedback.selectionClick();
        onTap();
      },
      borderRadius: BorderRadius.circular(6),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 11),
        child: Text(libelle,
          style: const TextStyle(
            color: Colors.white70,
            fontSize: 11,
            decoration: TextDecoration.underline,
            decorationColor: Colors.white38)),
      ),
    ),
  );
}

class _PointSeparateur extends StatelessWidget {
  const _PointSeparateur();

  @override
  Widget build(BuildContext context) => const Padding(
    padding: EdgeInsets.symmetric(horizontal: 2),
    child: Text('·', style: TextStyle(color: Colors.white24)),
  );
}

// ─── TOGGLE DURÉE (MENSUEL / ANNUEL) ──────────────────────────────────────────
// ── Achat intégré ─────────────────────────────────────────────────────────────
/// Bloc d'achat pour les builds store.
///
/// Le prix affiché vient du store, jamais de notre backend : il est déjà
/// converti dans la devise du compte et inclut les taxes locales. Afficher
/// notre prix en dollars ici mentirait à l'utilisateur au moment de payer.
class _IapSection extends StatelessWidget {
  final String duration;
  final int moisOfferts;
  final bool loading, unavailable, busy;
  final ProductDetails? product;
  final VoidCallback onBuy, onRestore, onRetry;
  /// L'essai gratuit a déjà servi à ce compte : ne pas l'annoncer.
  final bool essaiUtilise;

  const _IapSection({
    required this.duration, required this.moisOfferts, required this.loading, required this.unavailable,
    required this.product, required this.busy,
    required this.onBuy, required this.onRestore, required this.onRetry,
    this.essaiUtilise = false,
  });

  @override
  Widget build(BuildContext context) {
    if (loading) {
      return const Padding(
        padding: EdgeInsets.symmetric(vertical: 40),
        child: Center(child: CircularProgressIndicator(color: AppColors.primary)),
      );
    }

    if (unavailable || product == null) {
      // Le message demandait de vérifier sa connexion — et rétablir la
      // connexion ne changeait rien : rien ne rechargeait le catalogue avant
      // un redémarrage complet de l'application. Il faut donc un bouton qui
      // fasse réellement ce que la phrase suggère.
      return Container(
        key: const Key('iap-indisponible'),
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(
          color: context.cl.warning.withValues(alpha: 0.08),
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: context.cl.warning.withValues(alpha: 0.25))),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Icon(Icons.storefront_outlined, color: context.cl.warning, size: 20),
            const SizedBox(width: 12),
             Expanded(child: Text(
              tr(context, "Les achats ne sont pas disponibles sur cet appareil pour le moment. Vérifie ta connexion, puis réessaie."),
              style: TextStyle(color: Colors.white70, fontSize: 12, height: 1.5))),
          ]),
          const SizedBox(height: 12),
          SizedBox(
            width: double.infinity,
            child: OutlinedButton.icon(
              key: const Key('iap-reessayer'),
              onPressed: busy ? null : onRetry,
              icon: const Icon(Icons.refresh, size: 18),
              label:  Text(tr(context, "Réessayer")),
              style: OutlinedButton.styleFrom(
                foregroundColor: context.cl.warning,
                side: BorderSide(color: context.cl.warning.withValues(alpha: 0.45)),
                padding: const EdgeInsets.symmetric(vertical: 12),
              ),
            ),
          ),
          const SizedBox(height: 4),
          // Un achat déjà payé se rattrape ici, même si le catalogue reste
          // illisible : la restauration ne dépend pas du catalogue.
          Center(child: TextButton(
            key: const Key('iap-restaurer-indisponible'),
            onPressed: busy ? null : onRestore,
            child:  Text(tr(context, "Restaurer mes achats"),
              style: TextStyle(color: Colors.white54, fontSize: 12)),
          )),
        ]),
      );
    }

    final p = product!;
    final isAnnual = duration == 'annuel';
    final offerts = libelleMoisOfferts(moisOfferts);
    // L'essai gratuit, s'il est configuré sur le store (essai_gratuit.dart),
    // comme Sofascore : « 3 jours d'essai gratuit », puis le prix.
    final essai = essaiUtilise ? null : essaiGratuit(p);

    return Column(children: [
      Container(
        padding: const EdgeInsets.all(18),
        decoration: BoxDecoration(
          gradient: const LinearGradient(
            colors: [Color(0xFF1A1206), Color(0xFF2D1F0A)],
            begin: Alignment.topLeft, end: Alignment.bottomRight),
          borderRadius: BorderRadius.circular(18),
          border: Border.all(color: AppColors.primaryLight.withValues(alpha: 0.45), width: 1.2)),
        child: Column(children: [
          Row(children: [
            Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(isAnnual ? tr(context, "Premium Annuel") : tr(context, "Premium Mensuel"),
                style: const TextStyle(color: Colors.white, fontSize: 15, fontWeight: FontWeight.w700)),
              const SizedBox(height: 2),
              Text(isAnnual ? tr(context, "Facturé une fois par an") : tr(context, "Facturé chaque mois"),
                style: const TextStyle(color: Colors.white54, fontSize: 11)),
            ])),
            if (isAnnual && offerts != null) Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
              decoration: BoxDecoration(
                color: context.cl.success.withValues(alpha: 0.16),
                borderRadius: BorderRadius.circular(6)),
              child:  Text(offerts.toUpperCase(), style: TextStyle(
                color: context.cl.success, fontSize: 11, fontWeight: FontWeight.w700))),
          ]),
          const SizedBox(height: 14),
          if (essai != null) ...[
            Container(
              key: const Key('essai-gratuit'),
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
              decoration: BoxDecoration(
                color: context.cl.success.withValues(alpha: 0.16),
                borderRadius: BorderRadius.circular(8)),
              child: Text(libelleEssai(context, essai), style: TextStyle(
                color: context.cl.success, fontSize: 13, fontWeight: FontWeight.w800))),
            const SizedBox(height: 10),
          ],
          // `p.price` est déjà formaté et localisé par le store.
          Text(p.price, style: const TextStyle(
            color: Colors.white, fontSize: 30, fontWeight: FontWeight.w700, height: 1)),
          if (essai != null) ...[
            const SizedBox(height: 6),
            // Apple exige le prix qui suit l'essai, aussi lisible que l'essai.
            Text(isAnnual
                ? tr(context, "par an après l'essai gratuit, sauf résiliation avant sa fin")
                : tr(context, "par mois après l'essai gratuit, sauf résiliation avant sa fin"),
              textAlign: TextAlign.center,
              style: const TextStyle(color: Colors.white70, fontSize: 12)),
          ],
        ]),
      ),
      const SizedBox(height: 18),

      SizedBox(
        width: double.infinity, height: 54,
        child: ElevatedButton(
          onPressed: busy ? null : onBuy,
          style: ElevatedButton.styleFrom(
            backgroundColor: AppColors.primaryBouton,
            foregroundColor: Colors.white,
            disabledBackgroundColor: AppColors.primary.withValues(alpha: 0.4),
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14))),
          child: busy
            ? const SizedBox(width: 20, height: 20,
                child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
            : Text(essai != null
                  ? tr(context, "Commencer l'essai gratuit")
                  : tr(context, "S'abonner — {arg0}", [p.price]), style: const TextStyle(
                fontSize: 15, fontWeight: FontWeight.w700)),
        ),
      ),
      const SizedBox(height: 10),

      // Apple exige un moyen explicite de restaurer un achat déjà effectué.
      TextButton(
        onPressed: busy ? null : onRestore,
        style: TextButton.styleFrom(foregroundColor: Colors.white60),
        child:  Text(tr(context, "Restaurer mes achats"), style: TextStyle(fontSize: 13)),
      ),

      const SizedBox(height: 4),
       Text(
        tr(context, "Renouvellement automatique. Résiliable à tout moment depuis les réglages de ton compte store, au moins 24 h avant la fin de la période."),
        style: TextStyle(color: Colors.white38, fontSize: 11, height: 1.5),
        textAlign: TextAlign.center),
    ]);
  }
}

/// « 3 jours d'essai gratuit », « 1 mois d'essai gratuit »…
String libelleEssai(BuildContext context, EssaiGratuit e) {
  final c = AppStrings.of(context);
  return switch (e.unite) {
    UniteEssai.jour => c.count(e.nombre, one: "{arg0} jour d'essai gratuit", other: "{arg0} jours d'essai gratuit"),
    UniteEssai.semaine => c.count(e.nombre, one: "{arg0} semaine d'essai gratuit", other: "{arg0} semaines d'essai gratuit"),
    UniteEssai.mois => c.count(e.nombre, one: "{arg0} mois d'essai gratuit", other: "{arg0} mois d'essai gratuit"),
    UniteEssai.an => c.count(e.nombre, one: "{arg0} an d'essai gratuit", other: "{arg0} ans d'essai gratuit"),
  };
}

// ── FAQ du paywall ────────────────────────────────────────────────────────────
/// Le tunnel d'achat n'expliquait nulle part comment on paie, ce qu'implique
/// l'option code promo, ni ce qui se passe à l'expiration. Ces quatre questions
/// sont exactement les objections qui arrêtent l'utilisateur devant le CTA.
class _PaywallFaq extends StatelessWidget {
  final String promoCode;
  /// En achat intégré, la FAQ Mobile Money serait fausse — et mentionner un
  /// moyen de paiement externe dans une app store est précisément ce qu'Apple
  /// interdit (3.1.1).
  final bool iapMode;
  /// Délais et opérateurs publiés par le serveur : la FAQ les recopiait à la
  /// main, et devenait fausse dès qu'ils changeaient.
  final TarifsPremium tarifs;
  /// Sans parcours code promo (Google Play), ses deux questions disparaissent.
  final bool codePromo;
  const _PaywallFaq({
    required this.promoCode, required this.tarifs, this.iapMode = false, this.codePromo = true});

  @override
  Widget build(BuildContext context) {
    final items = iapMode
      ?  <(String, String)>[
          (
            tr(context, "Comment se passe le paiement ?"),
            tr(context, "Le paiement est traité par ton compte App Store, avec le moyen de paiement qui y est déjà enregistré. Nous ne voyons jamais tes coordonnées bancaires."),
          ),
          (
            tr(context, "Quand mon accès est-il activé ?"),
            tr(context, "Immédiatement. Il n'y a aucune validation manuelle : dès que le store confirme le paiement, le Premium est débloqué."),
          ),
          (
            tr(context, "Comment résilier ?"),
            tr(context, "Depuis les réglages de ton compte store, au moins 24 h avant la fin de la période en cours. Ton accès reste actif jusqu'à cette échéance, et rien n'est prélevé ensuite."),
          ),
          (
            tr(context, "J'ai déjà payé mais je n'ai pas l'accès"),
            tr(context, "Touche « Restaurer mes achats » ci-dessus. Si ton abonnement est actif sur ce compte store, il sera réappliqué aussitôt."),
          ),
        ]
      : <(String, String)>[
      (
        tr(context, "Comment se passe le paiement ?"),
        tarifs.paiementAutomatique
          ? tr(context, "Choisis ta formule, puis paie par Mobile Money sur la page sécurisée de notre prestataire GeniusPay. PronoWin ne voit jamais ton code secret.")
          : tr(context, "Choisis ta formule, envoie le montant sur le numéro Mobile Money affiché à l'étape suivante{arg0}, puis soumets la capture d'écran de la transaction.", [tarifs.paiementDisponible ? ' (${tarifs.libelleOperateurs})' : '']),
      ),
      if (codePromo) ...[
        (
          tr(context, "C'est quoi l'option « Code Promo » ?"),
          tr(context, "Tu crées un compte sur {arg0} avec le code {arg1}, tu fais ton premier dépôt, et tu envoies une capture de ton compte où le dépôt apparaît. Ton premier mois de Premium est alors offert — tu n'as rien à nous verser.", [tarifs.libellePlateformes, promoCode]),
        ),
        (
          tr(context, "Le mois offert, c'est valable à chaque fois ?"),
          tr(context, "Non. Il débloque le premier mois, une seule fois. Ensuite, le renouvellement se fait au tarif normal, comme pour tout le monde."),
        ),
      ],
      (
        tr(context, "En combien de temps mon compte est activé ?"),
        !codePromo
          ? (tarifs.paiementAutomatique
              ? tr(context, "Immédiatement, dès que l'opérateur confirme le paiement.")
              : tr(context, "Sous {arg0}, le temps de vérifier ton paiement.", [tr(context, tarifs.delaiDirect)]))
          : tarifs.paiementAutomatique
            ? tr(context, "Paiement direct : immédiatement, dès que l'opérateur confirme le paiement. Avec code promo : {arg0}, le temps de vérifier le compte partenaire.", [tr(context, tarifs.delaiCode)])
            : tr(context, "Paiement direct : {arg0}. Avec code promo : {arg1}, le temps de vérifier le compte partenaire.", [tr(context, tarifs.delaiDirect), tr(context, tarifs.delaiCode)]),
      ),
      (
        tr(context, "Suis-je prélevé automatiquement ensuite ?"),
        tr(context, "Non. Il n'y a aucune reconduction : à la fin de la période ton compte repasse simplement en Gratuit. Tu renouvelles quand tu veux depuis Compte › Abonnement."),
      ),
    ];

    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
       Text(tr(context, "QUESTIONS FRÉQUENTES"), style: TextStyle(
        color: Colors.white38, fontSize: 11,
        fontWeight: FontWeight.w700, letterSpacing: 1.2)),
      const SizedBox(height: 12),
      for (final (q, a) in items) _PaywallFaqItem(question: q, answer: a),
    ]);
  }
}

class _PaywallFaqItem extends StatefulWidget {
  final String question, answer;
  const _PaywallFaqItem({required this.question, required this.answer});
  @override State<_PaywallFaqItem> createState() => _PaywallFaqItemState();
}

class _PaywallFaqItemState extends State<_PaywallFaqItem> {
  bool _open = false;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button:   true,
      expanded: _open,
      child: GestureDetector(
        onTap: () {
          HapticFeedback.selectionClick();
          setState(() => _open = !_open);
        },
        child: Container(
          margin: const EdgeInsets.only(bottom: 8),
          decoration: BoxDecoration(
            color: Colors.white.withValues(alpha: 0.04),
            borderRadius: BorderRadius.circular(12),
            border: Border.all(color: Colors.white.withValues(alpha: 0.08))),
          child: AnimatedSize(
            duration: const Duration(milliseconds: 220),
            curve: Curves.easeOutCubic,
            alignment: Alignment.topCenter,
            child: Column(children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(14, 13, 12, 13),
                child: Row(children: [
                  Expanded(child: Text(widget.question, style: const TextStyle(
                    color: Colors.white70, fontSize: 13,
                    fontWeight: FontWeight.w600, height: 1.3))),
                  const SizedBox(width: 8),
                  Icon(
                    _open ? Icons.expand_less_rounded : Icons.expand_more_rounded,
                    color: Colors.white38, size: 20),
                ]),
              ),
              if (_open) Container(
                width: double.infinity,
                padding: const EdgeInsets.fromLTRB(14, 0, 14, 13),
                child: Text(widget.answer, style: const TextStyle(
                  color: Colors.white54, fontSize: 12, height: 1.55)),
              ),
            ]),
          ),
        ),
      ),
    );
  }
}

class _DurationToggle extends StatelessWidget {
  final String duration;
  final int moisOfferts;
  final ValueChanged<String> onChanged;
  const _DurationToggle({required this.duration, required this.moisOfferts, required this.onChanged});

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.all(4),
    decoration: BoxDecoration(
      color: Colors.white.withValues(alpha: 0.05),
      borderRadius: BorderRadius.circular(14),
      border: Border.all(color: Colors.white12, width: 0.5)),
    child: Row(children: [
      _DurationTab(label: tr(context, "Mensuel"), selected: duration == 'mensuel',
        onTap: () => onChanged('mensuel')),
      _DurationTab(
        label: switch (libelleMoisOfferts(moisOfferts)) {
          final o? => '${tr(context, "Annuel")} · $o', null => tr(context, "Annuel") },
        selected: duration == 'annuel',
        onTap: () => onChanged('annuel')),
    ]),
  );
}

class _DurationTab extends StatelessWidget {
  final String label; final bool selected; final VoidCallback onTap;
  const _DurationTab({required this.label, required this.selected, required this.onTap});
  @override
  Widget build(BuildContext context) => Expanded(
    child: GestureDetector(
      onTap: () { HapticFeedback.selectionClick(); onTap(); },
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 200),
        padding: const EdgeInsets.symmetric(vertical: 12),
        decoration: BoxDecoration(
          color: selected ? const Color(0xFFF59E0B) : Colors.transparent,
          borderRadius: BorderRadius.circular(10),
          boxShadow: selected ? [BoxShadow(
            color: const Color(0xFFF59E0B).withValues(alpha: 0.3),
            blurRadius: 8, offset: const Offset(0, 3))] : null),
        child: Text(label, textAlign: TextAlign.center, style: TextStyle(
          color: selected ? Colors.white : Colors.white54,
          fontSize: 13, fontWeight: selected ? FontWeight.w700 : FontWeight.w500)),
      ),
    ),
  );
}

// ─── CARTE MÉTHODE DE PAIEMENT (direct ou code promo) ─────────────────────────
class _MethodCard extends StatelessWidget {
  final String title, subtitle;
  final num price;
  final String period;
  final String? badge;
  final Color color;
  final bool isSelected;
  final VoidCallback onTap;
  const _MethodCard({
    required this.title, required this.subtitle, required this.price,
    required this.period, this.badge, required this.color,
    required this.isSelected, required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: () { HapticFeedback.selectionClick(); onTap(); },
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 200),
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(
          color: isSelected ? color.withValues(alpha: 0.08) : Colors.white.withValues(alpha: 0.05),
          borderRadius: BorderRadius.circular(16),
          border: Border.all(
            color: isSelected ? color : Colors.white12,
            width: isSelected ? 2 : 0.5),
          boxShadow: isSelected ? [BoxShadow(
            color: color.withValues(alpha: 0.15),
            blurRadius: 16, offset: const Offset(0, 4))] : null),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              // `Wrap` : à 180 %, le titre et son badge ne tiennent plus sur
              // une ligne (141 px de trop) ; le badge passe dessous.
              Wrap(spacing: 10, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
                Text(title, style: const TextStyle(
                  color: Colors.white, fontSize: 17, fontWeight: FontWeight.w700)),
                if (badge != null) ...[
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                    decoration: BoxDecoration(
                      color: color,
                      borderRadius: BorderRadius.circular(6)),
                    child: Text(badge!, style: const TextStyle(
                      color: Colors.white, fontSize: 11, fontWeight: FontWeight.w700, letterSpacing: 0.8))),
                ],
              ]),
              const SizedBox(height: 4),
              Text(subtitle, style: const TextStyle(color: Colors.white54, fontSize: 12)),
            ])),
            Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
              Text(montantDollars(price), style: TextStyle(
                color: color, fontSize: 22, fontWeight: FontWeight.w700)),
              Text(period, style: const TextStyle(color: Colors.white38, fontSize: 11)),
            ]),
          ]),
          const SizedBox(height: 10),
          Divider(color: Colors.white.withValues(alpha: 0.06), height: 1),
          const SizedBox(height: 10),
          Row(children: [
            AnimatedContainer(
              duration: const Duration(milliseconds: 200),
              width: 20, height: 20,
              decoration: BoxDecoration(
                color: isSelected ? color : Colors.transparent,
                shape: BoxShape.circle,
                border: Border.all(
                  color: isSelected ? color : Colors.white24,
                  width: 1.5)),
              child: isSelected
                ? const Icon(Icons.check_rounded, color: Colors.white, size: 13)
                : null),
            const SizedBox(width: 10),
            Expanded(child: Text(
              isSelected ? tr(context, "Sélectionné") : tr(context, "Appuyer pour sélectionner"),
              style: const TextStyle(color: Colors.white54, fontSize: 11))),
          ]),
        ]),
      ),
    );
  }
}

// ─── TESTIMONIAL CAROUSEL ─────────────────────────────────────────────────────
// ─── CTA PAYWALL ──────────────────────────────────────────────────────────────
class _PaywallCTA extends StatelessWidget {
  final String duration;
  final String method;
  final VoidCallback onTap;
  const _PaywallCTA({required this.duration, required this.method, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final isCode   = method == 'code';
    final isAnnuel = duration == 'annuel';
    final color    = isCode ? const Color(0xFF7C3AED) : const Color(0xFFF59E0B);
    final label    = isCode
      ? tr(context, "Continuer avec le code ({arg0})", [isAnnuel ? tr(context, "annuel") : tr(context, "mensuel")])
      : (isAnnuel ? tr(context, "Passer à l'annuel") : tr(context, "Passer au mensuel"));
    return GestureDetector(
      onTap: () { HapticFeedback.mediumImpact(); onTap(); },
      child: Container(
        constraints: const BoxConstraints(minHeight: 58, minWidth: double.infinity),
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
        decoration: BoxDecoration(
          gradient: LinearGradient(
            colors: isCode
              ? [const Color(0xFF4C1D95), const Color(0xFF7C3AED)]
              : [const Color(0xFFB45309), const Color(0xFFF59E0B)],
            begin: Alignment.centerLeft, end: Alignment.centerRight),
          borderRadius: BorderRadius.circular(18),
          boxShadow: [BoxShadow(
            color: color.withValues(alpha: 0.4),
            blurRadius: 20, offset: const Offset(0, 6))]),
        child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
          Flexible(child: Text(
            label,
            textAlign: TextAlign.center,
            style: const TextStyle(
              color: Colors.white, fontSize: 16, fontWeight: FontWeight.w700))),
          const SizedBox(width: 8),
          const Icon(Icons.arrow_forward_rounded, color: Colors.white, size: 20),
        ]),
      ),
    ).animate(onPlay: (c) { if (!context.animationsReduites) c.repeat(reverse: true); })
      .shimmer(duration: 2200.ms, color: Colors.white10, delay: 1200.ms);
  }
}

// ─── FOND GEOMETRIQUE ─────────────────────────────────────────────────────────
class _StadiumBgPainter extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    final bgPaint = Paint()
      ..shader = const LinearGradient(
        colors: [Color(0xFF0A0E1A), Color(0xFF111827), Color(0xFF0D1117)],
        begin: Alignment.topCenter, end: Alignment.bottomCenter,
      ).createShader(Rect.fromLTWH(0, 0, size.width, size.height));
    canvas.drawRect(Rect.fromLTWH(0, 0, size.width, size.height), bgPaint);

    final glowOrange = Paint()
      ..shader = RadialGradient(colors: [
        const Color(0xFFF59E0B).withValues(alpha: 0.18), Colors.transparent,
      ]).createShader(Rect.fromCircle(
        center: Offset(size.width * 0.1, size.height * 0.08), radius: size.width * 0.55));
    canvas.drawCircle(Offset(size.width * 0.1, size.height * 0.08), size.width * 0.55, glowOrange);

    final glowPurple = Paint()
      ..shader = RadialGradient(colors: [
        const Color(0xFF7C3AED).withValues(alpha: 0.12), Colors.transparent,
      ]).createShader(Rect.fromCircle(
        center: Offset(size.width * 0.9, size.height * 0.3), radius: size.width * 0.5));
    canvas.drawCircle(Offset(size.width * 0.9, size.height * 0.3), size.width * 0.5, glowPurple);

    final linePaint = Paint()
      ..color = Colors.white.withValues(alpha: 0.025)
      ..strokeWidth = 1
      ..style = PaintingStyle.stroke;
    canvas.drawArc(
      Rect.fromCenter(
        center: Offset(size.width * 0.5, size.height * 0.12),
        width: size.width * 1.4, height: size.width * 0.8),
      0, 3.14, false, linePaint);
    for (int i = 1; i <= 4; i++) {
      canvas.drawLine(
        Offset(size.width * i / 5, 0),
        Offset(size.width * i / 5, size.height * 0.25), linePaint);
    }
  }

  @override bool shouldRepaint(_) => false;
}
