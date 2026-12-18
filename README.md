# Calculateur d'itinéraire en reconnexion avec la nature

Application web qui calcule des itinéraires **à pied** et propose, en plus du chemin le plus court,
des chemins qui **traversent le plus de végétation possible** (et, à terme, le plus d'eau).

Deux modes :

- **Départ → Arrivé** : le plus rapide, le meilleur « végétation » et le meilleur « eau ». Un détour peut être laissé automatique
  ou **imposé** (de 1 à 15 km de plus que le plus court).
- **Boucle** : des boucles de longueur fixée (2 à 15 km) au départ d'un point, avec un menu de 3 boucles par type d'itinéraire.

> État actuel : tout est calculé dans le navigateur. Le critère **eau** s'active automatiquement dès que `troncons_classes.geojson`
> contient les champs d'eau (voir [2.3](#23-champs-de-troncons_classesgeojson-utilisés-par-le-calcul)) ; tant que ce n'est pas le cas, le bouton est désactivé
> (voir [Limites](#4-limites)).

---

## 1. Structure du projet

```
index.html              Pages : présentation + calculateur
style.css, story.css    Mise en forme
app.js                  Interface : carte, pointage, boutons, panneaux, animation, export GPX, masque hors emprise
routing.js              Graphe + itinéraires départ → arrivée (Dijkstra, relaxation de Lagrange)
loops.js                Boucles de longueur fixée et détour imposé (recherche locale de Pareto) ; chargé par app.js
geocoding.js            Recherche d'adresse → latitude / longitude
story.js                Page de présentation et tutoriel guidé
donee_emprise/
  troncons_classes.geojson     Tronçons routiers avec part de végétation (export du Colab)
  ems_limite.geojson           Limite de l'emprise EMS (communes), utilisée pour le masque hors emprise
```

Bibliothèques chargées depuis unpkg : MapLibre GL 2.1.9 (carte) et Turf 6 (calculs géographiques).
Fond de carte : tuiles OpenStreetMap (ou Google Satellite, au choix sur la carte).

---

## 2. Les données

### 2.1 Sources

| Donnée | Origine | Rôle |
|---|---|---|
| Routes | BD TOPO (IGN), fichier `bd_route_ems_simple_emprise.geojson` | Réseau sur lequel on marche |
| Végétation | Données issues d'images satellitaires, `vege_haute_emprise.geojson` (une seule entité qui regroupe toute la végétation) | Calcul de la part de végétation, affichage |
| Emprise EMS | `ems_limite.geojson` (limite des communes de l'emprise) | Masque d'affichage hors emprise, cadrage initial de la carte |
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

Tous les GeoJSON (y compris `ems_limite.geojson`) doivent être exportés en WGS 84 (EPSG:4326), sinon rien ne s'affiche : le site avertit si les coordonnées ne semblent pas être en longitude / latitude.

### 2.3 Champs de `troncons_classes.geojson` utilisés par le calcul

| Champ | Signification |
|---|---|
| `longueur_m` | Longueur du tronçon (m) |
| `aire` | Surface du buffer de 10 m (m²) |
| `surface_vege` | Surface de végétation dans ce buffer (m²) |
| `part_vege` | `surface_vege / aire` |
| `classe` | `vege` ou `autre` (seuil 20 %) |
| `classe_general` | Catégorie du tronçon (`vege`, `eau`, `vegeeau`, sinon urbain), utilisée pour le treemap |
| `part_eau`, `surface_eau` | **Optionnels** : part et surface d'eau dans le buffer. Dès qu'un tronçon en contient, le critère « eau » est activé |

### 2.4 Emprise EMS (`ems_limite.geojson`)

Ce fichier contient la limite de l'emprise couverte par les données (les communes de l'EMS). Il sert à deux choses :

- **Cadrage initial** : au chargement, la carte est centrée sur l'emprise (à défaut, sur les tronçons).
- **Masque hors emprise** : à l'extérieur de l'emprise, la carte est éclaircie et une ombre en dégradé borde la limite, façon plugin « Mask » de QGIS.
  Les communes sont d'abord fusionnées en une seule emprise (pas de limites internes), puis seuls les contours extérieurs sont conservés.
  Le masque est recalculé à chaque déplacement de la carte. Il peut être masqué avec la case « Emprise EMS » de la fenêtre « Base de données (couches) ».

Le fichier est optionnel : s'il manque, le site fonctionne sans masque (un avertissement apparaît dans la console).

---

## 3. Les algorithmes

Les itinéraires départ → arrivée sont calculés dans `routing.js`, les boucles et le détour imposé dans `loops.js` (qui réutilise `routing.js`). Tout tourne **dans le navigateur**, sans serveur.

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
Elle ne retrouve que les chemins « sur l'enveloppe convexe » (le meilleur compromis pour une valeur de `μ`) : un chemin intermédiaire
peut être manqué.

**Le critère eau** est traité de la même façon, avec `part_eau` à la place de `part_vege` (score = Σ surface_eau / Σ aire).
Le calcul avec une distance de détour fixée par l'utilisateur est décrit en [3.7](#37-détour-imposé-départ--arrivée).

**Pour aller plus loin (même type de contrainte sur des calculs d'itinéraires) :**

- Handler & Zang (1980), [*A dual algorithm for the constrained shortest path problem*](https://doi.org/10.1002/net.3230100403), *Networks* : l'article de référence sur la relaxation de Lagrange appliquée à un plus court chemin soumis à une contrainte supplémentaire. Il montre aussi que le problème est au moins aussi difficile que les problèmes NP-complets.
- Storandt (2012), [*Route Planning for Bicycles – Exact Constrained Shortest Paths made Practical via Contraction Hierarchy*](https://ad-publications.informatik.uni-freiburg.de/ICAPS_constrainedch_S_2012.pdf), ICAPS : même structure que notre problème, appliquée au vélo (trouver l'itinéraire avec le moins de dénivelé positif, dont la longueur ne dépasse pas une distance D). L'auteur montre qu'un calcul exact reste possible en pratique sur de grands réseaux malgré la difficulté théorique.
- Carlyle, Royset & Wood, [*Lagrangian Relaxation and Enumeration for Solving Constrained Shortest-Path Problems*](https://faculty.nps.edu/mcarlyle/docs/CarlyleRoysetWoodCSP.pdf) : combine la relaxation de Lagrange avec l'énumération des chemins « presque les plus courts » pour retrouver la solution optimale.

### 3.5 Recherche d'adresse (`geocoding.js`)

- Service : `https://data.geopf.fr/geocodage/search/` (API de géocodage de la Géoplateforme, successeur de l'API Adresse de la BAN, sans clé).
- Dès 3 caractères, avec une pause de 300 ms entre deux frappes, une requête demande 5 suggestions.
  Les résultats proches du centre de la carte sont favorisés.
- Le service renvoie du GeoJSON : coordonnées `[longitude, latitude]` et libellé de l'adresse.
- L'adresse choisie suit le même chemin qu'un clic sur la carte (accrochage au réseau, calcul automatique).
- Des coordonnées tapées à la main (`48.57610, 7.75320`) sont aussi acceptées.

### 3.6 Calculs affichés dans l'interface

- **Barre « type d'environnement »** : les tronçons du trajet, mis bout à bout et proportionnels à leur longueur.
  Couleur selon la catégorie `classe_general` : vert (végétation), bleu (eau), dégradé (mix végétation / eau), blanc (urbain).
- **Composition de l'itinéraire (treemap)** : part de la longueur des tronçons par catégorie (`classe_general` : végétation, eau, mix végétation/eau, urbain).
  Elle diffère du pourcentage affiché sur les boutons, qui est la part de **surface** (Σ surface / Σ aire) le long de l'itinéraire.
- **Dépense énergétique** : `kcal ≈ coefficient × poids (kg) × distance (km)`, affichée pour la **marche** (0,75) et la **course** (1,0).
  - Le coefficient de la marche vient de mesures : environ 0,75 kcal par kg et par km chez des adultes
    ([Predicting walking METs and energy expenditure from speed or accelerometry](https://pubmed.ncbi.nlm.nih.gov/16015141/)),
    et jusqu'à 0,96 kcal par kg et par km sur des trajets réels en ville
    ([Schantz et al., 2022, Frontiers in Public Health](https://pmc.ncbi.nlm.nih.gov/articles/PMC9635924)).
    C'est une valeur indicative : le coût réel dépend de la vitesse, du terrain et de la personne.
  - Ce résultat est comparé à une dépense journalière de référence de 2000 kcal (2500 kcal pour un homme, 2000 kcal pour une femme si le sexe est renseigné).
  - Sans poids saisi, 70 kg sont utilisés (60 kg pour une femme).
  - Les constantes sont modifiables en haut d'`app.js`.
- **Animation** : le tracé apparaît progressivement en environ 1 seconde.
- **Affichage de plusieurs itinéraires** : en départ → arrivée, le meilleur de chaque type est tracé en même temps ; cliquer sur un bouton met l'itinéraire en avant
  (trait épais) et met à jour le panneau de gauche. En mode boucle, le bouton ouvre un menu de 3 boucles.
- **Export GPX** de l'itinéraire sélectionné.
- **Masque hors emprise** : voir [2.4](#24-emprise-ems-ems_limitegeojson).

### 3.7 Détour imposé (départ → arrivée)

**Principe.** L'itinéraire « de base » ([3.4](#34-itinéraire-végétation--plus-de-végétation-sous-contrainte-de-distance)) s'écarte du plus court seulement si cela rapporte assez, et dans la limite d'un plafond.
Avec le **détour imposé**, c'est l'utilisateur qui décide de combien il accepte de s'écarter : quand l'interrupteur « Détour imposé » est actif, le curseur (1 à 15 km) fixe la **longueur en plus** que doit faire l'itinéraire par rapport au plus court :
longueur cible `T = plus court + détour`, à ± 2 % près (minimum ± 100 m). Ce n'est plus un plafond : on cherche, parmi les trajets de longueur `T`,
celui qui a le **meilleur score** de végétation (ou d'eau). Le plus rapide reste le plus court chemin.

**Source d'inspiration.** Le choix d'un itinéraire à pied qui s'écarte du plus court pour gagner en qualité d'environnement s'appuie sur
[Green Paths](https://www.helsinki.fi/en/researchgroups/digital-geography-lab/green-paths) (Digital Geography Lab, Université d'Helsinki) :
outil d'itinéraires à pied et à vélo à Helsinki, qui calcule un chemin de moindre coût par Dijkstra où le coût combine la distance et des coûts d'exposition
(pollution de l'air, bruit, verdure visible dans la rue). Il renvoie le plus court chemin et des itinéraires optimisés selon l'exposition.
C'est la même famille que notre itinéraire « automatique » (3.4), où `μ` pondère le manque de végétation.
Le détour **imposé** s'en distingue : la longueur finale est fixée à l'avance, ce qu'un simple Dijkstra à coût positif ne permet pas, d'où le recours aux marches modifiées par recherche locale (comme pour les boucles).
Voir aussi Wolf, Vierø & Szell, [*CoolWalks for active mobility in urban street networks*](https://arxiv.org/pdf/2405.01225), arXiv 2405.01225 (même idée appliquée à l'ombre).

**Méthode.** Elle est celle des boucles ([3.8](#38-boucles-de-longueur-fixée)), appliquée à des marches qui vont de A à B (`computeDetour` dans `loops.js`) :

1. **Solutions initiales** : le plus court chemin ; des chemins « A → v → B », où `v` est un sommet dont la longueur totale est proche de `T`
   et dont le parcours est vert (plus courts chemins au coût `longueur × (1 + μ × (1 − part))`, pour `μ` = 0, 3, 12 et 48, 6 sommets par `μ`, espacés d'au moins 250 m) ;
   des boucles de longueur ≈ détour insérées en trois points du plus court chemin (à 15 %, 50 % et 85 %), qui garantissent d'atteindre la longueur même sans sommet assez éloigné.
2. **Recherche locale de Pareto** (comme en 3.8) avec `f1 = |longueur − T|` et `f2` = part de longueur parcourue plusieurs fois.
3. **Choix final** : parmi les marches de longueur `T ± tolérance` et `f2 ≤ 15 %`, celle au meilleur score. Si le réseau ne permet pas d'atteindre `T`, l'interface indique le détour réellement obtenu.

### 3.8 Boucles de longueur fixée

Le mode boucle utilise la **recherche locale de Pareto LS(24)** de Lewis & Corcoran (2024), adaptée dans `loops.js` :
[*Fast Algorithms for Computing Fixed-Length Round Trips in Real-World Street Networks*](https://doi.org/10.1007/s42979-024-03223-3), SN Computer Science
([version PDF](https://orca.cardiff.ac.uk/id/eprint/171946/1/s42979-024-03223-3.pdf)). Code de référence des auteurs : [doi 10.5281/zenodo.8154412](https://doi.org/10.5281/zenodo.8154412).

**Idée.** On cherche des marches fermées de longueur `k` (la longueur demandée) qui repassent le moins possible par les mêmes tronçons.
Deux objectifs sont minimisés : `f1 = |k − longueur|` et `f2 = 100 × Σ (x − 1) × longueur / longueur totale`, où `x` est le nombre de passages sur un tronçon (`f2` = % de recouvrement).
Une solution en domine une autre si elle n'est pas pire sur les deux objectifs et meilleure sur l'un ; on garde l'**archive** des solutions non dominées.

**Étapes.**

1. **24 solutions initiales** (2 tailles × 12 rotations de 30°) : un carré inscrit dans un cercle passant par le départ, dont les trois autres sommets sont accrochés au nœud le plus proche,
   relié par des plus courts chemins ; les allers-retours immédiats sont supprimés et la taille est recalibrée une fois si la longueur s'écarte de plus de 5 %.
   *(L'article utilise l'API d'isochrones d'OpenRouteService ; ici elles sont construites sur notre propre graphe.)*
2. **Graphe de travail** : seules les rues des solutions initiales sont utilisées.
3. **Voisinage** : pour chaque sommet `u_i` de la solution, on retire ses tronçons, on parcourt le graphe en largeur depuis `u_i` ; un chemin vers un sommet suivant `u_j` remplace le morceau entre les deux,
   un chemin qui revient en `u_i` insère un sous-cycle (3 au plus par sommet). *(Le corps exact de l'algorithme de l'article n'a pas pu être relu mot à mot : le voisinage est reconstruit d'après sa description.)*
4. **Arrêt** quand toutes les solutions de l'archive ont été visitées, avec un garde-fou de 3 secondes.

**Choix des boucles affichées** (étape ajoutée, absente de l'article). Parmi les marches évaluées avec `f1 ≤ 10 %` de `k` et `f2 ≤ 20 %`, on garde pour chaque critère les **3 meilleures**
(au plus 80 % de longueur en commun avec celles déjà retenues si possible) :

- **végétation** : meilleur `Σ surface_vege / Σ aire` ;
- **eau** : meilleur `Σ surface_eau / Σ aire` (si les données existent) ;
- **végétation & eau** : plus faible coût moyen `longueur × (1 + 10 × (1 − part_vege)) × (1 + 10 × (1 − part_eau))`.

**Pourquoi les boucles sont rondes.** Les solutions initiales sont des polygones (carrés) et l'objectif `f1` pousse vers la longueur demandée : les boucles gardent donc une forme arrondie.
Le critère de végétation n'intervient qu'au choix final, parmi les marches déjà proches de la bonne longueur : un itinéraire ne suit donc pas bêtement les zones vertes.

---

## 4. Limites

### 4.1 Itinéraire de base (départ → arrivée, détour automatique)

Il suit le plus possible l'itinéraire le plus court et maximise le critère choisi (végétation, eau…) **dans la limite du détour autorisé** (3.4).
Il peut donc ne faire aucun détour : si le gain de végétation est trop faible pour justifier la distance en plus, ou si le détour nécessaire dépasse la tolérance,
il est identique au plus rapide (l'interface l'indique).
De plus, c'est une heuristique (relaxation de Lagrange) : un chemin intermédiaire peut être manqué, surtout quand la marge de détour est faible.

### 4.2 Itinéraire avec détour imposé

Il maximise le critère choisi **à longueur fixée** (le plus court + le détour demandé). Il peut donc donner un meilleur résultat que l'itinéraire de base
quand l'utilisateur veut vraiment maximiser le critère (végétation, eau) plutôt que minimiser la distance.
En contrepartie : les gros détours sont moins verts (une partie du supplément vient de boucles dont la forme n'est pas choisie pour la végétation),
le critère `f2` limite les repassages sur un même tronçon sans empêcher un tour complet autour d'une zone verte, et si le réseau ne permet pas d'atteindre la longueur demandée,
le détour obtenu peut s'en écarter (l'interface l'indique).

### 4.3 Boucles

Certaines boucles peuvent se ressembler : le premier algorithme fabrique des boucles de départ (polygones arrondis), puis la recherche locale
essaie de maximiser localement le critère à partir de chacune d'elles. Des solutions de départ voisines aboutissent souvent à des boucles proches,
même si l'on garde au plus 80 % de tronçons en commun quand c'est possible.
Leur forme reste arrondie (voir 3.8) et le critère de recouvrement ne supprime pas tous les repassages.
Comme la végétation n'intervient qu'au choix final, la boucle n'est pas la meilleure possible du réseau : c'est un optimum **local** autour des solutions de départ.

### 4.4 Limites générales

- **Pas d'itinéraire eau tant que la couche n'existe pas** : le bouton est désactivé tant qu'aucun tronçon ne contient `part_eau` / `surface_eau`.
- **Points accrochés aux carrefours** : un point n'est pas posé au milieu d'un tronçon, mais sur le carrefour le plus proche.
- **Méthodes approchées** : l'itinéraire végétation, le détour imposé et les boucles sont des heuristiques, pas des solutions exactes.
- **Zone couverte** : le réseau et la végétation ne couvrent que l'emprise chargée (visible grâce au masque hors emprise) ; hors de cette zone, aucun trajet n'est possible.
- **Dépense énergétique** : estimation simple, sans tenir compte du dénivelé, de la vitesse ni de la personne.

---

## 5. Crédits des données

Routes : BD TOPO © IGN. Adresses : Base Adresse Nationale / Géoplateforme IGN. Fond de carte : © contributeurs OpenStreetMap (et Google pour le fond satellite).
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

- GitHub : [Bapti100](https://github.com/Bapti100), [meyer-svn](https://github.com/meyer-svn), [guillaumec17](https://github.com/guillaumec17)

---

**© 2027 - Baptiste Fantou**

**© 2027 - Sven MEYER**

**© 2027 - Guillaume CICHON**
