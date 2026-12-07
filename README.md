# Calculateur d'itinéraire en reconnexion avec la nature

Application web qui calcule un itinéraire **à pied** entre deux points (A → B) et propose,
en plus du chemin le plus court, un chemin qui **traverse le plus de végétation possible**
sans trop rallonger le trajet.

> État actuel : l'itinéraire **le plus rapide** et l'itinéraire **végétation** (A → B) sont calculés.
> Le mode **boucle** est en travaux et l'itinéraire **eau** n'est pas encore disponible (voir [Limites](#4-limites) et [Suite](#5-suite)).

---

## 1. Structure du projet

```
index.html              Pages : accueil + calculateur
style.css               Mise en forme
app.js                  Interface : carte, pointage, boutons, panneaux, animation
routing.js              Graphe + algorithmes d'itinéraire
geocoding.js            Recherche d'adresse → latitude / longitude
donee_emprise/
  troncons_classes.geojson     Tronçons routiers avec part de végétation (export du Colab)
  vege_haute_emprise.geojson   Polygone de végétation (affichage sur la carte)
```

Bibliothèques chargées depuis unpkg : MapLibre GL 2.1.9 (carte) et Turf 6 (calculs géographiques).
Fond de carte : tuiles OpenStreetMap.

---

## 2. Les données

### 2.1 Sources

| Donnée | Origine | Rôle |
|---|---|---|
| Routes | BD TOPO (IGN), fichier `bd_route_ems_simple_emprise.geojson` | Réseau sur lequel on marche |
| Végétation | Données issues d'images satellitaires, `vege_haute_emprise.geojson` (une seule entité qui regroupe toute la végétation) | Calcul de la part de végétation, affichage |
| Adresses | API de géocodage de la Géoplateforme (IGN), Base Adresse Nationale | Convertir une adresse en coordonnées |

### 2.2 Traitement des données (Google Colab, en amont du site)

La part de végétation est calculée **une fois, hors du site**, dans le notebook `routes_vegetation_buffer`.
Le site lit uniquement le résultat.

1. **Lecture et passage en CRS métrique** : les couches sont reprojetées en Lambert-93 (EPSG:2154), passage indispensable pour que le buffer soit en unité métrique.
2. **Nettoyage** des géométries (2D, valides, types attendus).
3. **Découpage des routes en tronçons** à chaque intersection, en conservant leur forme. Les attributs d'origine sont récupérés par jointure spatiale.
4. **Buffer de 10 m** autour de chaque tronçon : sa surface est stockée dans `aire`.
5. **Intersection buffer × végétation** : la surface de végétation de chaque tronçon est stockée dans `surface_vege` (les morceaux d'un même tronçon sont fusionnés avant la mesure, pour ne pas compter deux fois une surface).
6. **Part de végétation** : `part_vege = surface_vege / aire`. La classe vaut `vege` si `part_vege ≥ 20 %`, sinon `autre`.
7. **Export** en GeoJSON reprojeté en WGS 84 (EPSG:4326) : `troncons_classes.geojson`.

Paramètres du Colab : `BUFFER_M = 10`, `SEUIL_VEGE = 0.20`, `CAP_STYLE = "round"`.

### 2.3 Champs de `troncons_classes.geojson` utilisés par le calcul

| Champ | Signification |
|---|---|
| `longueur_m` | Longueur du tronçon (m) |
| `aire` | Surface du buffer de 10 m (m²) |
| `surface_vege` | Surface de végétation dans ce buffer (m²) |
| `part_vege` | `surface_vege / aire` |
| `classe` | `vege` ou `autre` (seuil 20 %) |

---

## 3. Les algorithmes

Tout le calcul d'itinéraire est dans `routing.js`. Il tourne **dans le navigateur**, sans serveur.

### 3.1 Construction du graphe

- Chaque tronçon devient une **arête**. Ses deux extrémités sont des **nœuds**, identifiés par leurs coordonnées
  arrondies à 6 décimales (environ 10 cm), ce qui rattache les tronçons qui se touchent.
- Le **sens de circulation est ignoré** : on marche dans les deux sens.
- Les **composantes connexes** du graphe sont calculées. Seul le plus grand réseau connexe sert à placer les points.

### 3.2 Placer un point sur le réseau

Un clic sur la carte ou une adresse devient un point GPS, qui est **accroché au nœud le plus proche** du réseau principal.
Si aucun nœud n'est à moins de **500 m**, le point est refusé (zone non couverte par les données).
Le marqueur est posé sur le nœud réellement utilisé.

### 3.3 Itinéraire le plus rapide : algorithme de Dijkstra

L'algorithme de Dijkstra trouve le plus court chemin entre deux points d'un réseau, en vérifiant et en mettant à jour
les distances étape par étape. Il suppose que les poids des arêtes ne sont pas négatifs, ce qui est le cas ici (des longueurs).
Notre version utilise une file de priorité (tas binaire) et s'arrête dès que l'arrivée est atteinte.
Dans l'interface, « le plus rapide » signifie « le plus court en distance » (somme des `longueur_m`).

Pour comprendre l'algorithme : [Tutoriel DataCamp sur l'algorithme de Dijkstra](https://www.datacamp.com/fr/tutorial/dijkstra-algorithm-in-python).
Publication d'origine : E. W. Dijkstra, *A note on two problems in connexion with graphs*, Numerische Mathematik, 1959.

### 3.4 Itinéraire végétation : plus de végétation sous contrainte de distance

**Objectif.** Parmi les chemins dont la longueur ne dépasse pas celle du plus court de plus d'une certaine tolérance,
choisir celui qui maximise :

```
score = Σ surface_vege / Σ aire        (sur tous les tronçons du chemin)
```

C'est la part de végétation de l'ensemble du couloir parcouru.

**Tolérance dégressive**, calculée sur la longueur du chemin le plus court :

| Longueur du plus court | Détour autorisé |
|---|---|
| moins de 2 km | + 50 % |
| de 2 à 5 km | + 30 % |
| de 5 à 10 km | + 20 % |
| 10 km et plus | + 10 % |

**Pourquoi ne pas lister tous les chemins possibles ?** Leur nombre explose avec le nombre de carrefours.
Maximiser la végétation sous une limite de longueur est un problème de plus court chemin sous contrainte
(NP-difficile). On utilise donc une méthode approchée, la **relaxation de Lagrange** :

1. On définit un coût par tronçon : `coût = longueur × (1 + μ × (1 − part_vege))`.
   Avec `μ = 0`, c'est le chemin le plus court. Plus `μ` augmente, plus un tronçon peu végétalisé coûte cher :
   le chemin devient plus vert, donc plus long.
2. On lance Dijkstra avec des `μ` croissants (0,1 → 0,25 → 0,5 → 1 → 2 → … → 128) jusqu'à dépasser la longueur autorisée.
3. On affine par **dichotomie** (14 itérations) entre le dernier `μ` valide et le premier `μ` trop long,
   pour s'approcher au plus près de la limite.
4. Parmi tous les chemins trouvés dans la limite, on garde celui qui a le **meilleur score**
   (à égalité, le plus court). Si aucun détour n'est plus vert, l'itinéraire végétation est identique au plus rapide, et l'interface l'indique.

C'est une heuristique : elle donne en pratique de très bons résultats, mais ne garantit pas mathématiquement l'optimum absolu.

**Pour aller plus loin (même type de contrainte sur des calculs d'itinéraires) :**

- Handler & Zang (1980), [*A dual algorithm for the constrained shortest path problem*](https://doi.org/10.1002/net.3230100403), *Networks* : l'article de référence sur la relaxation de Lagrange appliquée à un plus court chemin soumis à une contrainte supplémentaire. Il montre aussi que le problème est au moins aussi difficile que les problèmes NP-complets.
- Storandt (2012), [*Route Planning for Bicycles – Exact Constrained Shortest Paths made Practical via Contraction Hierarchy*](https://ad-publications.informatik.uni-freiburg.de/ICAPS_constrainedch_S_2012.pdf), ICAPS : même structure que notre problème, appliquée au vélo (trouver l'itinéraire avec le moins de dénivelé positif, dont la longueur ne dépasse pas une distance D). L'auteur montre qu'un calcul exact reste possible en pratique sur de grands réseaux malgré la difficulté théorique.
- Carlyle, Royset & Wood, [*Lagrangian Relaxation and Enumeration for Solving Constrained Shortest-Path Problems*](https://faculty.nps.edu/mcarlyle/docs/CarlyleRoysetWoodCSP.pdf) : combine la relaxation de Lagrange avec l'énumération des chemins « presque les plus courts » pour retrouver la solution optimale. C'est une piste si l'on veut un jour garantir l'optimum.

### 3.5 Recherche d'adresse (`geocoding.js`)

- Service : `https://data.geopf.fr/geocodage/search/` (API de géocodage de la Géoplateforme, successeur de l'API Adresse de la BAN, sans clé).
- Dès 3 caractères, avec une pause de 300 ms entre deux frappes, une requête demande 5 suggestions.
  Les résultats proches du centre de la carte sont favorisés.
- Le service renvoie du GeoJSON : coordonnées `[longitude, latitude]` et libellé de l'adresse.
- L'adresse choisie suit le même chemin qu'un clic sur la carte (accrochage au réseau, calcul automatique).
- Des coordonnées tapées à la main (`48.57610, 7.75320`) sont aussi acceptées.

### 3.6 Calculs affichés dans l'interface

- **Barre « type d'environnement »** : les tronçons du trajet, mis bout à bout et proportionnels à leur longueur.
  Vert si la classe est `vege`, blanc sinon (urbain).
- **Composition de l'itinéraire** : végétation = `score` arrondi en %, urbain = le reste.
  Eau et mix végétation/eau sont à 0 % (pas encore de données).
- **Dépense énergétique** : `kcal ≈ 0,75 × poids (kg) × distance (km)`.
  - Le coefficient vient de mesures sur la marche : environ 0,75 kcal par kg et par km chez des adultes
    ([Predicting walking METs and energy expenditure from speed or accelerometry](https://pubmed.ncbi.nlm.nih.gov/16015141/)),
    et jusqu'à 0,96 kcal par kg et par km sur des trajets réels en ville
    ([Schantz et al., 2022, Frontiers in Public Health](https://pmc.ncbi.nlm.nih.gov/articles/PMC9635924)).
    C'est une valeur indicative : le coût réel dépend de la vitesse, du terrain et de la personne.
  - Ce résultat est comparé à une dépense journalière de référence de 2000 kcal (valeur arbitraire, sans âge, taille ni sexe).
  - Sans poids saisi sur la page d'accueil, 70 kg sont utilisés.
  - Les constantes sont modifiables en haut d'`app.js`.
- **Animation** : le tracé apparaît progressivement en environ 1 seconde.

---

## 4. Limites

- **Pas d'itinéraire eau** : le bouton est désactivé, faute de couche d'eau.
- **Points accrochés aux carrefours** : un point n'est pas posé au milieu d'un tronçon, mais sur le carrefour le plus proche.
- **Méthode approchée** : l'itinéraire végétation est une heuristique (voir 3.4), pas une solution exacte.
- **Zone couverte** : le réseau et la végétation ne couvrent que l'emprise chargée ; hors de cette zone, aucun trajet n'est possible.
- **Dépense énergétique** : estimation simple, sans tenir compte du dénivelé, de la vitesse ni de la personne.

## 5. Suite

- **Mode boucle (en travaux)** : l'interface est prête (sélecteur, curseur 2 / 5 / 10 km, point de départ), mais l'algorithme n'est pas encore codé.
  Un article intéressant sur le sujet, qui propose et évalue des algorithmes de boucles de longueur imposée sur des réseaux de rues :
  [Lewis & Corcoran, *Round trip planning* (Cardiff University)](https://orca.cardiff.ac.uk/id/eprint/171946/1/s42979-024-03223-3.pdf).

---

## 6. Crédits des données

Routes : BD TOPO © IGN. Adresses : Base Adresse Nationale / Géoplateforme IGN. Fond de carte : © contributeurs OpenStreetMap.
Bibliothèques : MapLibre GL JS, Turf.js.

---

## Auteur

**Baptiste Fantou** - Master 2 OTG, Université de Strasbourg (2027)

**Sven MEYER** - Master 2 OTG, Université de Strasbourg (2027)

**Guillaume CICHON** - Master 2 OTG, Université de Strasbourg (2027)

---

## Licence

Ce projet est un travail universitaire. Pour toute question ou
réutilisation, merci de contacter les auteurs.

---

## Contact

- Email : [baptiste.de.livry@gmail.com](mailto:baptiste.de.livry@gmail.com), [sven.meyer@etu.unistra.fr](mailto:sven.meyer@etu.unistra.fr), [guillaume.cichon@etu.unistra.fr](mailto:guillaume.cichon@etu.unistra.fr)
- GitHub : [Bapti100](https://github.com/Bapti100), [meyer-svn](https://github.com/meyer-svn), [guillaumec17](https://github.com/guillaumec17)

---

**© 2027 - Baptiste Fantou**

**© 2027 - Sven MEYER**

**© 2027 - Guillaume CICHON**
