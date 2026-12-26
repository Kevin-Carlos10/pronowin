import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import 'package:pronowin/l10n/app_strings.dart';

import '../../../../core/theme/app_theme.dart';
import '../../../../core/widgets/team_logo_widget.dart';
import '../../../../shared/utils/devise.dart';
import '../../../../shared/utils/montant.dart';
import '../../../pronostics/presentation/widgets/minute_direct.dart';
import '../pages/combines_pages.dart' show couleurResultat;
import '../providers/bankroll_provider.dart';

/// Les paris de la bankroll en tickets (28 novembre 2026).
///
/// Sur le modèle de l'historique des paris des opérateurs (vidéo du
/// 28 novembre) : un en-tête qui dit le type, la date et l'état — en direct,
/// en attente, gagné… —, le ou les événements, puis la cote, la mise et le
/// retour en lignes nettes. La carte d'avant tassait tout sur deux lignes, et
/// les combinés vivaient dans une section à part.

enum _Etat { direct, attente, gagne, perdu, rembourse }

_Etat _etatDe(String? result, {required bool direct}) => switch (result) {
  'WIN'  => _Etat.gagne,
  'LOSS' => _Etat.perdu,
  'PUSH' => _Etat.rembourse,
  _      => direct ? _Etat.direct : _Etat.attente,
};

Color _couleur(BuildContext context, _Etat e) => switch (e) {
  _Etat.direct    => context.cl.error,
  _Etat.attente   => context.cl.warning,
  _Etat.gagne     => context.cl.success,
  _Etat.perdu     => context.cl.error,
  _Etat.rembourse => context.cl.info,
};

String _libelle(BuildContext context, _Etat e) => switch (e) {
  _Etat.direct    => tr(context, "En direct"),
  _Etat.attente   => tr(context, "En attente"),
  _Etat.gagne     => tr(context, "Gagné"),
  _Etat.perdu     => tr(context, "Perdu"),
  _Etat.rembourse => tr(context, "Remboursé"),
};

String _signe(double v) => v > 0 ? '+' : '';

/// Type, date et état.
class _EnTete extends StatelessWidget {
  final String type;
  final DateTime date;
  final _Etat etat;
  /// En direct : la minute et la phase (28 novembre 2026), « 63' » ou « MT »
  /// à côté de « En direct ».
  final int? minute;
  final String? phase;
  const _EnTete({required this.type, required this.date, required this.etat, this.minute, this.phase});

  @override
  Widget build(BuildContext context) {
    final couleur = _couleur(context, etat);
    return Row(children: [
      Container(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
        decoration: BoxDecoration(color: context.cl.surfaceD, borderRadius: BorderRadius.circular(6)),
        child: Text(type, style: TextStyle(color: context.cl.textS, fontSize: 11, fontWeight: FontWeight.w700)),
      ),
      const SizedBox(width: 8),
      Expanded(child: Text(DateFormat('d MMM · HH:mm').format(date),
        maxLines: 1, overflow: TextOverflow.ellipsis,
        style: TextStyle(color: context.cl.textM, fontSize: 11))),
      const SizedBox(width: 8),
      Container(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
        decoration: BoxDecoration(color: couleur.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(8)),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          if (etat == _Etat.direct) ...[
            Container(width: 6, height: 6, decoration: BoxDecoration(color: couleur, shape: BoxShape.circle)),
            const SizedBox(width: 4),
          ],
          Text(
            etat == _Etat.direct && (minute != null || phase != null)
                ? '${_libelle(context, etat)} · ${libelleMinuteDirect(context, minute, phase: phase)}'
                : _libelle(context, etat),
            style: TextStyle(color: couleur, fontSize: 11, fontWeight: FontWeight.w700)),
        ]),
      ),
    ]);
  }
}

/// Une ligne « libellé … montant ».
class _Ligne extends StatelessWidget {
  final String libelle;
  final String valeur;
  final Color? couleur;
  final bool fort;
  const _Ligne(this.libelle, this.valeur, {this.couleur, this.fort = false});

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: 4),
    child: Row(children: [
      Expanded(child: Text(libelle, style: TextStyle(color: context.cl.textM, fontSize: 12))),
      const SizedBox(width: 8),
      // Calé à droite : en `Flexible`, le montant prenait la moitié de la
      // ligne et s'affichait au milieu du ticket.
      Expanded(child: Text(valeur, textAlign: TextAlign.end, maxLines: 1, overflow: TextOverflow.ellipsis,
        style: TextStyle(color: couleur ?? context.cl.textP, fontSize: 13,
          fontWeight: fort ? FontWeight.w800 : FontWeight.w600))),
    ]),
  );
}

/// La cote, dans une pastille.
class _Cote extends StatelessWidget {
  final double cote;
  const _Cote(this.cote);

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
    decoration: BoxDecoration(color: context.cl.surfaceD, borderRadius: BorderRadius.circular(8)),
    child: Text(cote.toStringAsFixed(2),
      style: TextStyle(color: context.cl.textP, fontSize: 13, fontWeight: FontWeight.w800)),
  );
}

/// Une équipe, son écusson et, pendant ou après le match, ses buts.
class _Equipe extends StatelessWidget {
  final String nom;
  final String? logo;
  final int? buts;
  const _Equipe({required this.nom, this.logo, this.buts});

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: 4),
    child: Row(children: [
      TeamLogoWidget(url: logo, size: 18),
      const SizedBox(width: 8),
      Expanded(child: Text(nom, maxLines: 1, overflow: TextOverflow.ellipsis,
        style: TextStyle(color: context.cl.textP, fontSize: 13, fontWeight: FontWeight.w600))),
      if (buts != null)
        Text('$buts', style: TextStyle(color: context.cl.textP, fontSize: 14, fontWeight: FontWeight.w800)),
    ]),
  );
}

BoxDecoration _cadre(BuildContext context, Color couleur) => BoxDecoration(
  color: context.cl.surface,
  borderRadius: BorderRadius.circular(14),
  border: Border.all(color: couleur.withValues(alpha: 0.3), width: 0.8),
);

/// Un pari simple.
class TicketPari extends StatelessWidget {
  final BankrollBet bet;
  const TicketPari({super.key, required this.bet});

  @override
  Widget build(BuildContext context) {
    final b = bet;
    final etat = _etatDe(b.result, direct: b.matchStatus == 'live');
    final couleur = _couleur(context, etat);
    final devise = nomDevise(b.currency);
    final enJeu = b.matchStatus == 'live' || b.matchStatus == 'finished';
    final net = b.resultatNet ?? b.profit;
    final h = b.couvertureEnregistree;

    return Semantics(
      button: true,
      label: tr(context, "Pari simple, {arg0} contre {arg1}, {arg2}, cote {arg3}, mise {arg4} {arg5}, {arg6}",
        [b.homeTeam, b.awayTeam, b.displayPredictionLabel, b.oddsUsed.toStringAsFixed(2),
         montantExact(b.stakedAmount), devise, _libelle(context, etat)]),
      excludeSemantics: true,
      child: GestureDetector(
        key: Key('pari-${b.id}'),
        onTap: () => context.push('/bankroll/bet/${b.id}', extra: b),
        child: Container(
          margin: const EdgeInsets.only(bottom: 10),
          padding: const EdgeInsets.all(14),
          decoration: _cadre(context, couleur),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            _EnTete(type: tr(context, "Simple"), date: b.createdAt, etat: etat, minute: b.minute, phase: b.phase),
            const SizedBox(height: 10),
            if (b.league.isNotEmpty)
              Text(b.league, maxLines: 1, overflow: TextOverflow.ellipsis,
                style: TextStyle(color: context.cl.textM, fontSize: 11)),
            _Equipe(nom: b.homeTeam, logo: b.homeTeamLogo, buts: enJeu ? b.homeScore : null),
            _Equipe(nom: b.awayTeam, logo: b.awayTeamLogo, buts: enJeu ? b.awayScore : null),
            Divider(height: 20, color: context.cl.border),
            Row(children: [
              Expanded(child: Text(b.displayPredictionLabel, maxLines: 2, overflow: TextOverflow.ellipsis,
                style: TextStyle(color: context.cl.textP, fontSize: 13, fontWeight: FontWeight.w600))),
              const SizedBox(width: 8),
              _Cote(b.oddsUsed),
            ]),
            Divider(height: 20, color: context.cl.border),
            _Ligne(tr(context, "Mise"), '${montantExact(b.stakedAmount)} $devise'),
            if (b.result == null)
              _Ligne(tr(context, "Retour potentiel"), '${montantExact(b.potentialGain)} $devise', fort: true)
            else ...[
              _Ligne(tr(context, "Versé"), '${montantExact(b.stakedAmount + (b.profit ?? 0))} $devise'),
              if (net != null)
                _Ligne(tr(context, "Résultat net"), '${_signe(net)}${montantExact(net)} $devise',
                  couleur: net >= 0 ? context.cl.success : context.cl.error, fort: true),
            ],
            // Une mise couverte se lit avec sa couverture (27 novembre 2026).
            if (h != null) ...[
              const SizedBox(height: 8),
              Text(
                tr(context, "Couverte : {arg0} sur « {arg1} »",
                  [montantExact(h.mise), h.selection(AppStrings.of(context).locale.languageCode == 'en')]),
                key: Key('pari-couverture-${b.id}'),
                maxLines: 2, overflow: TextOverflow.ellipsis,
                style: TextStyle(color: context.cl.success, fontSize: 11, fontWeight: FontWeight.w600)),
            ],
            // M1 : la question attend dans le détail du pari.
            if (b.aConfirmer) ...[
              const SizedBox(height: 6),
              Text(tr(context, "Mise à confirmer"),
                style: TextStyle(color: AppColors.primaryBouton, fontSize: 11, fontWeight: FontWeight.w700)),
            ],
          ]),
        ),
      ),
    );
  }
}

/// Un combiné.
class TicketCombine extends StatelessWidget {
  final BankrollCombine combine;
  const TicketCombine({super.key, required this.combine});

  /// Au-delà, « +N autres sélections » : le ticket reste lisible d'un coup
  /// d'œil, le détail les montre toutes.
  static const _lignesMax = 4;

  @override
  Widget build(BuildContext context) {
    final c = combine;
    final enDirect = [for (final l in c.selections) if (l.matchStatus == 'live' && l.result == null && !l.annulee) l];
    final direct = enDirect.isNotEmpty;
    // Une seule sélection en direct : sa minute ; plusieurs, « En direct ».
    final seule = enDirect.length == 1 ? enDirect.first : null;
    final etat = _etatDe(c.result, direct: direct);
    final couleur = _couleur(context, etat);
    final devise = nomDevise(c.currency);
    final n = c.selections.length;
    final terminees = n - c.restantes;
    final net = c.resultatNet;

    return Semantics(
      button: true,
      label: tr(context, "Combiné de {arg0} sélections, {arg1} terminées, cote {arg2}, mise {arg3} {arg4}, {arg5}",
        [n, terminees, c.oddsUsed.toStringAsFixed(2), montantExact(c.stakedAmount), devise, _libelle(context, etat)]),
      excludeSemantics: true,
      child: GestureDetector(
        key: Key('combine-${c.id}'),
        onTap: () => context.push('/bankroll/combine/${c.id}'),
        child: Container(
          margin: const EdgeInsets.only(bottom: 10),
          padding: const EdgeInsets.all(14),
          decoration: _cadre(context, couleur),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            _EnTete(type: tr(context, "Combiné"), date: c.createdAt, etat: etat, minute: seule?.minute, phase: seule?.phase),
            const SizedBox(height: 10),
            Row(children: [
              Expanded(child: Text(tr(context, "{arg0} sélections · {arg1} sur {arg0} terminées", [n, terminees]),
                key: Key('combine-avancement-${c.id}'),
                style: TextStyle(color: context.cl.textP, fontSize: 13, fontWeight: FontWeight.w700))),
              const SizedBox(width: 8),
              _Cote(c.oddsUsed),
            ]),
            const SizedBox(height: 6),
            for (final l in c.selections.take(_lignesMax)) _LigneSelection(ligne: l),
            if (n > _lignesMax)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text(tr(context, "+{arg0} autres sélections", [n - _lignesMax]),
                  style: TextStyle(color: context.cl.textM, fontSize: 11)),
              ),
            Divider(height: 20, color: context.cl.border),
            _Ligne(tr(context, "Mise"), '${montantExact(c.stakedAmount)} $devise'),
            if (c.result == null)
              _Ligne(tr(context, "Retour potentiel"), '${montantExact(c.potentialGain)} $devise', fort: true)
            else ...[
              _Ligne(tr(context, "Versé"), '${montantExact(c.stakedAmount + (c.profit ?? 0))} $devise'),
              if (net != null)
                _Ligne(tr(context, "Résultat net"), '${_signe(net)}${montantExact(net)} $devise',
                  couleur: net >= 0 ? context.cl.success : context.cl.error, fort: true),
            ],
            if (c.couvertureEnregistree != null) ...[
              const SizedBox(height: 8),
              Text(tr(context, "Couvert"),
                style: TextStyle(color: context.cl.success, fontSize: 11, fontWeight: FontWeight.w700)),
            ],
          ]),
        ),
      ),
    );
  }
}

/// Une sélection d'un combiné, dans son ticket : son état, la rencontre, le
/// choix et la cote.
class _LigneSelection extends StatelessWidget {
  final SelectionCombine ligne;
  const _LigneSelection({required this.ligne});

  @override
  Widget build(BuildContext context) {
    final l = ligne;
    final result = l.annulee ? 'PUSH' : l.result;
    final direct = result == null && l.matchStatus == 'live';
    final couleur = direct ? context.cl.error : couleurResultat(context, result);
    final icone = switch (result) {
      'WIN'  => Icons.check_circle_rounded,
      'LOSS' => Icons.cancel_rounded,
      'PUSH' => Icons.replay_rounded,
      _      => direct ? Icons.circle : Icons.schedule_rounded,
    };
    return Padding(
      padding: const EdgeInsets.only(top: 6),
      child: Row(children: [
        Icon(icone, size: direct ? 8 : 16, color: couleur),
        SizedBox(width: direct ? 12 : 8),
        Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(l.rencontre, maxLines: 1, overflow: TextOverflow.ellipsis,
            style: TextStyle(color: context.cl.textP, fontSize: 12, fontWeight: FontWeight.w600)),
          Text(l.selection, maxLines: 1, overflow: TextOverflow.ellipsis,
            style: TextStyle(color: context.cl.textM, fontSize: 11)),
        ])),
        const SizedBox(width: 8),
        Text(l.cote.toStringAsFixed(2),
          style: TextStyle(color: context.cl.textP, fontSize: 12, fontWeight: FontWeight.w700)),
      ]),
    );
  }
}
