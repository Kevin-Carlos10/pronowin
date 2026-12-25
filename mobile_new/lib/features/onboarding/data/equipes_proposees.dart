import '../../../core/utils/noms_equipes.dart';
import '../../../shared/providers/favoris_provider.dart';

/// Les équipes proposées au premier lancement (25 décembre 2026), par leur
/// identifiant API-Football, relevé dans les matchs du serveur. Toute autre
/// équipe se trouve par la recherche, juste au-dessus.
const _equipes = <(int, String, String)>[
  (1502, 'Burkina Faso', 'Africa Cup of Nations'),
  (541, 'Real Madrid', 'La Liga'),
  (529, 'Barcelona', 'La Liga'),
  (85, 'Paris Saint Germain', 'Ligue 1'),
  (50, 'Manchester City', 'Premier League'),
  (42, 'Arsenal', 'Premier League'),
  (40, 'Liverpool', 'Premier League'),
  (49, 'Chelsea', 'Premier League'),
  (33, 'Manchester United', 'Premier League'),
  (157, 'Bayern München', 'Bundesliga'),
  (81, 'Marseille', 'Ligue 1'),
  (505, 'Inter', 'Serie A'),
  (489, 'AC Milan', 'Serie A'),
  (496, 'Juventus', 'Serie A'),
  (165, 'Borussia Dortmund', 'Bundesliga'),
  (1501, 'Ivory Coast', 'Africa Cup of Nations'),
  (13, 'Senegal', 'Africa Cup of Nations'),
  (31, 'Morocco', 'Africa Cup of Nations'),
];

List<EquipeSuivie> equipesProposees() => [
  for (final (id, nom, competition) in _equipes)
    EquipeSuivie(id: id, nom: nomEquipe(nom), competition: competition,
      logo: 'https://media.api-sports.io/football/teams/$id.png'),
];
