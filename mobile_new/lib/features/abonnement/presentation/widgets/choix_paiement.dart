import 'package:country_picker/country_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:pronowin/l10n/app_strings.dart';

import '../../../../core/theme/app_theme.dart';
import '../../../../shared/utils/montant.dart';
import '../../../../shared/widgets/country_pill_selector.dart';
import '../../../../shared/widgets/pw_button.dart';
import '../../data/moyens_paiement.dart';

/// Choisir son pays, son numéro et son opérateur avant de payer.
///
/// Tout le monde arrivait sur la même page GeniusPay, sans savoir ce qui
/// marche dans son pays : la plupart des membres repartaient sans rien
/// choisir (26 décembre 2026). L'écran ne montre que les opérateurs que le
/// serveur sait ouvrir pour ce pays ; ailleurs, il le dit tout de suite.
class ChoixPaiement extends StatefulWidget {
  final int montant;

  /// `null` : liste illisible. Le bouton mène alors à la page GeniusPay.
  final List<PaysPaiement>? pays;

  /// La liste n'est pas encore arrivée.
  final bool chargement;

  /// Le numéro du compte, proposé d'avance.
  final String? telephoneCompte;
  final bool occupe;

  /// Appelé avec `null` quand la liste est illisible.
  final ValueChanged<DemandePaiement?> onPayer;

  const ChoixPaiement({
    super.key,
    required this.montant,
    required this.pays,
    required this.chargement,
    required this.telephoneCompte,
    required this.occupe,
    required this.onPayer,
  });

  @override
  State<ChoixPaiement> createState() => _ChoixPaiementState();
}

class _ChoixPaiementState extends State<ChoixPaiement> {
  late Country _pays;

  /// Le pays et le numéro du compte, sans l'indicatif.
  Country? _paysCompte;
  String _numeroCompte = '';
  final _numero = TextEditingController();
  String? _code;
  String? _erreur;

  @override
  void initState() {
    super.initState();
    final chiffres = (widget.telephoneCompte ?? '').replaceAll(RegExp(r'\D'), '');
    final duCompte = _paysCompte = paysDuNumero(chiffres);
    if (duCompte != null) _numeroCompte = chiffres.substring(duCompte.phoneCode.length);
    _pays = duCompte ?? deviceDefaultCountry();
    _numero.text = _numeroCompte;
  }

  /// Un numéro ne suit pas son propriétaire d'un pays à l'autre : on repart
  /// d'un champ vide, ou du numéro du compte en revenant dans son pays.
  void _changerPays(Country c) {
    if (c.countryCode == _pays.countryCode) return;
    setState(() { _pays = c; _code = null; _erreur = null; });
    _numero.text = c.countryCode == _paysCompte?.countryCode ? _numeroCompte : '';
  }

  @override
  void dispose() {
    _numero.dispose();
    super.dispose();
  }

  PaysPaiement? get _propose {
    for (final p in widget.pays ?? const <PaysPaiement>[]) {
      if (p.pays == _pays.countryCode) return p;
    }
    return null;
  }

  /// L'opérateur retenu. Un seul dans ce pays : rien à demander.
  MoyenPaiement? get _moyen {
    final moyens = _propose?.moyens ?? const <MoyenPaiement>[];
    if (moyens.length == 1) return moyens.first;
    for (final m in moyens) {
      if (m.code == _code) return m;
    }
    return null;
  }

  String get _nomPays =>
      CountryLocalizations.of(context)?.countryName(countryCode: _pays.countryCode) ?? _pays.name;

  bool _numeroValable(PaysPaiement p) => p.longueurs.isEmpty
      ? _numero.text.length >= 7
      : p.longueurs.contains(_numero.text.length);

  void _payer() {
    if (widget.pays == null) return widget.onPayer(null);
    final p = _propose;
    if (p != null && !_numeroValable(p)) {
      setState(() => _erreur = p.longueurs.isEmpty
          ? tr(context, "Vérifie ton numéro.")
          : tr(context, "Un numéro de ce pays compte {arg0} chiffres, sans l'indicatif.",
              [p.longueurs.join(tr(context, " ou "))]));
      return;
    }
    FocusScope.of(context).unfocus();
    widget.onPayer(DemandePaiement(
      pays: _pays.countryCode,
      telephone: _numero.text.length >= 7 ? '+${_pays.phoneCode}${_numero.text}' : null,
      moyen: _moyen,
    ));
  }

  @override
  Widget build(BuildContext context) {
    final propose = _propose;
    final moyen = _moyen;
    final aChoisir = propose != null && moyen == null;
    return Container(
      key: const Key('choix-paiement'),
      padding: const EdgeInsets.all(18),
      decoration: BoxDecoration(
        color: context.cl.surface,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: AppColors.primary.withValues(alpha: 0.35)),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          const Icon(Icons.bolt_rounded, color: AppColors.primary, size: 20),
          const SizedBox(width: 8),
          Expanded(child: Text(tr(context, "Paiement Mobile Money, activation immédiate"),
            style: TextStyle(color: context.cl.textP, fontSize: 15, fontWeight: FontWeight.w700))),
        ]),
        const SizedBox(height: 6),
        Text(tr(context, "Tu paies chez notre prestataire GeniusPay, et ton Premium s'active dès la confirmation."),
          style: TextStyle(color: context.cl.textS, fontSize: 13, height: 1.4)),
        if (widget.chargement) ...[
          const SizedBox(height: 22),
          const Center(child: SizedBox(width: 22, height: 22,
            child: CircularProgressIndicator(strokeWidth: 2))),
          const SizedBox(height: 22),
        ] else ...[
          if (widget.pays != null) ...[
            const SizedBox(height: 18),
            _titre(context, tr(context, "Le numéro qui paie")),
            Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              CountryPillSelector(
                country: _pays,
                onSelect: _changerPays,
              ),
              const SizedBox(width: 10),
              Expanded(child: TextField(
                key: const Key('numero-qui-paie'),
                controller: _numero,
                keyboardType: TextInputType.phone,
                inputFormatters: [
                  FilteringTextInputFormatter.digitsOnly,
                  LengthLimitingTextInputFormatter(12),
                ],
                style: Theme.of(context).textTheme.bodyLarge,
                onChanged: (_) { if (_erreur != null) setState(() => _erreur = null); },
                decoration: InputDecoration(hintText: _pays.example),
              )),
            ]),
            if (_erreur != null) Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text(_erreur!, key: const Key('erreur-numero'),
                style: TextStyle(color: context.cl.error, fontSize: 13, height: 1.35)),
            ),
            const SizedBox(height: 18),
            if (propose != null) ...[
              _titre(context, tr(context, "Ton opérateur")),
              for (final m in propose.moyens) Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: _Operateur(
                  moyen: m,
                  choisi: moyen?.code == m.code,
                  onTap: () => setState(() => _code = m.code),
                ),
              ),
            ] else
              _PasDOperateur(pays: _nomPays),
          ],
          const SizedBox(height: 10),
          PwButton(
            key: const Key('payer-geniuspay'),
            label: aChoisir
                ? tr(context, "Choisis ton opérateur")
                : widget.pays != null && propose == null
                    ? tr(context, "Voir la page de paiement")
                    : tr(context, "Payer {arg0} FCFA", [montantExact(widget.montant)]),
            icon: Icons.lock_rounded,
            isLoading: widget.occupe,
            onPressed: widget.occupe || aChoisir ? null : _payer,
          ),
        ],
      ]),
    );
  }

  Widget _titre(BuildContext context, String texte) => Padding(
    padding: const EdgeInsets.only(bottom: 8),
    child: Text(texte, style: TextStyle(
      color: context.cl.textS, fontSize: 13, fontWeight: FontWeight.w600)),
  );
}

/// Une ligne à toucher. Pas de logo : une pastille à l'initiale suffit à
/// reconnaître l'opérateur, sans reprendre sa marque.
class _Operateur extends StatelessWidget {
  final MoyenPaiement moyen;
  final bool choisi;
  final VoidCallback onTap;
  const _Operateur({required this.moyen, required this.choisi, required this.onTap});

  @override
  Widget build(BuildContext context) => Semantics(
    button: true, selected: choisi, inMutuallyExclusiveGroup: true,
    label: moyen.nom, excludeSemantics: true, onTap: onTap,
    child: Material(
      color: choisi ? AppColors.primary.withValues(alpha: 0.10) : context.cl.surfaceD,
      borderRadius: BorderRadius.circular(12),
      child: InkWell(
        key: Key('operateur-${moyen.code}'),
        borderRadius: BorderRadius.circular(12),
        onTap: onTap,
        child: Container(
          constraints: const BoxConstraints(minHeight: 52),
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(12),
            border: Border.all(
              color: choisi ? AppColors.primary : context.cl.borderSoft,
              width: choisi ? 1.5 : 0.5),
          ),
          child: Row(children: [
            Container(
              width: 32, height: 32, alignment: Alignment.center,
              decoration: BoxDecoration(
                color: AppColors.primary.withValues(alpha: 0.14), shape: BoxShape.circle),
              child: Text(moyen.nom.characters.first,
                textScaler: TextScaler.noScaling,
                style: TextStyle(color: context.cl.accent, fontSize: 15, fontWeight: FontWeight.w800)),
            ),
            const SizedBox(width: 12),
            Expanded(child: Text(moyen.nom, style: TextStyle(
              color: context.cl.textP, fontSize: 15, fontWeight: FontWeight.w600))),
            Icon(choisi ? Icons.check_circle_rounded : Icons.circle_outlined,
              size: 22, color: choisi ? context.cl.accent : context.cl.textM),
          ]),
        ),
      ),
    ),
  );
}

/// Aucun opérateur proposé dans ce pays : dit avant de payer, pas après.
class _PasDOperateur extends StatelessWidget {
  final String pays;
  const _PasDOperateur({required this.pays});

  @override
  Widget build(BuildContext context) => Container(
    key: const Key('pas-d-operateur'),
    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
    decoration: BoxDecoration(
      color: context.cl.warning.withValues(alpha: 0.10),
      borderRadius: BorderRadius.circular(12),
      border: Border.all(color: context.cl.warning.withValues(alpha: 0.35)),
    ),
    child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Icon(Icons.info_outline_rounded, color: context.cl.warning, size: 18),
      const SizedBox(width: 10),
      Expanded(child: Text(
        tr(context, "Pas encore de Mobile Money direct pour ce pays : {arg0}. La page de GeniusPay te dira si un autre moyen est accepté.", [pays]),
        style: TextStyle(color: context.cl.textP, fontSize: 13, height: 1.4))),
    ]),
  );
}
