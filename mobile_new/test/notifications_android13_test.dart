import 'dart:io';

import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:pronowin/core/services/reglages_systeme.dart';

/// Android 13 et plus : « refusé » est aussi ce que Firebase répond quand la
/// question n'a jamais été posée. L'application ne la posait donc jamais
/// (constat du 25 décembre 2026).
void main() {
  EtatNotifications etat(AuthorizationStatus s, {bool jamais = false}) =>
      ReglagesSysteme.interpreter(s, jamaisDemande: jamais);

  test('« refusé » sans question posée : à demander, pas coupées', () {
    expect(etat(AuthorizationStatus.denied, jamais: true), EtatNotifications.aDemander);
    expect(etat(AuthorizationStatus.denied), EtatNotifications.refusees);
    expect(etat(AuthorizationStatus.authorized), EtatNotifications.autorisees);
    expect(etat(AuthorizationStatus.provisional), EtatNotifications.autorisees);
    expect(etat(AuthorizationStatus.notDetermined), EtatNotifications.aDemander);
  });

  test('l\'écoute des notifications ne dépend plus de cette réponse', () {
    final fcm = File('lib/features/notifications/presentation/providers/fcm_service.dart').readAsLinesSync()
        .where((l) => !l.trimLeft().startsWith('//')).join('\n');
    expect(fcm, isNot(contains('AuthorizationStatus.denied')));
  });

  test('le côté Android répond à la question', () {
    final kt = File('android/app/src/main/kotlin/com/pronowin/app/MainActivity.kt').readAsStringSync();
    expect(kt, contains('"autorisationADemander"'));
    expect(kt, contains('VERSION_CODES.TIRAMISU'));
  });
}
