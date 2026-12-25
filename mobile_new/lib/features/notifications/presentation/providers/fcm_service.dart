import 'dart:convert';

import 'package:pronowin/l10n/app_strings.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../../core/network/dio_client.dart';
import '../../../../core/router/navigation_keys.dart';
import '../../../auth/presentation/providers/auth_provider.dart';
import 'notification_service.dart';
import '../../../../core/services/analyse_usage.dart';

// ─── Handler background (top-level obligatoire) ───────────────────────────────
@pragma('vm:entry-point')
Future<void> firebaseMessagingBackgroundHandler(RemoteMessage message) async {
  debugPrint('[FCM Background] ${message.notification?.title}');
}

class FCMService {

  static final _fcm   = FirebaseMessaging.instance;
  static final _local = FlutterLocalNotificationsPlugin();

  /// Deep link en attente (app était tuée → on navigue après init du router)
  static String? _pendingDeepLink;

  // Canal Android haute priorité
  static const _channel = AndroidNotificationChannel(
    'pronowin_high',
    'PronoWin Notifications',
    description: 'Notifications PronoWin importantes',
    importance:  Importance.high,
    playSound:   true,
    enableVibration: true,
  );

  /// Appeler une seule fois au démarrage de l'app
  static Future<void> init({required WidgetRef ref}) async {

    // 1. L'autorisation : lue, plus demandée au démarrage (8 novembre 2026).
    //
    // La fenêtre du téléphone s'ouvrait au premier lancement, avant que la
    // personne sache à quoi serviraient ces notifications. Un refus à ce
    // moment-là est définitif : plus jamais d'alerte de but. Comme Sofascore
    // (« Être notifié »), la question vient maintenant avec son explication,
    // au moment où elle a un sens — suivre un match, activer une alerte
    // (demande_notifications.dart).
    //
    // Et l'initialisation continue sans elle (25 décembre 2026) : sur Android
    // 13 et plus, un téléphone à qui rien n'a encore été demandé répond
    // « refusé ». S'arrêter là laissait l'application sourde jusqu'au
    // prochain démarrage quand la personne acceptait ensuite.

    // Sur iPhone, une notification reçue app ouverte n'est affichée par iOS
    // que si on le lui demande. Sans ces options, rien ne s'affichait : la
    // copie locale d'Android dépend là-bas d'un délégué que l'app ne déclare
    // pas.
    if (defaultTargetPlatform == TargetPlatform.iOS) {
      await _fcm.setForegroundNotificationPresentationOptions(alert: true, badge: true, sound: true);
    }

    // 2. Configurer les notifications locales (foreground)
    const initSettings = InitializationSettings(
      // `@mipmap/ic_launcher` etait le logo Flutter par defaut, jamais
      // remplace : l'application utilise `launcher_icon`. Et une icone de
      // notification doit etre monochrome — Android n'en garde que l'alpha.
      android: AndroidInitializationSettings('@drawable/ic_notification'),
      iOS:     DarwinInitializationSettings(
        // Pas de question ici non plus : voir l'étape 1.
        requestAlertPermission: false,
        requestBadgePermission: false,
        requestSoundPermission: false,
      ),
    );

    await _local.initialize(
      initSettings,
      onDidReceiveNotificationResponse: (details) {
        // Tap sur une notification locale (app en foreground)
        debugPrint('[FCM Local tap] payload: ${details.payload}');
        final charge = lireCharge(details.payload);
        marquerLueDepuisPush(ref.read(notificationNotifierProvider.notifier),
            {'notification_id': charge.id});
        _navigate(charge.lien);
      },
    );

    // 3. Créer le canal Android
    await _local
        .resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>()
        ?.createNotificationChannel(_channel);

    // Capturer le notifier pour les mises à jour temps réel
    final notifier = ref.read(notificationNotifierProvider.notifier);

    // 4. Notifications en foreground → afficher localement + injecter dans le state
    FirebaseMessaging.onMessage.listen((message) {
      debugPrint('[FCM Foreground] ${message.notification?.title}');
      _relireSiPremium(ref, message);
      if (copieLocale()) _showLocal(message);
      // ✅ Mise à jour temps réel du badge et de la liste
      notifier.pushIncoming(remoteMessageToNotification(message));
    });

    // 5. Tap notification (app en background → foreground)
    FirebaseMessaging.onMessageOpenedApp.listen((message) {
      _relireSiPremium(ref, message);
      final link = message.data['deep_link'] as String?;
      AnalyseUsage.notificationOuverte((message.data['type'] as String?) ?? '');
      debugPrint('[FCM Tap background→foreground] deep_link: $link');
      // Ouverte depuis l'écran du téléphone : lue. Puis la liste est relue
      // depuis l'API (la notification y est déjà) — après le marquage, sans
      // retarder l'ouverture du lien.
      marquerLueDepuisPush(notifier, message.data).whenComplete(notifier.fetch);
      _navigate(link);
    });

    // 6. App lancée depuis une notification (app était tuée)
    //    → stocker le lien et naviguer après init du router
    final initial = await _fcm.getInitialMessage();
    if (initial != null) {
      marquerLueDepuisPush(notifier, initial.data).whenComplete(notifier.fetch);
      final link = initial.data['deep_link'] as String?;
      debugPrint('[FCM App killed → opened] deep_link: $link');
      if (link != null && link.isNotEmpty) {
        // Attendre que le router soit prêt (frame suivante)
        _pendingDeepLink = link;
        WidgetsBinding.instance.addPostFrameCallback((_) {
          _flushPendingDeepLink();
        });
      }
    }

    // 7. Enregistrer le token FCM sur le backend — inutile (et rejeté par
    //    l'API) tant qu'on navigue en invité, sans compte.
    if (ref.read(effectiveLoggedInProvider)) {
      final token = await jetonFcm();
      if (token != null) {
        debugPrint('[FCM] Token: ${token.substring(0, 20)}...');
        await _registerToken(ref, token);
      }
    }

    // 8. Écouter les refreshes de token — uniquement utile pour un compte connecté
    _fcm.onTokenRefresh.listen((newToken) {
      if (!ref.read(effectiveLoggedInProvider)) return;
      debugPrint('[FCM] Token refresh');
      _registerToken(ref, newToken);
    });

    debugPrint('[FCM] ✅ Initialisé avec succès');
  }

  // ── Navigation ─────────────────────────────────────────────────────────────

  /// Naviguer vers un deep link via le context du navigator racine.
  /// « Bienvenue Premium ! », « Ton Premium expire… » : le profil est relu
  /// sans attendre, pour que l'app ne propose plus Premium à un abonné
  /// (24 octobre 2026).
  static void _relireSiPremium(WidgetRef ref, RemoteMessage message) {
    if (message.data['type'] != 'premium') return;
    ref.read(authProvider.notifier).resynchroniser(force: true);
  }

  static void _navigate(String? deepLink) {
    if (deepLink == null || deepLink.isEmpty) return;
    debugPrint('[FCM] Navigating to: $deepLink');

    final context = rootNavigatorKey.currentContext;
    if (context == null) {
      debugPrint('[FCM] Context non dispo — mise en attente');
      _pendingDeepLink = deepLink;
      return;
    }
    try {
      context.go(deepLink);
    } catch (e) {
      debugPrint('[FCM] Erreur navigation: $e');
    }
  }

  /// Appelée après init pour naviguer si un deep link était en attente.
  static void _flushPendingDeepLink() {
    final link = _pendingDeepLink;
    if (link == null) return;
    _pendingDeepLink = null;
    _navigate(link);
  }

  /// Méthode publique — appeler depuis main.dart après init du router
  /// pour consommer un éventuel deep link d'app tuée.
  static void consumePendingDeepLink() => _flushPendingDeepLink();

  // ── Notifications locales (foreground) ────────────────────────────────────

  /// Une notification reçue app ouverte est recopiée en notification locale
  /// sur Android seulement : sur iPhone, iOS l'affiche déjà (options de
  /// présentation au premier plan), et une copie ferait doublon.
  @visibleForTesting
  static bool copieLocale() => defaultTargetPlatform != TargetPlatform.iOS;

  /// Le contenu d'une notification locale : son lien, et l'identifiant de la
  /// notification enregistrée sur le serveur, pour la marquer lue quand on
  /// la touche (25 octobre 2026).
  @visibleForTesting
  static String chargeDe(Map<String, dynamic> data) =>
      jsonEncode({'deep_link': data['deep_link'], 'notification_id': data['notification_id']});

  /// Relit [chargeDe]. Une notification affichée par une version précédente
  /// ne porte que son lien.
  @visibleForTesting
  static ({String? lien, String? id}) lireCharge(String? charge) {
    if (charge == null || charge.isEmpty) return (lien: null, id: null);
    if (!charge.startsWith('{')) return (lien: charge, id: null);
    try {
      final m = jsonDecode(charge) as Map<String, dynamic>;
      return (lien: m['deep_link'] as String?, id: m['notification_id'] as String?);
    } catch (_) {
      return (lien: null, id: null);
    }
  }

  /// L'identifiant de la copie locale : celui du regroupement quand le
  /// serveur en donne un (28 novembre 2026). L'annonce d'un résultat et le
  /// message personnel du même match portent le même : au premier plan aussi,
  /// le second remplace le premier au lieu de s'empiler.
  @visibleForTesting
  static int idLocal(String? regroupement, int repli) =>
      regroupement == null || regroupement.isEmpty ? repli : regroupement.hashCode & 0x7fffffff;

  static Future<void> _showLocal(RemoteMessage message) async {
    final notif = message.notification;
    if (notif == null) return;
    final regroupement = notif.android?.tag;

    await _local.show(
      idLocal(regroupement, message.hashCode),
      notif.title,
      notif.body,
      NotificationDetails(
        android: AndroidNotificationDetails(
          _channel.id,
          _channel.name,
          channelDescription: _channel.description,
          importance:   Importance.high,
          priority:     Priority.high,
          icon:         '@mipmap/launcher_icon',
          styleInformation: BigTextStyleInformation(notif.body ?? ''),
          tag:          regroupement,
        ),
        iOS: const DarwinNotificationDetails(
          presentAlert: true,
          presentBadge: true,
          presentSound: true,
        ),
      ),
      payload: chargeDe(message.data),
    );
  }

  // ── Token backend ──────────────────────────────────────────────────────────

  static Future<void> _registerToken(WidgetRef ref, String token) async {
    try {
      await ref.read(dioProvider).post('/notifications/register-token', data: {
        'fcm_token': token,
        'language': AppStrings.current.locale.languageCode,
        // « android » était écrit en dur : chaque iPhone était enregistré
        // comme un Android.
        'platform':  plateforme(),
      });
      debugPrint('[FCM] Token enregistré sur le backend ✅');
    } catch (e) {
      debugPrint('[FCM] Erreur enregistrement token: $e');
    }
  }

  /// Le jeton de cet appareil (la déconnexion le transmet au serveur).
  static Future<String?> getToken() => jetonFcm();

  /// La plateforme annoncée au serveur avec le jeton.
  @visibleForTesting
  static String plateforme() =>
      defaultTargetPlatform == TargetPlatform.iOS ? 'ios' : 'android';

  /// Le jeton Firebase de cet appareil, ou `null` s'il n'est pas encore là.
  ///
  /// Sur iPhone, Firebase ne délivre son jeton qu'après avoir reçu celui
  /// d'Apple (APNs), qui arrive quelques instants après le lancement. Le
  /// demander avant lève `apns-token-not-set` : rien ne l'attrapait, et
  /// `init()` s'arrêtait avant d'écouter les renouvellements — le téléphone
  /// ne s'enregistrait jamais. On attend le jeton APNs quelques secondes ;
  /// s'il ne vient pas, `onTokenRefresh` livrera le jeton Firebase plus tard.
  static Future<String?> jetonFcm() async {
    try {
      if (defaultTargetPlatform == TargetPlatform.iOS) {
        final apns = await attendreValeur(_fcm.getAPNSToken);
        if (apns == null) {
          debugPrint('[FCM] Jeton APNs pas encore reçu — enregistrement au prochain renouvellement');
          return null;
        }
      }
      return await _fcm.getToken();
    } catch (e) {
      // Une notification manquée ne doit jamais interrompre le démarrage.
      debugPrint('[FCM] Jeton indisponible : $e');
      return null;
    }
  }

  /// Relit [lire] jusqu'à obtenir une valeur, au plus [tentatives] fois.
  @visibleForTesting
  static Future<String?> attendreValeur(
    Future<String?> Function() lire, {
    int tentatives = 10,
    Duration pause = const Duration(milliseconds: 500),
  }) async {
    for (var i = 0; i < tentatives; i++) {
      final valeur = await lire();
      if (valeur != null) return valeur;
      if (i < tentatives - 1) await Future<void>.delayed(pause);
    }
    return null;
  }

  /// À appeler juste après une connexion réussie (un invité vient de créer
  /// un compte / se connecter) pour rattacher le token FCM déjà obtenu.
  static Future<void> registerCurrentToken(WidgetRef ref) async {
    final token = await jetonFcm();
    if (token != null) await _registerToken(ref, token);
  }
}
