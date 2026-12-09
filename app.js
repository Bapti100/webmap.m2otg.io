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

const MARKER_COLORS = { depart: "#4D7C0F", arrivee: "#ABA549" };

// Couleur du tracé selon le type d'itinéraire choisi (même teinte que les boutons)
const ROUTE_COLORS = { vegetation: "#4D7C0F", eau: "#2F7F9A", rapide: "#3a3d47" };

// Couleurs des itinéraires « végétation » proposés (1er, 2e, 3e) ; l'itinéraire le plus rapide (A → B) reste gris
const VEG_COLORS = ["#4D7C0F", "#ABA549", "#B5651D"];

// loops.js est chargé ici : pas besoin de modifier index.html
if (typeof Loops === "undefined") {
    const sc = document.createElement("script");
    sc.src = "loops.js";
    document.head.appendChild(sc);
}
// Deux boutons principaux (végétation, eau) + menu des itinéraires : style ajouté ici pour ne pas toucher au CSS
{
    const st = document.createElement("style");
    st.textContent = `
        #btn-itin-rapide { display: none; }
        .itineraires-bar { grid-template-columns: repeat(2, 1fr); position: relative; }
        @media (max-width: 900px) { .itineraires-bar { grid-template-columns: 1fr; } }
        .itin-menu {
            position: absolute; bottom: calc(100% + 6px); z-index: 20;
            display: flex; flex-direction: column; gap: 4px; padding: 6px;
            background: #fff; border: 1px solid #E0E0D4; border-radius: 18px;
            box-shadow: 0 10px 28px rgba(35, 38, 47, 0.22);
        }
        .itin-menu[hidden] { display: none; }
        .itin-menu button {
            display: flex; align-items: center; gap: 10px; width: 100%; padding: 8px 12px;
            font: inherit; font-size: 0.8rem; text-align: left; color: #23262F;
            background: transparent; border: 2px solid transparent; border-radius: 999px; cursor: pointer;
        }
        .itin-menu button:hover { background: #F0EECF; }
        .itin-menu button.active { border-color: var(--sw, #4D7C0F); background: #F7F7F4; font-weight: 700; }
        .itin-menu .dot { flex: 0 0 14px; height: 14px; border-radius: 50%; background: var(--sw, #4D7C0F); }
        .itin-menu small { display: block; font-size: 0.68rem; font-weight: 400; color: #7a7d86; }`;
    document.head.appendChild(st);
}

const ANIMATION_MS = 1000;           // durée d'apparition du tracé

// Estimation de la dépense énergétique (marche) : valeurs indicatives
const KCAL_PER_KG_PER_KM = 0.75;     // ≈ 0,75 kcal par kg et par km à pied (voir README, partie 3.6)
const DAILY_KCAL_REF     = 2000;     // dépense journalière de référence (sans âge / taille / sexe)
const DEFAULT_WEIGHT_KG  = 70;

let map;
let graph  = null;                   // graphe de routage (routing.js)
let result = null;                   // { fastest, vegetation, ... } pour le trajet courant

const state = {
    mode:     "ab",                  // "ab" (départ → arrivée) | "loop" (boucle, Loops.computeLoops)
    selected: null,                  // "vegetation" | null  (l'eau viendra avec ses données)
    variant:  0,                     // itinéraire choisi dans le menu (index dans result.alts)
    weightKg: null
};

const pick = {
    mode:    null,                   // "depart" | "arrivee" | null
    nodes:   { depart: null, arrivee: null },
    markers: { depart: null, arrivee: null }
};

const $ = id => document.getElementById(id);

// ─── INITIALISATION ────────────────────────────────────────────────────────────

document.addEventListener("DOMContentLoaded", () => {
    if (!$("map")) return;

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
            layers: [{ id: "osm", type: "raster", source: "osm", paint: { "raster-saturation": -0.2, "raster-contrast": -0.1 } }]
        },
        center: DEFAULT_CENTER,
        zoom: DEFAULT_ZOOM,
        dragRotate: false                 // le nord reste en haut (flèche du nord fixe)
    });
    map.touchZoomRotate.disableRotation();

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-left");
    map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");

    map.on("load", loadData);

    setupPages();
    setupDataDialog();
    setupWeightInput();
    setupModeSwitch();
    setupPickButtons();
    setupAddressSearch();
    setupItineraryButtons();
    setupLoopSlider();
});

// ─── PAGES (slide accueil ↔ calculateur) ───────────────────────────────────────

function setupPages() {
    $("btn-go-calc").addEventListener("click", () => showPage(true));
    $("btn-home").addEventListener("click",    () => showPage(false));
}

function showPage(calc) {
    $("pages").classList.toggle("show-calc", calc);
    $("page-home").inert = calc;          // la page hors écran n'est ni cliquable ni atteignable au clavier
    $("page-calc").inert = !calc;
    if (calc) setTimeout(() => map.resize(), 850);   // après la fin du slide
}

// ─── BASE DE DONNÉES (COUCHES) ─────────────────────────────────────────────────

function setupDataDialog() {
    $("btn-data").addEventListener("click", () => $("dialog-data").showModal());

    document.querySelectorAll("#dialog-data input[data-layers]").forEach(box => {
        box.addEventListener("change", () => applyLayerToggle(box));
    });
}

function applyLayerToggle(box) {
    const visibility = box.checked ? "visible" : "none";
    box.dataset.layers.split(",").forEach(id => {
        if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", visibility);
    });
    // Le liseré blanc est partagé par « Routes » et « Chemins » : visible si l'un des deux l'est
    const routesOn  = document.querySelector('[data-layers="routes-roads"]').checked;
    const cheminsOn = document.querySelector('[data-layers="routes-chemins"]').checked;
    if (map.getLayer("routes-casing")) {
        map.setLayoutProperty("routes-casing", "visibility", (routesOn || cheminsOn) ? "visible" : "none");
    }
}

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
        const stats = `Réseau chargé : ${graph.edges.length} tronçons, ${graph.nodes.length} nœuds ` +
                      `(${graph.skipped} ignorés, ${graph.nComponents} réseau(x) connexe(s)).`;
        console.info(stats);
        $("data-stats").textContent = stats;

        map.addSource("vegetation", { type: "geojson", data: vegetation });
        map.addSource("routes",     { type: "geojson", data: troncons });

        addVegetationLayers();
        addRoutesLayers();
        addItineraryLayers();
        setupMapClicks();

        // Applique l'état des cases cochées avant le chargement
        document.querySelectorAll("#dialog-data input[data-layers]").forEach(applyLayerToggle);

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
        paint: { "fill-color": "#A3D167", "fill-opacity": 0.55 }
    });
    map.addLayer({
        id: "vegetation-outline", type: "line", source: "vegetation",
        paint: { "line-color": "#284106", "line-width": 0.6, "line-opacity": 0.6 }
    });
}

function addRoutesLayers() {
    const isChemin = ["==", ["get", "nature"], "Chemin"];

    map.addLayer({
        id: "routes-casing", type: "line", source: "routes",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
            "line-color": "#F7F7F4",
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1.5, 14, 4, 18, 9],
            "line-opacity": 0.8
        }
    });
    map.addLayer({
        id: "routes-roads", type: "line", source: "routes",
        filter: ["!", isChemin],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
            "line-color": "#23262F",
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.6, 14, 2, 18, 5]
        }
    });
    map.addLayer({
        id: "routes-chemins", type: "line", source: "routes",
        filter: isChemin,
        layout: { "line-cap": "butt", "line-join": "round" },
        paint: {
            "line-color": "#8A8438",
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.6, 14, 1.8, 18, 4],
            "line-dasharray": [2, 1.5]
        }
    });
}

// Tous les itinéraires sont affichés ; propriétés : « color » et « active » (celui choisi, mis en avant)
function addItineraryLayers() {
    map.addSource("itineraire", { type: "geojson", data: emptyCollection() });
    const round = { "line-cap": "round", "line-join": "round" };
    const off = ["==", ["get", "active"], false];
    const on  = ["==", ["get", "active"], true];

    map.addLayer({
        id: "itineraire-casing-off", type: "line", source: "itineraire", layout: round, filter: off,
        paint: {
            "line-color": "#F7F7F4", "line-opacity": 0.6,
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 3, 14, 7, 18, 12]
        }
    });
    map.addLayer({
        id: "itineraire-line-off", type: "line", source: "itineraire", layout: round, filter: off,
        paint: {
            "line-color": ["get", "color"], "line-opacity": 0.55,
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 2, 14, 4, 18, 8]
        }
    });
    map.addLayer({
        id: "itineraire-casing", type: "line", source: "itineraire", layout: round, filter: on,
        paint: {
            "line-color": "#F7F7F4",
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 5, 14, 11, 18, 19]
        }
    });
    map.addLayer({
        id: "itineraire-line", type: "line", source: "itineraire", layout: round, filter: on,
        paint: {
            "line-color": ["get", "color"],
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 3, 14, 7, 18, 13]
        }
    });
}

// ─── CLICS SUR LA CARTE : pointage ou popup ────────────────────────────────────

function setupMapClicks() {
    const clickable = ["routes-roads", "routes-chemins"];

    map.on("click", e => {
        if (pick.mode) { handlePick(e.lngLat); return; }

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
        .filter((n, i, arr) => arr.indexOf(n) === i)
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

// ─── TYPE D'ITINÉRAIRE : boucle / départ → arrivée ─────────────────────────────

function setupModeSwitch() {
    document.querySelectorAll("#page-calc .seg-btn").forEach(btn => {
        btn.addEventListener("click", () => setMode(btn.dataset.mode));
    });
}

function setMode(mode) {
    state.mode = mode;
    document.querySelectorAll("#page-calc .seg-btn").forEach(b => {
        const active = b.dataset.mode === mode;
        b.classList.toggle("active", active);
        b.setAttribute("aria-pressed", String(active));
    });
    $("encart").dataset.mode = mode;

    if (pick.markers.arrivee) pick.markers.arrivee.getElement().style.display = mode === "ab" ? "" : "none";
    if (pick.mode === "arrivee" && mode === "loop") stopPick();

    clearRoutes();
    computeIfReady();
}

function setupLoopSlider() {
    $("distance").addEventListener("input", () => { if (state.mode === "loop") { clearRoutes(); computeIfReady(); } });
}

// ─── POINTAGE DU DÉPART / DE LA DESTINATION ────────────────────────────────────

const PICK_UI = {
    depart:  { button: "btn-pick-depart",  input: "adresse-depart" },
    arrivee: { button: "btn-pick-arrivee", input: "adresse-arrivee" }
};

function setupPickButtons() {
    Object.entries(PICK_UI).forEach(([kind, ui]) => {
        $(ui.button).addEventListener("click", () => {
            pick.mode === kind ? stopPick() : startPick(kind);
        });
    });
    document.addEventListener("keydown", e => { if (e.key === "Escape" && pick.mode) stopPick(); });
}

function startPick(kind) {
    if (!graph) { showMapMessage("Les données ne sont pas encore chargées.", 3000); return; }
    pick.mode = kind;
    map.getCanvas().style.cursor = "crosshair";
    Object.entries(PICK_UI).forEach(([k, ui]) => $(ui.button).classList.toggle("active", k === kind));
    showMapMessage(
        kind === "depart" ? "Clique sur la carte pour placer le point de départ (Échap pour annuler)."
                          : "Clique sur la carte pour placer la destination (Échap pour annuler).",
        0, true
    );
}

function stopPick() {
    pick.mode = null;
    map.getCanvas().style.cursor = "";
    Object.values(PICK_UI).forEach(ui => $(ui.button).classList.remove("active"));
    hideMapMessage();
}

// Clic sur la carte en mode pointage
function handlePick(lngLat) {
    const kind = pick.mode;
    const snap = snapOrWarn(lngLat.lng, lngLat.lat);
    if (!snap) return;                    // on reste en mode pointage

    stopPick();
    applyPoint(kind, snap, null);
}

// Accroche un point (clic ou adresse) au réseau routier ; message si le réseau est trop loin
function snapOrWarn(lon, lat) {
    if (!graph) { showMapMessage("Les données ne sont pas encore chargées.", 3000); return null; }
    const snap = Routing.snapToNode(graph, lon, lat, SNAP_MAX_M);
    if (!snap) {
        showMapMessage(`Aucune route à moins de ${SNAP_MAX_M} m de ce point : il est hors de la zone couverte par les données.`, 4500);
    }
    return snap;
}

// Enregistre le point (nœud du graphe), pose le marqueur et lance le calcul si possible.
// label : texte à afficher dans la barre (adresse) ; null → coordonnées « lat, lon »
function applyPoint(kind, snap, label) {
    const node = graph.nodes[snap.node];
    pick.nodes[kind] = snap.node;

    pick.markers[kind]?.remove();
    pick.markers[kind] = new maplibregl.Marker({ color: MARKER_COLORS[kind] })
        .setLngLat([node.lon, node.lat])
        .addTo(map);
    if (kind === "arrivee" && state.mode === "loop") pick.markers[kind].getElement().style.display = "none";

    $(PICK_UI[kind].input).value = label || `${node.lat.toFixed(5)}, ${node.lon.toFixed(5)}`;

    computeIfReady();
}

// ─── RECHERCHE D'ADRESSE (API Géoplateforme / BAN, voir geocoding.js) ──────────
// Tape une adresse → suggestions → clic ou Entrée → lat/lon → même chemin qu'un pointage sur la carte.
// On peut aussi taper directement des coordonnées « 48.57610, 7.75320 ».

const SEARCH_DEBOUNCE_MS = 300;

function setupAddressSearch() {
    Object.keys(PICK_UI).forEach(kind => attachAddressSearch(kind));
}

function attachAddressSearch(kind) {
    const input = $(PICK_UI[kind].input);
    const list  = $(`suggestions-${kind}`);

    let suggestions = [];
    let active  = -1;
    let timer   = null;
    let abortCtl = null;
    let requestId = 0;

    const close = () => {
        list.hidden = true;
        list.innerHTML = "";
        suggestions = [];
        active = -1;
        input.setAttribute("aria-expanded", "false");
        input.removeAttribute("aria-activedescendant");
    };

    const renderStatus = text => {
        list.innerHTML = "";
        const li = document.createElement("li");
        li.className = "status";
        li.textContent = text;
        list.appendChild(li);
        list.hidden = false;
        input.setAttribute("aria-expanded", "true");
    };

    const render = () => {
        list.innerHTML = "";
        suggestions.forEach((s, i) => {
            const li = document.createElement("li");
            li.id = `sugg-${kind}-${i}`;
            li.setAttribute("role", "option");
            li.textContent = s.label;
            if (s.context) {
                const small = document.createElement("small");
                small.textContent = s.context;
                li.appendChild(small);
            }
            // mousedown (et non click) : se déclenche avant le blur du champ, qui fermerait la liste
            li.addEventListener("mousedown", e => { e.preventDefault(); choose(i); });
            list.appendChild(li);
        });
        list.hidden = false;
        input.setAttribute("aria-expanded", "true");
        setActive(-1);
    };

    const setActive = i => {
        active = i;
        [...list.children].forEach((li, j) => li.classList.toggle("active", j === i));
        if (i >= 0) {
            input.setAttribute("aria-activedescendant", `sugg-${kind}-${i}`);
            list.children[i].scrollIntoView({ block: "nearest" });
        } else {
            input.removeAttribute("aria-activedescendant");
        }
    };

    const choose = i => {
        const s = suggestions[i];
        if (!s) return;
        close();
        usePoint(kind, s.lon, s.lat, s.label);
    };

    const runSearch = async () => {
        const text = input.value;
        const myId = ++requestId;
        abortCtl?.abort();
        abortCtl = new AbortController();

        if (text.trim().length < Geocoding.MIN_CHARS || Geocoding.parseCoordinates(text)) { close(); return; }

        renderStatus("Recherche…");
        try {
            const c = map.getCenter();
            const results = await Geocoding.search(text, {
                limit: 5, bias: { lat: c.lat, lon: c.lng }, signal: abortCtl.signal
            });
            if (myId !== requestId) return;       // une saisie plus récente a pris le relais
            if (!results.length) { renderStatus("Aucune adresse trouvée"); suggestions = []; return; }
            suggestions = results;
            render();
        } catch (err) {
            if (err.name === "AbortError" || myId !== requestId) return;
            console.warn("Géocodage indisponible :", err);
            renderStatus("Service d'adresses indisponible");
        }
    };

    input.addEventListener("input", () => {
        clearTimeout(timer);
        timer = setTimeout(runSearch, SEARCH_DEBOUNCE_MS);
    });

    input.addEventListener("keydown", async e => {
        if (e.key === "ArrowDown" && suggestions.length) {
            e.preventDefault(); setActive((active + 1) % suggestions.length);
        } else if (e.key === "ArrowUp" && suggestions.length) {
            e.preventDefault(); setActive((active - 1 + suggestions.length) % suggestions.length);
        } else if (e.key === "Escape") {
            close();
        } else if (e.key === "Enter") {
            e.preventDefault();
            clearTimeout(timer);

            const coords = Geocoding.parseCoordinates(input.value);
            if (coords) { close(); usePoint(kind, coords.lon, coords.lat, null); return; }

            if (active >= 0) { choose(active); return; }
            if (!suggestions.length) await runSearch();   // Entrée avant la fin du délai : on lance tout de suite
            if (suggestions.length) choose(0);            // sinon : première suggestion
        }
    });

    input.addEventListener("blur", () => setTimeout(close, 120));
    input.addEventListener("focus", () => { if (pick.mode) stopPick(); });
}

// Point obtenu par une adresse ou des coordonnées saisies
function usePoint(kind, lon, lat, label) {
    if (pick.mode) stopPick();
    const snap = snapOrWarn(lon, lat);
    if (!snap) return;

    applyPoint(kind, snap, label);

    // Pas encore de trajet calculé : on centre la carte sur le point choisi
    if (!result) {
        const node = graph.nodes[snap.node];
        map.flyTo({ center: [node.lon, node.lat], zoom: Math.max(map.getZoom(), 15), duration: 900 });
    }
}

// ─── CALCUL DES ITINÉRAIRES ────────────────────────────────────────────────────

// Curseur : crans 0 / 1 / 2 → 2 / 5 / 10 km
const LOOP_KM = [2, 5, 10];
const loopLengthM = () => LOOP_KM[+$("distance").value] * 1000;

function computeLoopIfReady() {
    const src = pick.nodes.depart;
    if (src === null) return;
    if (typeof Loops === "undefined") { showMapMessage("loops.js n'est pas chargé.", 4000); return; }
    showMapMessage("Calcul des boucles…", 1500, true);
    // laisse le navigateur afficher le message avant le calcul
    setTimeout(() => {
        const loops = Loops.computeLoops(graph, src, loopLengthM());
        if (!loops) { clearRoutes(); showMapMessage("Impossible de construire une boucle depuis ce point.", 4000); return; }
        console.info("Boucles LS(24) :", loops.stats, "archive :", loops.archive);
        result = {
            loop: true,
            alts: loops.vegetations.map((route, i) => ({ route, color: VEG_COLORS[i], label: `Boucle ${i + 1}` }))
        };
        afterCompute();
    }, 30);
}

function computeIfReady() {
    if (state.mode === "loop") { computeLoopIfReady(); return; }
    const { depart, arrivee } = pick.nodes;
    if (state.mode !== "ab" || depart === null || arrivee === null) return;

    if (depart === arrivee) {
        clearRoutes();
        showMapMessage("Le départ et la destination sont au même endroit.", 3500);
        return;
    }

    const res = Routing.computeRoutes(graph, depart, arrivee);
    if (!res) {
        result = null;
        clearRoutes();
        showMapMessage("Aucun chemin entre ces deux points dans le réseau chargé.", 4000);
        return;
    }

    // Menu : jusqu'à 3 itinéraires, les plus végétalisés d'abord, plus le plus rapide s'il est différent
    const veg = res.alternatives;
    const list = [veg[0], veg[1], res.fastest, veg[2]].filter(Boolean);
    const seen = new Set();
    const picked = list.filter(r => !seen.has(r.key) && seen.add(r.key)).slice(0, 3);
    let nVeg = 0;
    result = {
        loop: false,
        alts: picked.map(route => {
            const fast = route.key === res.fastest.key;
            const i = nVeg;
            if (!fast) nVeg++;
            return {
                route, fast,
                color: fast ? ROUTE_COLORS.rapide : VEG_COLORS[i],
                label: fast ? "Le plus rapide" : `Végétation ${nVeg}`
            };
        })
    };
    afterCompute();
}

// Après un calcul : bouton, menu, tracé (le meilleur itinéraire végétation d'abord), puis éventuel choix déjà fait
function afterCompute() {
    state.variant = Math.min(state.variant, result.alts.length - 1);
    updateItineraryButtons(result);
    renderMenu();
    showRoutes(null, false);
    fitToRoutes(result.alts.map(a => a.route));
    if (state.selected === "vegetation") activateVegetation(state.variant, false);
}

function clearRoutes() {
    result = null;
    state.selected = null;
    animationId++;                                    // interrompt une animation en cours
    map.getSource?.("itineraire") && map.getSource("itineraire").setData(emptyCollection());

    $("env-section").hidden = true;
    $("health-kcal").textContent = "Sélectionnez un itinéraire pour estimer votre dépense.";
    $("health-pct").textContent = "";
    $("health-note").textContent = "";

    state.variant = 0;
    closeMenu();
    const idle = state.mode === "loop" ? "Place le point de départ" : "Place le départ et la destination";
    const btn = $("btn-itin-vegetation");
    btn.disabled = true;
    btn.classList.remove("active");
    btn.querySelector("small").textContent = idle;
    $("btn-itin-eau").classList.remove("active");
}

// ─── BOUTONS DES ITINÉRAIRES ───────────────────────────────────────────────────

function setupItineraryButtons() {
    $("btn-itin-vegetation").addEventListener("click", () => {
        if (!result) return;
        if (state.selected !== "vegetation") activateVegetation(state.variant, true);   // 1er clic : tous les itinéraires + menu
        else toggleMenu();                                                              // clics suivants : ouvre / ferme le menu
    });
    // Itinéraire eau : bouton désactivé tant que les données n'existent pas (rien à brancher pour l'instant)

    // le menu se ferme au clic ailleurs ou sur Échap
    document.addEventListener("click", e => {
        if (!e.target.closest("#itin-menu") && !e.target.closest("#btn-itin-vegetation")) closeMenu();
    });
    document.addEventListener("keydown", e => { if (e.key === "Escape") closeMenu(); });
}

const kmText  = m => (m / 1000).toFixed(1).replace(".", ",") + " km";
const pctText = s => Math.round(s * 100) + " % de végétation";

function updateItineraryButtons(res) {
    const n = res.alts.length;
    const best = res.alts[0].route;
    setButtonInfo("vegetation",
        `${kmText(best.length)} · ${pctText(best.score)} · ${n} itinéraire${n > 1 ? "s" : ""}`);
}

function setButtonInfo(type, text) {
    const btn = $(`btn-itin-${type}`);
    btn.disabled = false;
    btn.querySelector("small").textContent = text;
}

// ─── MENU DES ITINÉRAIRES (au-dessus du bouton végétation) ─────────────────────

function getMenu() {
    let menu = $("itin-menu");
    if (!menu) {
        menu = document.createElement("div");
        menu.id = "itin-menu";
        menu.className = "itin-menu";
        menu.setAttribute("role", "menu");
        menu.hidden = true;
        document.querySelector("#page-calc .itineraires-bar").appendChild(menu);
    }
    return menu;
}

function renderMenu() {
    const menu = getMenu();
    menu.innerHTML = "";
    result.alts.forEach((alt, i) => {
        const b = document.createElement("button");
        b.type = "button";
        b.setAttribute("role", "menuitemradio");
        b.setAttribute("aria-checked", String(i === state.variant && state.selected === "vegetation"));
        b.style.setProperty("--sw", alt.color);
        b.classList.toggle("active", i === state.variant && state.selected === "vegetation");
        b.innerHTML = `<span class="dot"></span><span>${escapeHtml(alt.label)}` +
            `<small>${kmText(alt.route.length)} · ${pctText(alt.route.score)}</small></span>`;
        b.addEventListener("click", () => { activateVegetation(i, false); closeMenu(); });
        menu.appendChild(b);
    });
}

function placeMenu() {
    const btn = $("btn-itin-vegetation"), menu = getMenu();
    menu.style.left  = btn.offsetLeft + "px";
    menu.style.width = btn.offsetWidth + "px";
}

function openMenu()  { if (!result) return; renderMenu(); placeMenu(); getMenu().hidden = false; }
function closeMenu() { const m = $("itin-menu"); if (m) m.hidden = true; }
function toggleMenu() { const m = getMenu(); if (m.hidden) openMenu(); else closeMenu(); }

// Bouton végétation : tous les itinéraires s'affichent, celui choisi est mis en avant et décrit à gauche
function activateVegetation(index, withMenu) {
    if (!result) return;
    state.selected = "vegetation";
    state.variant  = Math.min(index, result.alts.length - 1);
    $("btn-itin-vegetation").classList.add("active");
    $("btn-itin-eau").classList.remove("active");

    const route = result.alts[state.variant].route;
    showRoutes(state.variant, true);
    updateEnvironment("vegetation", route);
    updateHealth(route);
    renderMenu();
    if (withMenu) openMenu();
}

// ─── ANIMATION DU TRACÉ (≈ 1 s) ────────────────────────────────────────────────

let animationId = 0;

// selected : index de l'itinéraire mis en avant (épais, au-dessus, animé) ; les autres restent visibles, plus fins.
// selected = null : aucun choix, seul le meilleur itinéraire végétation est affiché (l'eau s'y ajoutera plus tard).
function showRoutes(selected, animate) {
    const id  = ++animationId;
    const src = map.getSource("itineraire");
    if (!src || !result) return;
    const shown = selected === null ? [0] : result.alts.map((_, i) => i);

    const collection = partial => ({
        type: "FeatureCollection",
        features: shown.map(i => {
            const alt = result.alts[i];
            const isSel = i === selected;
            return {
                type: "Feature",
                properties: { color: alt.color, active: selected === null || isSel },
                geometry: { type: "LineString", coordinates: (isSel && partial) ? partial : alt.route.coords }
            };
        }).filter(f => f.geometry.coordinates.length >= 2)
    });

    if (!animate || selected === null || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        src.setData(collection(null));
        return;
    }

    const line  = turf.lineString(result.alts[selected].route.coords);
    const total = turf.length(line, { units: "meters" });
    const start = performance.now();

    const frame = now => {
        if (id !== animationId) return;               // une autre sélection a pris le relais
        const t    = Math.min(1, (now - start) / ANIMATION_MS);
        const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;

        if (t >= 1) { src.setData(collection(null)); return; }

        const dist = total * ease;
        src.setData(collection(dist > 0.5
            ? turf.lineSliceAlong(line, 0, dist, { units: "meters" }).geometry.coordinates : []));
        requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
}

function fitToRoutes(routes) {
    const coords = routes.flatMap(r => r.coords);
    const bbox = turf.bbox(turf.lineString(coords));
    // Marge à droite pour que le tracé et les marqueurs ne passent pas sous la légende fixe
    const w = map.getContainer().clientWidth;
    const padding = { top: 90, bottom: 70, left: 70, right: Math.min(230, Math.round(w * 0.28)) };
    map.fitBounds([[bbox[0], bbox[1]], [bbox[2], bbox[3]]], { padding, duration: 800 });
}

// ─── PANNEAU : ENVIRONNEMENT, COMPOSITION, SANTÉ ───────────────────────────────

function updateEnvironment(type, route) {
    $("env-section").hidden = false;

    // Barre : vert = tronçons végétalisés, blanc = urbain, pour tous les types d'itinéraire
    // (l'eau s'ajoutera en bleu quand les données existeront)
    const bar = $("env-bar");
    bar.innerHTML = "";

    const runs = [];
    route.steps.forEach(s => {
        const last = runs[runs.length - 1];
        if (last && last.vege === s.vege) last.length += s.length;
        else runs.push({ vege: s.vege, length: s.length });
    });
    runs.forEach(r => addBarSegment(bar, r.vege ? "seg-vert" : "seg-blanc", r.length));
    $("env-total").textContent = (route.length / 1000).toFixed(1).replace(".", ",") + " km";

    // Composition : végétation / urbain réels ; eau et mix végétation-eau en attente de données (0 %)
    const veg = Math.round(route.score * 100);
    renderTreemap({ veg, eau: 0, mix: 0, urbain: 100 - veg });
}

function addBarSegment(bar, cls, length) {
    const seg = document.createElement("span");
    seg.className = cls;
    seg.style.flex = String(length);
    bar.appendChild(seg);
}

// Deux rangées comme sur la maquette : [Végétation | Eau] au-dessus, [Mix | Urbain] en dessous.
// Les cellules à 0 % sont masquées.
function renderTreemap(parts) {
    const el = $("treemap");
    el.innerHTML = "";

    const rows = [
        [["Végétation", "veg"], ["Eau", "eau"]],
        [["Mix végétation / eau", "mix"], ["Urbain", "urbain"]]
    ];

    rows.forEach(cells => {
        const sum = cells.reduce((s, [, k]) => s + parts[k], 0);
        if (sum <= 0) return;

        const row = document.createElement("div");
        row.className = "tm-row";
        row.style.flex = String(sum);

        cells.forEach(([label, key]) => {
            if (parts[key] <= 0) return;
            const cell = document.createElement("div");
            cell.className = `tm-cell tm-${key}`;
            cell.style.flex = String(parts[key]);
            cell.innerHTML = `<span>${label}</span><strong>${parts[key]} %</strong>`;
            row.appendChild(cell);
        });
        el.appendChild(row);
    });
}

function setupWeightInput() {
    $("poids").addEventListener("input", e => {
        const w = parseFloat(e.target.value);
        state.weightKg = Number.isFinite(w) && w > 0 ? w : null;
        if (state.selected && result) updateHealth(result.alts[state.variant].route);
    });
}

function updateHealth(route) {
    const km   = route.length / 1000;
    const kg   = state.weightKg ?? DEFAULT_WEIGHT_KG;
    const kcal = Math.round(KCAL_PER_KG_PER_KM * kg * km);
    const pct  = Math.round(kcal / DAILY_KCAL_REF * 100);

    $("health-kcal").textContent = `Kcal dépensées : ${kcal}.`;
    $("health-pct").textContent  = `Représente ${pct} % de vos dépenses journalières en plus.`;
    $("health-note").textContent = state.weightKg
        ? ""
        : `Calculé pour ${DEFAULT_WEIGHT_KG} kg : renseignez votre poids sur la page d'accueil.`;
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
    const el = $("map-message");
    if (!el) return;
    clearTimeout(messageTimer);
    el.textContent = text;
    el.classList.toggle("info", info);
    el.hidden = false;
    if (durationMs > 0) messageTimer = setTimeout(hideMapMessage, durationMs);
}

function hideMapMessage() {
    clearTimeout(messageTimer);
    const el = $("map-message");
    if (el) el.hidden = true;
}

function escapeHtml(str) {
    return str.replace(/[&<>"']/g, c => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
}
