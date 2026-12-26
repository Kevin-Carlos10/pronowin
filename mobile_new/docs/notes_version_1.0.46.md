# Version 1.0.46 (62) — le 2Up, gagné pendant le match

Préparée le 8 décembre 2026, après la 1.0.45 (61).

## Le marché 2Up

- **Un nouveau marché de pronostic** : « 2Up (2 buts d'avance) ». Le
  pronostic est gagné dès que l'équipe choisie compte deux buts d'avance,
  même si elle se fait rejoindre ensuite. Sinon, il se règle sur le
  résultat final.
- L'application connaît son nom en français et en anglais.
- **Il est réglé pendant le match**, sans attendre le coup de sifflet final.
  Il faut pour cela que l'avance de deux buts tienne 3 minutes : un but
  annulé par la VAR ne règle rien. Les mises enregistrées dans la bankroll
  sont créditées à ce moment-là.

## L'accueil

- **Le verdict d'un pronostic s'affiche dès qu'il est connu**. Un 2Up gagné
  pendant le match apparaît « Gagné » sur la carte de l'accueil. Avant, la
  carte attendait la fin du match, alors que la fiche du match disait déjà
  « Pronostic gagnant ».

## Déjà en ligne côté serveur

- Le règlement du 2Up pendant le match, et l'annonce « gagné avant la fin du
  match » (déployés le 8 décembre).
- Dans le panneau : le marché 2Up, dans « Autres marchés 1xBet (cote à
  saisir) ». API-Football ne fournit pas ce marché : l'admin recopie la cote
  de 1xBet.
- Dans le panneau : l'alerte « Données football refusées » de la santé du
  système (déployée le 7 décembre).

## iPhone

- La compilation est rétablie : Xcode est fixé à 26.6. Les dépendances visent
  désormais iOS 15, la version minimale qu'exigera Xcode 27. Apple imposera
  Xcode 27 à partir d'avril 2027.

## À faire à la publication

- **Serveur** : rien. Il est déjà sur e0e8c17, sans nouvelle migration.
- **APK direct** : publier la 1.0.46.
- **Google Play** : importer l'AAB 1.0.46.
- **App Store** : un build iOS se lance à la main sur Codemagic. Il ne faut
  pas le soumettre tel quel : il est construit avec le volet pari
  (`SANS_PARI_IOS: "false"`).
