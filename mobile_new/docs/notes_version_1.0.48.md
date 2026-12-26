# Version 1.0.48 (65) — payer plus simplement, et un premier lancement plus court

Préparée le 26 décembre 2026, après la 1.0.47 (64).

## Le paiement

- **Le pays et l'opérateur se choisissent dans l'application**, avec le
  numéro du compte déjà rempli. L'abonné arrive directement chez son
  opérateur, sans passer par la page GeniusPay.
- Pays sans opérateur : l'application le dit avant qu'il paie.
- Opérateur refusé par GeniusPay : l'application prévient et ouvre la page
  GeniusPay habituelle.
- **« Reprendre le paiement »** rouvre un paiement laissé en plan, pendant
  24 heures, sans en créer un second.
- Rien de tout cela sur iPhone : l'achat y passe par Apple.

## Le premier lancement

- Trois écrans au lieu de six : bienvenue, choix des équipes, alertes. Les
  équipes choisies sans compte sont gardées et rattachées au compte à sa
  création.
- L'accueil montre en tête les prochains matchs de ces équipes.

## Les pronostics

- Un jour sans pronostic montre le prochain pronostic et les prochains
  matchs, au lieu d'un écran vide.
- Les onglets Combinés et Montante sont masqués quand rien n'y a été publié
  depuis 7 jours.

## Les notifications

- **Android 13 et plus : l'application demande de nouveau l'autorisation.**
  Elle ne la demandait plus depuis le 8 novembre.
- Ligues suivies : seuls les scores finaux sont annoncés, regroupés.

## Le compte

- Changer d'adresse e-mail demande le code reçu à la nouvelle adresse.

## À faire à la publication

- **Serveur** : déployer d'abord le choix de l'opérateur (aucune migration).
  Sans lui, l'application garde l'ancien bouton « Payer ».
- **Essayer un vrai paiement au Burkina** (Orange, puis Moov) : GeniusPay ne
  les annonce que dans sa documentation. Vérifier que l'opérateur s'ouvre.
- **Google Play** : importer l'AAB 1.0.48.
- **APK direct** : publier la 1.0.48.
- **App Store** : un build iOS se lance à la main sur Codemagic. Ne pas le
  soumettre tel quel : il est construit avec le volet pari
  (`SANS_PARI_IOS: "false"`).
