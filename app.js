// ─── CONFIGURATION ─────────────────────────────────────────────────────────────

const DATA_DIR = "./donee_emprise/";
const FILES = {
    // Export du Colab (sortie/troncons_classes.geojson) à copier dans donee_emprise
    troncons:   DATA_DIR + "troncons_classes.geojson",
    vegetation: DATA_DIR + "vege_haute_emprise.geojson"
};

// Vue par défaut (Strasbourg) : remplacée par l'emprise des données une fois chargées
const DEFAULT_CENTER = [7.7716, 48.5886];
const DEFAULT_ZOOM   = 13;

// Distance max entre un clic et le réseau routier pour accepter le point (m)
const SNAP_MAX_M = 500;

// Tronçons non utilisables à pied. Les valeurs exactes dépendent de votre extraction BD TOPO :
// à ajuster après un coup d'œil aux valeurs réelles des champs « nature » et « acces_pieton ».
const GRAPH_OPTIONS = {
    excludedNatures:     ["Autoroute", "Quasi-autoroute"],
    excludedAccesPieton: ["Interdit"]
};

const MARKER_COLORS = { depart: "#2fb344", arrivee: "#e4003a" };

let map;
let graph  = null;                       // graphe de routage (routing.js)
let result = null;                       // dernier résultat { fastest, vegetation, ... }

const pick = {
    mode:    null,                       // "depart" | "arrivee" | null
    nodes:   { depart: null, arrivee: null },
    markers: { depart: null, arrivee: null }
};

// ─── INITIALISATION ────────────────────────────────────────────────────────────

document.addEventListener("DOMContentLoaded", () => {
    const mapDiv = document.getElementById("map");
    if (!mapDiv) return;

    map = new maplibregl.Map({
        container: "map",
        style: {
            version: 8,
            sources: {
                osm: {
                    type: "raster",
                    tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
                    tileSize: 256,
                    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
                }
            },
            layers: [{ id: "osm", type: "raster", source: "osm" }]
        },
        center: DEFAULT_CENTER,
        zoom: DEFAULT_ZOOM
    });

    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-left");
    map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");

    map.on("load", loadData);
    setupLegend();
    setupPickButtons();
    setupItineraryButtons();
    setupModeSwitch();
});

// ─── CHARGEMENT DES DONNÉES ────────────────────────────────────────────────────

async function fetchGeoJSON(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url} : HTTP ${response.status}`);
    return response.json();
}

async function loadData() {
    try {
        const [troncons, vegetation] = await Promise.all([
            fetchGeoJSON(FILES.troncons),
            fetchGeoJSON(FILES.vegetation)
        ]);

        warnIfNotWGS84(troncons,   "tronçons");
        warnIfNotWGS84(vegetation, "végétation");

        graph = Routing.buildGraph(troncons, GRAPH_OPTIONS);
        console.info(
            `Graphe : ${graph.nodes.length} nœuds, ${graph.edges.length} tronçons ` +
            `(${graph.skipped} ignorés), ${graph.nComponents} composante(s) connexe(s)`
        );

        map.addSource("vegetation", { type: "geojson", data: vegetation });
        map.addSource("routes",     { type: "geojson", data: troncons });

        addVegetationLayers();
        addRoutesLayers();
        addItineraryLayers();
        setupMapClicks();

        fitToData(troncons, vegetation);
    } catch (error) {
        console.error("Erreur de chargement des données :", error);
        showMapMessage(
            "Impossible de charger les données. " +
            "Vérifie que « troncons_classes.geojson » et « vege_haute_emprise.geojson » sont dans « donee_emprise » " +
            "et que la page est ouverte via un serveur local (ex. : python -m http.server) " +
            "et non en double-cliquant sur index.html."
        );
    }
}

// ─── COUCHES ───────────────────────────────────────────────────────────────────

function addVegetationLayers() {
    map.addLayer({
        id: "vegetation-fill", type: "fill", source: "vegetation",
        paint: {
            "fill-color":   "#19A458",
            "fill-opacity": 0.45
        }
    });

    map.addLayer({
        id: "vegetation-outline", type: "line", source: "vegetation",
        paint: {
            "line-color":   "#036237",
            "line-width":   0.6,
            "line-opacity": 0.6
        }
    });
}

function addRoutesLayers() {
    const isChemin = ["==", ["get", "nature"], "Chemin"];

    // Liseré blanc sous toutes les routes pour la lisibilité sur le fond de carte
    map.addLayer({
        id: "routes-casing", type: "line", source: "routes",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
            "line-color": "#ffffff",
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1.5, 14, 4, 18, 9],
            "line-opacity": 0.8
        }
    });

    // Routes (tout ce qui n'est pas « Chemin »)
    map.addLayer({
        id: "routes-roads", type: "line", source: "routes",
        filter: ["!", isChemin],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
            "line-color": "#4a4a4a",
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.6, 14, 2, 18, 5]
        }
    });

    // Chemins : trait pointillé marron
    map.addLayer({
        id: "routes-chemins", type: "line", source: "routes",
        filter: isChemin,
        layout: { "line-cap": "butt", "line-join": "round" },
        paint: {
            "line-color": "#8B5A2B",
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.6, 14, 1.8, 18, 4],
            "line-dasharray": [2, 1.5]
        }
    });
}

// Les 2 itinéraires calculés. L'itinéraire végétation est dessiné plus large, en dessous :
// là où les deux se superposent, on voit le vert dépasser de chaque côté de l'orange.
function addItineraryLayers() {
    map.addSource("itineraires", { type: "geojson", data: emptyCollection() });

    const isVeg = ["==", ["get", "type"], "vegetation"];
    const isRap = ["==", ["get", "type"], "rapide"];
    const round = { "line-cap": "round", "line-join": "round" };

    map.addLayer({
        id: "itin-vegetation-casing", type: "line", source: "itineraires", filter: isVeg, layout: round,
        paint: {
            "line-color": "#ffffff",
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 5, 14, 11, 18, 19]
        }
    });
    map.addLayer({
        id: "itin-vegetation", type: "line", source: "itineraires", filter: isVeg, layout: round,
        paint: {
            "line-color": "#036237",
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 3, 14, 7, 18, 13]
        }
    });
    map.addLayer({
        id: "itin-rapide", type: "line", source: "itineraires", filter: isRap, layout: round,
        paint: {
            "line-color": "#ff7a00",
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1.5, 14, 3.5, 18, 7]
        }
    });
}

// ─── CLICS SUR LA CARTE : pointage ou popup ────────────────────────────────────

function setupMapClicks() {
    const clickable = ["routes-roads", "routes-chemins"];

    map.on("click", e => {
        if (pick.mode) { handlePick(e.lngLat); return; }

        // Zone de clic de 5 px autour du curseur : les lignes fines sont difficiles à viser
        const box = [[e.point.x - 5, e.point.y - 5], [e.point.x + 5, e.point.y + 5]];
        const features = map.queryRenderedFeatures(box, { layers: clickable });
        if (!features.length) return;

        new maplibregl.Popup({ maxWidth: "260px" })
            .setLngLat(e.lngLat)
            .setHTML(buildRoutePopup(features[0].properties))
            .addTo(map);
    });

    clickable.forEach(layer => {
        map.on("mouseenter", layer, () => { if (!pick.mode) map.getCanvas().style.cursor = "pointer"; });
        map.on("mouseleave", layer, () => { if (!pick.mode) map.getCanvas().style.cursor = ""; });
    });
}

function buildRoutePopup(p) {
    const nom = [p.nom_collaboratif_gauche, p.nom_collaboratif_droite]
        .filter(Boolean)
        .filter((n, i, arr) => arr.indexOf(n) === i)   // évite « R DU SAUMON / R DU SAUMON »
        .join(" / ");

    const rows = [
        ["Type",           p.nature],
        ["Nom",            nom],
        ["Longueur",       Number.isFinite(p.longueur_m) ? `${Math.round(p.longueur_m)} m` : ""],
        ["Végétation",     Number.isFinite(p.part_vege)  ? `${Math.round(p.part_vege * 100)} %` : ""],
        ["Sens",           p.sens_de_circulation],
        ["Accès piéton",   p.acces_pieton],
        ["Restriction",    p.nature_de_la_restriction]
    ].filter(([, v]) => v !== undefined && v !== null && v !== "");

    const title = nom || p.nature || "Tronçon";
    return `<div class="popup">
        <strong>${escapeHtml(title)}</strong>
        <table>${rows.map(([k, v]) =>
            `<tr><td>${k}</td><td>${escapeHtml(String(v))}</td></tr>`).join("")}</table>
    </div>`;
}

// ─── POINTAGE DU DÉPART / DE LA DESTINATION ────────────────────────────────────

const PICK_UI = {
    depart:  { button: "btn-pick-depart",  input: "adresse-depart" },
    arrivee: { button: "btn-pick-arrivee", input: "adresse-arrivee" }
};

function setupPickButtons() {
    Object.entries(PICK_UI).forEach(([kind, ui]) => {
        document.getElementById(ui.button)?.addEventListener("click", () => {
            pick.mode === kind ? stopPick() : startPick(kind);
        });
    });

    // Échap annule le pointage en cours
    document.addEventListener("keydown", e => { if (e.key === "Escape" && pick.mode) stopPick(); });
}

function startPick(kind) {
    if (!graph) { showMapMessage("Les données ne sont pas encore chargées.", 3000); return; }
    pick.mode = kind;
    map.getCanvas().style.cursor = "crosshair";
    Object.entries(PICK_UI).forEach(([k, ui]) =>
        document.getElementById(ui.button)?.classList.toggle("active", k === kind));
    showMapMessage(
        kind === "depart" ? "Clique sur la carte pour placer le point de départ (Échap pour annuler)."
                          : "Clique sur la carte pour placer la destination (Échap pour annuler).",
        0, true
    );
}

function stopPick() {
    pick.mode = null;
    map.getCanvas().style.cursor = "";
    Object.values(PICK_UI).forEach(ui => document.getElementById(ui.button)?.classList.remove("active"));
    hideMapMessage();
}

function handlePick(lngLat) {
    const kind = pick.mode;
    const snap = Routing.snapToNode(graph, lngLat.lng, lngLat.lat, SNAP_MAX_M);

    if (!snap) {
        showMapMessage(`Aucune route à moins de ${SNAP_MAX_M} m : choisis un point plus proche du réseau.`, 3500);
        return;                                       // on reste en mode pointage
    }

    const node = graph.nodes[snap.node];
    pick.nodes[kind] = snap.node;

    pick.markers[kind]?.remove();
    pick.markers[kind] = new maplibregl.Marker({ color: MARKER_COLORS[kind] })
        .setLngLat([node.lon, node.lat])              // marqueur posé sur le nœud réellement utilisé
        .addTo(map);

    document.getElementById(PICK_UI[kind].input).value = `${node.lat.toFixed(5)}, ${node.lon.toFixed(5)}`;

    stopPick();
    computeAndShow();
}

// ─── CALCUL ET AFFICHAGE DES ITINÉRAIRES ───────────────────────────────────────

function computeAndShow() {
    const { depart, arrivee } = pick.nodes;
    if (depart === null || arrivee === null) return;

    if (depart === arrivee) {
        clearRoutes();
        showMapMessage("Le départ et la destination sont au même endroit.", 3500);
        return;
    }

    result = Routing.computeRoutes(graph, depart, arrivee);
    if (!result) {
        clearRoutes();
        showMapMessage("Aucun chemin entre ces deux points dans le réseau chargé.", 4000);
        return;
    }

    map.getSource("itineraires").setData({
        type: "FeatureCollection",
        features: [
            routeFeature("vegetation", result.vegetation),
            routeFeature("rapide",     result.fastest)
        ]
    });

    updateItineraryButtons(result);
    selectRoute("vegetation");

    const bbox = turf.bbox({ type: "FeatureCollection", features: [
        routeFeature("a", result.fastest), routeFeature("b", result.vegetation)
    ]});
    map.fitBounds([[bbox[0], bbox[1]], [bbox[2], bbox[3]]], { padding: 70, duration: 800 });
}

function routeFeature(type, route) {
    return {
        type: "Feature",
        properties: { type, length: Math.round(route.length), score: +route.score.toFixed(3) },
        geometry: { type: "LineString", coordinates: route.coords }
    };
}

function clearRoutes() {
    result = null;
    map.getSource("itineraires")?.setData(emptyCollection());
    ["rapide", "vegetation"].forEach(kind => {
        const btn = document.getElementById(`btn-itin-${kind}`);
        btn.disabled = true;
        btn.classList.remove("active");
        btn.querySelector("small").textContent = "Place le départ et la destination";
    });
}

// ─── BOUTONS DES ITINÉRAIRES (bas de la carte) ─────────────────────────────────

function setupItineraryButtons() {
    ["rapide", "vegetation"].forEach(kind => {
        document.getElementById(`btn-itin-${kind}`)?.addEventListener("click", () => selectRoute(kind));
    });
}

function updateItineraryButtons(res) {
    const km  = m => (m / 1000).toFixed(1).replace(".", ",") + " km";
    const pct = s => Math.round(s * 100) + " % de végétation";

    setButtonInfo("rapide", `${km(res.fastest.length)} · ${pct(res.fastest.score)}`);

    if (res.sameRoute) {
        setButtonInfo("vegetation", "Identique au plus rapide : aucun détour plus vert dans la limite de distance");
    } else {
        const extra = Math.round((res.vegetation.length / res.fastest.length - 1) * 100);
        setButtonInfo("vegetation", `${km(res.vegetation.length)} (+${extra} %) · ${pct(res.vegetation.score)}`);
    }
}

function setButtonInfo(kind, text) {
    const btn = document.getElementById(`btn-itin-${kind}`);
    btn.disabled = false;
    btn.querySelector("small").textContent = text;
}

// Met l'itinéraire choisi en avant et met à jour la barre de végétation du panneau
function selectRoute(kind) {
    if (!result) return;
    const other = kind === "rapide" ? "vegetation" : "rapide";

    setRouteOpacity(kind,  1);
    setRouteOpacity(other, 0.35);

    document.getElementById(`btn-itin-${kind}`).classList.add("active");
    document.getElementById(`btn-itin-${other}`).classList.remove("active");

    updateVegetationBar(kind === "rapide" ? result.fastest : result.vegetation);
}

function setRouteOpacity(kind, opacity) {
    const layers = kind === "vegetation" ? ["itin-vegetation-casing", "itin-vegetation"] : ["itin-rapide"];
    layers.forEach(id => map.setPaintProperty(id, "line-opacity", opacity));
}

// Barre verte / blanche : une portion par suite de tronçons de même classe, proportionnelle à la longueur
function updateVegetationBar(route) {
    const bar = document.querySelector(".veg-bar");
    if (!bar) return;
    bar.innerHTML = "";

    const runs = [];
    route.steps.forEach(s => {
        const last = runs[runs.length - 1];
        if (last && last.vege === s.vege) last.length += s.length;
        else runs.push({ vege: s.vege, length: s.length });
    });

    runs.forEach(r => {
        const seg = document.createElement("span");
        seg.className = r.vege ? "seg-vert" : "seg-blanc";
        seg.style.flex = String(r.length);
        bar.appendChild(seg);
    });
}

// ─── INTERRUPTEUR BOUCLE / A → B ───────────────────────────────────────────────

function setupModeSwitch() {
    document.getElementById("mode-itineraire")?.addEventListener("change", e => {
        if (!e.target.checked) showMapMessage("Le mode boucle n'est pas encore disponible : seul A → B est calculé.", 4000);
    });
}

// ─── LÉGENDE ───────────────────────────────────────────────────────────────────

function setupLegend() {
    document.querySelectorAll("#legend input[type=checkbox]").forEach(box => {
        box.addEventListener("change", () => {
            const visibility = box.checked ? "visible" : "none";
            box.dataset.layers.split(",").forEach(id => {
                if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", visibility);
            });
            syncRoutesCasing();
        });
    });
}

// Le liseré blanc est partagé par « Routes » et « Chemins » :
// il reste visible tant qu'au moins l'une des deux cases est cochée.
function syncRoutesCasing() {
    const routesOn  = document.querySelector('[data-layers="routes-roads"]').checked;
    const cheminsOn = document.querySelector('[data-layers="routes-chemins"]').checked;
    if (map.getLayer("routes-casing")) {
        map.setLayoutProperty("routes-casing", "visibility", (routesOn || cheminsOn) ? "visible" : "none");
    }
}

// ─── UTILITAIRES ───────────────────────────────────────────────────────────────

function emptyCollection() {
    return { type: "FeatureCollection", features: [] };
}

function fitToData(routes, vegetation) {
    try {
        const source = routes.features?.length ? routes : vegetation;
        const [minX, minY, maxX, maxY] = turf.bbox(source);
        if ([minX, minY, maxX, maxY].every(Number.isFinite)) {
            map.fitBounds([[minX, minY], [maxX, maxY]], { padding: 40, duration: 0 });
        }
    } catch (err) {
        console.warn("Impossible de cadrer la carte sur les données :", err);
    }
}

// Les GeoJSON doivent être exportés en EPSG:4326 (longitude / latitude), sinon rien ne s'affiche.
function warnIfNotWGS84(geojson, name) {
    const first = firstCoordinate(geojson);
    if (first && (Math.abs(first[0]) > 180 || Math.abs(first[1]) > 90)) {
        console.warn(`Les coordonnées de « ${name} » ne semblent pas être en EPSG:4326 ` +
                     `(ex. ${first}). Réexporte le fichier en WGS 84.`);
        showMapMessage(`Les données « ${name} » ne sont pas en WGS 84 (EPSG:4326) : réexporte le GeoJSON dans ce système.`);
    }
}

function firstCoordinate(geojson) {
    let node = geojson?.features?.[0]?.geometry?.coordinates ?? geojson?.geometry?.coordinates;
    while (Array.isArray(node) && Array.isArray(node[0])) node = node[0];
    return Array.isArray(node) ? node : null;
}

// Message sur la carte. durationMs > 0 : disparaît tout seul ; info = true : style neutre (non-erreur)
let messageTimer = null;
function showMapMessage(text, durationMs = 0, info = false) {
    const el = document.getElementById("map-message");
    if (!el) return;
    clearTimeout(messageTimer);
    el.textContent = text;
    el.classList.toggle("info", info);
    el.hidden = false;
    if (durationMs > 0) messageTimer = setTimeout(hideMapMessage, durationMs);
}

function hideMapMessage() {
    clearTimeout(messageTimer);
    const el = document.getElementById("map-message");
    if (el) el.hidden = true;
}

function escapeHtml(str) {
    return str.replace(/[&<>"']/g, c => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
}
