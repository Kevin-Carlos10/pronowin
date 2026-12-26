import 'dart:async';
import 'dart:math' as math;

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:pin_code_fields/pin_code_fields.dart';
import 'package:pronowin/l10n/app_strings.dart';

import '../../../../core/constants/app_constants.dart';
import '../../../../core/network/dio_client.dart';
import '../../../../core/theme/app_theme.dart';
import '../../../../shared/widgets/pw_button.dart';

/// Demande le code envoyé à la nouvelle adresse, puis la rattache au compte.
///
/// L'adresse e-mail ouvre le compte : elle ne change qu'une fois prouvée
/// (25 décembre 2026). Renvoie `true` quand le serveur a accepté le code,
/// `null` si la feuille est fermée avant — l'adresse reste alors l'ancienne.
Future<bool?> demanderCodeEmail(BuildContext context, String email) =>
    showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (_) => FeuilleCodeEmail(email: email),
    );

class FeuilleCodeEmail extends ConsumerStatefulWidget {
  final String email;
  const FeuilleCodeEmail({super.key, required this.email});

  @override
  ConsumerState<FeuilleCodeEmail> createState() => _FeuilleCodeEmailState();
}

class _FeuilleCodeEmailState extends ConsumerState<FeuilleCodeEmail> {
  final _code = TextEditingController();
  Timer? _minuteur;
  int _attente = 60;
  String _saisi = '';
  String? _erreur;
  bool _enCours = false;

  @override
  void initState() {
    super.initState();
    _compter();
  }

  @override
  void dispose() {
    _minuteur?.cancel();
    _code.dispose();
    super.dispose();
  }

  void _compter() {
    _minuteur?.cancel();
    _attente = 60;
    _minuteur = Timer.periodic(const Duration(seconds: 1), (t) {
      if (!mounted) return;
      setState(() => _attente--);
      if (_attente <= 0) t.cancel();
    });
  }

  String _message(DioException e, String repli) {
    final d = e.response?.data;
    return d is Map && d['message'] is String ? d['message'] as String : repli;
  }

  Future<void> _renvoyer() async {
    setState(() => _erreur = null);
    final repli = tr(context, "Le code n'a pas pu être envoyé. Réessaie dans un instant.");
    try {
      await ref.read(dioProvider).post(ApiEndpoints.sendEmailOtp, data: {'email': widget.email});
      if (!mounted) return;
      _code.clear();
      setState(() { _saisi = ''; _compter(); });
    } on DioException catch (e) {
      if (mounted) setState(() => _erreur = _message(e, repli));
    }
  }

  Future<void> _verifier() async {
    // Le champ valide de lui-même au sixième chiffre : un appui sur le bouton
    // au même instant ne doit pas consommer le code deux fois.
    if (_enCours || _saisi.length != 6) return;
    setState(() { _enCours = true; _erreur = null; });
    final repli = tr(context, "Le code n'a pas pu être vérifié. Réessaie dans un instant.");
    try {
      await ref.read(dioProvider).post(ApiEndpoints.linkEmail,
          data: {'email': widget.email, 'otp': _saisi});
      if (mounted) Navigator.of(context).pop(true);
    } on DioException catch (e) {
      if (mounted) setState(() => _erreur = _message(e, repli));
    } finally {
      if (mounted) setState(() => _enCours = false);
    }
  }

  @override
  Widget build(BuildContext context) => Padding(
    padding: EdgeInsets.only(bottom: MediaQuery.of(context).viewInsets.bottom),
    child: SafeArea(
      child: Container(
        margin: const EdgeInsets.fromLTRB(margeEcran, 0, margeEcran, margeEcran),
        decoration: BoxDecoration(
          color: context.cl.bg,
          borderRadius: BorderRadius.circular(22),
          border: Border.all(color: context.cl.border, width: 0.5)),
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(18, 12, 18, 12),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Container(width: 36, height: 4,
              decoration: BoxDecoration(
                color: context.cl.borderS, borderRadius: BorderRadius.circular(2))),
            const SizedBox(height: 16),
            Text(tr(context, "Confirme ta nouvelle adresse"),
              textAlign: TextAlign.center,
              style: TextStyle(color: context.cl.textP, fontSize: 17, fontWeight: FontWeight.w700)),
            const SizedBox(height: 6),
            Text.rich(
              textAlign: TextAlign.center,
              TextSpan(
                style: TextStyle(color: context.cl.textS, fontSize: 14, height: 1.45),
                children: [
                  TextSpan(text: tr(context, "Saisis le code à 6 chiffres envoyé à ")),
                  TextSpan(text: widget.email,
                    style: TextStyle(color: context.cl.textP, fontWeight: FontWeight.w600)),
                ]),
            ),
            const SizedBox(height: 16),
            LayoutBuilder(builder: (context, c) {
              final largeur = math.min(48.0, (c.maxWidth - 5 * 8) / 6);
              return PinCodeTextField(
                key: const Key('code-nouvel-email'),
                appContext: context,
                length: 6,
                controller: _code,
                autoDisposeControllers: false,
                autoFocus: true,
                onChanged: (v) => setState(() => _saisi = v),
                onCompleted: (_) => _verifier(),
                keyboardType: TextInputType.number,
                animationType: AnimationType.fade,
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                pinTheme: PinTheme(
                  shape: PinCodeFieldShape.box,
                  borderRadius: BorderRadius.circular(12),
                  fieldHeight: largeur * 1.18,
                  fieldWidth: largeur,
                  borderWidth: 1,
                  activeFillColor: context.cl.surface,
                  inactiveFillColor: context.cl.surface,
                  selectedFillColor: context.cl.surface,
                  activeColor: AppColors.primary,
                  inactiveColor: context.cl.borderS,
                  selectedColor: AppColors.primary),
                enableActiveFill: true,
                textStyle: TextStyle(
                  color: context.cl.textP, fontSize: 20, fontWeight: FontWeight.w700),
              );
            }),
            if (_erreur != null) Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: Text(_erreur!, key: const Key('erreur-code-email'),
                textAlign: TextAlign.center,
                style: TextStyle(color: context.cl.error, fontSize: 13)),
            ),
            SizedBox(
              width: double.infinity,
              child: PwButton(
                label: tr(context, "Vérifier"),
                isLoading: _enCours,
                onPressed: _saisi.length == 6 ? _verifier : null),
            ),
            const SizedBox(height: 4),
            _attente > 0
              ? Padding(
                  padding: const EdgeInsets.symmetric(vertical: 12),
                  child: Text(
                    tr(context, "Renvoyer le code dans {arg0}",
                      ['${_attente ~/ 60}:${(_attente % 60).toString().padLeft(2, '0')}']),
                    style: TextStyle(color: context.cl.textS, fontSize: 13)))
              : TextButton(
                  key: const Key('renvoyer-code-email'),
                  onPressed: _renvoyer,
                  child: Text(tr(context, "Renvoyer le code"))),
            TextButton(
              key: const Key('garder-ancien-email'),
              onPressed: () => Navigator.of(context).pop(),
              child: Text(tr(context, "Garder mon ancienne adresse"),
                textAlign: TextAlign.center,
                style: TextStyle(color: context.cl.textS, fontSize: 14))),
          ]),
        ),
      ),
    ),
  );
}
