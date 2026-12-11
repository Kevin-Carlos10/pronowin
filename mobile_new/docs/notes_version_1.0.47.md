# Version 1.0.47 (63) — les combinés de l'équipe, avec le code coupon

Préparée le 11 décembre 2026, après la 1.0.46 (62).

## Les combinés

- **Un onglet « Combinés » dans Pronos**, à côté de Pronos, Pour Toi et
  Suivis. On y trouve les combinés publiés par l'équipe : à jouer, en cours,
  puis terminés (30 derniers jours). Chaque combiné montre ses sélections,
  la cote de chacune, la cote totale et son état. Toucher un match ouvre sa
  fiche.
- **Le code coupon 1xBet** se copie d'un geste, pour charger tout le combiné
  chez le partenaire. Il est réservé aux abonnés Premium : les autres voient
  les sélections et la cote, avec un bouton « Débloquer ». Le serveur
  n'envoie le code qu'aux abonnés.
- Une sélection tirée d'un pronostic VIP reste cachée aux gratuits, comme le
  pronostic lui-même, et la cote totale avec elle.
- **Sur l'accueil, la carte « Combiné du jour »** présente le prochain
  combiné à jouer et mène à l'onglet. La notification d'un nouveau combiné y
  mène aussi.
- Sur iPhone, la section est présente mais sans les cotes, comme ailleurs
  dans l'application.

## Déjà en ligne côté serveur

- Les combinés, la nouvelle table et la migration (déployés le 11 décembre,
  révision 977f651).
- Dans le panneau : le menu « Combinés » — publier un combiné (pronostics
  PronoWin et sélections libres, code coupon, annonce par notification),
  corriger son texte ou son code avant le premier coup d'envoi, le retirer
  jusque-là, régler à la main les sélections libres.

## À faire à la publication

- **Serveur** : rien. Il est déjà sur 977f651.
- **APK direct** : publier la 1.0.47.
- **Google Play** : importer l'AAB 1.0.47.
- **App Store** : un build iOS se lance à la main sur Codemagic. Il ne faut
  pas le soumettre tel quel : il est construit avec le volet pari
  (`SANS_PARI_IOS: "false"`).
- Attendre que la 1.0.47 soit installée avant d'annoncer un combiné par
  notification : les versions précédentes ouvrent Pronos sans l'onglet.
