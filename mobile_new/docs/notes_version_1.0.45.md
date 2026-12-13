# Version 1.0.45 (61) — les paris en tickets, le coupon à portée de main

Préparée le 28 novembre 2026, après la 1.0.44 (60).

## Les paris, comme un historique d'opérateur

- **Une seule liste en tickets** : paris simples et combinés mêlés, du plus
  récent au plus ancien. Chaque ticket affiche :
  - en tête : le type, la date et l'état ;
  - les évènements ;
  - la cote, la mise et le retour potentiel (« Versé » une fois payé), avec
    les montants alignés à droite.
- **En direct** : le ticket dit « En direct · 63' », et « MT » à la mi-temps.
- **Un filtre « Combinés »** a été ajouté à côté des autres.
- **Le bilan de la période**, en tête de la liste : nombre de paris, total
  misé et résultat net, sur 7 jours, 30 jours ou depuis le début. Quand la
  liste reçue ne remonte pas jusqu'au début de la période, le bilan le
  signale.
- **Un combiné** affiche « x sur n sélections terminées ».
  « Reprendre dans le coupon » y recopie les sélections qui restent à jouer.

## Le coupon

- Un bouton « Ajouter au coupon » est disponible sur la fiche d'un match et
  sur celle d'un pari, avant le coup d'envoi. Le coupon accepte de 2 à 10
  sélections.
- **« Coupon (N) » flotte au-dessus de la barre du bas**, sur tous les
  onglets, dès que le coupon n'est plus vide.

## Les matchs

- **La mi-temps** : « MT » s'affiche à la place d'une minute figée à 45'.
  Ce changement s'applique aux cartes, aux listes et à la fiche.
- **La bande des jours** des pronostics : la pastille du jour est centrée,
  et le nombre de matchs s'affiche dans une pastille teintée.

## Les notifications

- **Le résultat d'un match arrive une seule fois**, y compris quand on suit à
  la fois le pronostic, l'équipe et la ligue. Sur le téléphone, un nouveau
  message de fin de match remplace le précédent au lieu de s'empiler.

## Les statistiques

- **Les montants sont dans la devise de la bankroll**, avec les centimes
  quand elle en a : « Misé : 12 500 FCFA », « Gain net pour 100 FCFA
  misés ».

## Les textes

- **CGU** : un nouvel article « Suivi de bankroll, combinés et couverture ».
- **Jeu responsable** : la page indique le barème des mises (1,5 / 3 / 5 %
  du solde).

## L'alerte de couverture

- **Le seuil par défaut se règle dans le panneau** (Paramètres → Bankroll
  des utilisateurs) : 30, 50 ou 70 % du gain potentiel.
- Ce réglage concerne les abonnés qui n'ont pas choisi de seuil. Le choix de
  l'abonné reste prioritaire.
- Dans l'application, les réglages affichent le seuil appliqué, suivi de la
  mention « (par défaut) » quand l'abonné n'en a pas choisi.

## Panneau d'administration

- **Déjà en ligne depuis le 28 novembre** :
  - le menu regroupé en sections repliables, « Au quotidien » en tête ;
  - la page Bankroll, avec des tuiles par devise, et les combinés et les
    couvertures dans les tuiles, dans la fiche d'un abonné et dans l'export
    CSV.
- **Au déploiement** : le seuil par défaut de l'alerte de couverture, dans
  Paramètres.

## À faire à la publication

- **Serveur** : déployer. La migration `20261128100000_phase_match` est déjà
  appliquée. Aucune nouvelle migration.
- **APK direct** : publier la 1.0.45.
- **Google Play** : importer l'AAB 1.0.45.
- **App Store** : ne pas soumettre le build iOS de cette révision. Il est
  construit avec le volet pari (`SANS_PARI_IOS: "false"`).
