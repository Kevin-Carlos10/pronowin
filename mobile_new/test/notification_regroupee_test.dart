import 'package:flutter_test/flutter_test.dart';
import 'package:pronowin/features/notifications/presentation/providers/fcm_service.dart';

/// Les notifications d'un même regroupement se remplacent, au premier plan
/// aussi (28 novembre 2026).
///
/// Le serveur donne le même regroupement à l'annonce du résultat d'un match et
/// au message personnel de fin de match (« fin-<match> »). En arrière-plan, le
/// téléphone remplace l'une par l'autre ; au premier plan, l'application en
/// affiche elle-même une copie, qui prenait un identifiant à chaque message :
/// les deux s'empilaient.
void main() {
  test('même regroupement : même identifiant ; sans regroupement : celui du message', () {
    expect(FCMService.idLocal('fin-m1', 111), FCMService.idLocal('fin-m1', 222));
    expect(FCMService.idLocal('fin-m1', 111), isNot(FCMService.idLocal('fin-m2', 111)));
    expect(FCMService.idLocal(null, 111), 111);
    expect(FCMService.idLocal('', 222), 222);
    // Un identifiant de notification Android est un entier positif sur 32 bits.
    expect(FCMService.idLocal('fin-m1', 0), inInclusiveRange(0, 0x7fffffff));
  });
}
