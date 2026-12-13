# Version 1.0.47 (64) — les combinés et la montante de l'équipe, avec le code coupon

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

## La montante

- **Un onglet « Montante » dans Pronos**. Une montante part d'une mise de
  départ vers un objectif (par exemple 1 000 FCFA vers 50 000 FCFA). Chaque
  palier est un combiné de l'équipe, avec son code coupon, qui rejoue tout le
  capital : un palier gagné le multiplie par sa cote, un palier perdu arrête
  la montante, l'objectif atteint la termine.
- On y suit la progression (capital et objectif), le palier en jeu avec sa
  mise et son gain possible, puis les paliers joués.
- Le code coupon du palier est réservé aux abonnés Premium, comme pour les
  combinés.
- **Sur l'accueil, une carte** présente la montante en cours et mène à
  l'onglet. La notification d'un nouveau palier y mène aussi.
- Sur iPhone, ni cote ni montant : la progression se lit en pourcentage de
  l'objectif.

## Déjà en ligne côté serveur

- Les combinés, la nouvelle table et la migration (déployés le 11 décembre,
  révision 977f651).
- Dans le panneau : le menu « Combinés » — publier un combiné (pronostics
  PronoWin et sélections libres, code coupon, annonce par notification),
  corriger son texte ou son code avant le premier coup d'envoi, le retirer
  jusque-là, régler à la main les sélections libres.

## À faire à la publication

- **Serveur** : déployer la montante (nouvelle table `montantes`, migration
  20261213090000) avant de publier l'application.
- **APK direct** : publier la 1.0.47.
- **Google Play** : importer l'AAB 1.0.47.
- **App Store** : un build iOS se lance à la main sur Codemagic. Il ne faut
  pas le soumettre tel quel : il est construit avec le volet pari
  (`SANS_PARI_IOS: "false"`).
- Attendre que la 1.0.47 soit installée avant d'annoncer un combiné ou un
  palier par notification : les versions précédentes ouvrent Pronos sans
  l'onglet.
