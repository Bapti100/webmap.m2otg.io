// ─── CONFIGURATION ─────────────────────────────────────────────────────────────

const DATA_DIR = "./donee_emprise/";
const FILES = {
    // Export du Colab (sortie/troncons_classes.geojson) à copier dans donee_emprise
    troncons: DATA_DIR + "troncons_classes.geojson",
    ems:      DATA_DIR + "ems_limite.geojson"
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
const ROUTE_COLORS = { vegetation: "#378042", eau: "#11BCF2", bruit: "#8E44AD", vegeeau: "#5E052A", rapide: "#3a3d47" };   // A → B

// Couleurs des itinéraires : 1er / 2e / 3e « végétation », « eau », « calme (bruit) », « végé & eau »
const VEG_COLORS     = ["#378042", "#16701E", "#055E0C"];
const EAU_COLORS     = ["#11BCF2", "#78E1FF", "#007296"];
const BRUIT_COLORS   = ["#8E44AD", "#B370CF", "#5B2C6F"];
const VEGEEAU_COLORS = ["#5E052A", "#944060", "#BF7894"];

// loops.js est chargé ici : pas besoin de modifier index.html
if (typeof Loops === "undefined") {
    const sc = document.createElement("script");
    sc.src = "loops.js";
    document.head.appendChild(sc);
}
// Mode boucle : 4 boutons (végétation, eau, calme, végé & eau) avec menu de 3 boucles ; A → B : 5 boutons.
// Style ajouté ici pour ne pas toucher au CSS.
{
    const st = document.createElement("style");
    st.textContent = `
        .itineraires-bar { position: relative; }
        .itineraires-bar #btn-itin-rapide { order: 99; }
        .ems-mask {
            position: absolute; inset: 0; pointer-events: none;
            --mask-veil: rgba(255, 255, 255, 0.55);   /* éclaircissement de l'extérieur */
            --mask-shadow: rgba(62, 92, 70, 0.75);    /* couleur de l'ombre à la limite */
            --mask-shadow-width: 36px;                /* largeur de l'ombre */
            --mask-shadow-blur: 11px;                 /* douceur du dégradé */
            background: var(--mask-veil);
        }
        .ems-mask[hidden] { display: none; }
        .ems-mask svg {
            width: 100%; height: 100%; display: block; overflow: visible;
            filter: blur(var(--mask-shadow-blur));
        }
        .ems-mask path {
            fill: none; stroke: var(--mask-shadow);
            stroke-width: var(--mask-shadow-width); stroke-linejoin: round;
        }
        html.dark .ems-mask { --mask-veil: rgba(20, 22, 28, 0.55); --mask-shadow: rgba(0, 0, 0, 0.8); }
        .itineraires-bar[data-mode="loop"] #btn-itin-rapide { display: none; }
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
        .itin-menu button.active { border-color: var(--sw, #8B9E8A); background: #F7F7F4; font-weight: 700; }
        .itin-menu .dot { flex: 0 0 14px; height: 14px; border-radius: 50%; background: var(--sw, #8B9E8A); }
        .itin-menu small { display: block; font-size: 0.68rem; font-weight: 400; color: #7a7d86; }`;
    document.head.appendChild(st);
}

const ANIMATION_MS = 1000;           // durée d'apparition du tracé

// Estimation de la dépense énergétique (marche) : valeurs indicatives
const ACTIVITY_RATES = { marche: 0.75, course: 1.0 };
const DAILY_KCAL_REF = { default: 2000, homme: 2500, femme: 2000 };
const DEFAULT_WEIGHT = { default: 70, homme: 70, femme: 60 };
const RECENT_ADDR_KEY = "itineraire_recent_addresses";
const THEME_KEY       = "itineraire_dark_mode";

let map;
let graph  = null;                   // graphe de routage (routing.js)
let result = null;                   // { fastest, vegetation, ... } pour le trajet courant

const state = {
    mode:     "ab",                  // "ab" (départ → arrivée) | "loop" (boucle, Loops.computeLoops)
    selected: null,                  // "vegetation" | "eau" | "rapide" | "vegeeau" | null
    variant:  0                      // boucle choisie dans le menu (index dans result.groups[selected])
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
                },
                satellite: {
                    type: "raster",
                    tiles: ["https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}"],
                    tileSize: 256,
                    maxzoom: 20,
                    attribution: '&copy; Google'
                }
            },
            layers: [
                { id: "osm", type: "raster", source: "osm", layout: { visibility: "visible" }, paint: { "raster-saturation": -0.2, "raster-contrast": -0.1 } },
                { id: "satellite", type: "raster", source: "satellite", layout: { visibility: "none" } }
            ]
        },
        center: DEFAULT_CENTER,
        zoom: DEFAULT_ZOOM,
        customAttribution: "Crédits : G. CICHON, B. FANTOU, S. MEYER, M2OTG",   // crédits affichés à côté de « © OpenStreetMap »
        dragRotate: false                 // le nord reste en haut (flèche du nord fixe)
    });
    map.touchZoomRotate.disableRotation();

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-left");
    map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");

    map.on("load", loadData);

    setupPages();
    setupDataDialog();
    setupMapControls();
    setupThemeToggle();
    setupModeSwitch();
    setupPickButtons();
    setupAddressSearch();
    setupItineraryButtons();
    setupExportButton();
    setupLoopSlider();
    setupDetourControls();
    setupHealthInputs();
    updateLegend();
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
        // « ems-outline » (case de index.html) pilote le masque hors EMS
        if (id === "ems-outline") { if (emsMask) emsMask.hidden = !box.checked; return; }
        if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", visibility);
    });
    // Le liseré blanc est partagé par « Routes » et « Chemins » : visible si l'un des deux l'est
    const routesOn  = document.querySelector('[data-layers="routes-roads"]').checked;
    const cheminsOn = document.querySelector('[data-layers="routes-chemins"]').checked;
    const anyRoutes = routesOn || cheminsOn;
    if (map.getLayer("routes-casing")) {
        map.setLayoutProperty("routes-casing", "visibility", anyRoutes ? "visible" : "none");
    }
    syncTronconsButton(anyRoutes);
}

// ─── CONTRÔLES SUR LA CARTE (fond de carte + couche tronçons) ──────────────────

function syncTronconsButton(visible) {
    const btn = $("btn-toggle-troncons");
    if (!btn) return;
    btn.setAttribute("aria-pressed", String(visible));
    btn.title = visible ? "Masquer la couche des tronçons" : "Afficher la couche des tronçons";
}

let basemapMode = "osm";

function setBasemap(mode) {
    basemapMode = mode;
    if (map) {
        if (map.getLayer("osm"))       map.setLayoutProperty("osm",       "visibility", mode === "osm" ? "visible" : "none");
        if (map.getLayer("satellite")) map.setLayoutProperty("satellite", "visibility", mode === "satellite" ? "visible" : "none");
    }
    const btn = $("btn-toggle-basemap");
    if (!btn) return;
    const labels = { osm: "Fond : OSM", satellite: "Fond : Satellite" };
    const nextTips = { osm: "Passer au fond Google Satellite", satellite: "Passer au fond OpenStreetMap" };
    btn.setAttribute("aria-pressed", String(mode !== "osm"));
    btn.textContent = labels[mode];
    btn.title = nextTips[mode];
}

function setupMapControls() {
    const btnTroncons = $("btn-toggle-troncons");
    if (btnTroncons) {
        btnTroncons.addEventListener("click", () => {
            const next = btnTroncons.getAttribute("aria-pressed") !== "true";
            document.querySelectorAll('[data-layers="routes-roads"], [data-layers="routes-chemins"]').forEach(box => {
                box.checked = next;
                applyLayerToggle(box);
            });
        });
    }

    const btnBasemap = $("btn-toggle-basemap");
    if (btnBasemap) {
        const order = ["osm", "satellite"];
        btnBasemap.addEventListener("click", () => {
            const next = order[(order.indexOf(basemapMode) + 1) % order.length];
            setBasemap(next);
        });
    }
}

function applyTheme(dark) {
    document.documentElement.classList.toggle("dark", dark);
    try { localStorage.setItem(THEME_KEY, dark ? "1" : "0"); } catch {}
    document.querySelectorAll(".btn-theme-sync").forEach(btn => {
        btn.setAttribute("aria-pressed", String(dark));
        if (btn.id === "btn-theme-hero") btn.textContent = dark ? "Mode clair" : "Mode sombre";
        else btn.title = dark ? "Passer en mode clair" : "Activer le mode sombre";
    });
}

function setupThemeToggle() {
    let initial = false;
    try { initial = localStorage.getItem(THEME_KEY) === "1"; } catch {}
    applyTheme(initial);
    document.querySelectorAll(".btn-theme-sync").forEach(btn => {
        btn.addEventListener("click", () => applyTheme(!document.documentElement.classList.contains("dark")));
    });
}

// ─── CHARGEMENT DES DONNÉES ────────────────────────────────────────────────────

async function fetchGeoJSON(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url} : HTTP ${response.status}`);
    return response.json();
}

async function loadData() {
    try {
        const [troncons, ems] = await Promise.all([
            fetchGeoJSON(FILES.troncons),
            fetchGeoJSON(FILES.ems).catch(err => { console.warn("Emprise EMS non chargée :", err); return null; })
        ]);

        warnIfNotWGS84(troncons, "tronçons");
        if (ems) warnIfNotWGS84(ems, "emprise EMS");

        graph = Routing.buildGraph(troncons, GRAPH_OPTIONS);
        const stats = `Réseau chargé : ${graph.edges.length} tronçons, ${graph.nodes.length} nœuds ` +
                      `(${graph.skipped} ignorés, ${graph.nComponents} réseau(x) connexe(s)).`;
        console.info(stats);
        $("data-stats").textContent = stats;

        if (ems) addEmsMask(ems);
        map.addSource("routes", { type: "geojson", data: troncons });

        addRoutesLayers();
        addItineraryLayers();
        setupMapClicks();

        // Applique l'état des cases cochées avant le chargement
        document.querySelectorAll("#dialog-data input[data-layers]").forEach(applyLayerToggle);

        fitToData(ems || troncons, troncons);
    } catch (error) {
        console.error("Erreur de chargement des données :", error);
        showMapMessage(
            "Impossible de charger les données. " +
            "Vérifie que « troncons_classes.geojson » est dans « donee_emprise » " +
            "et que la page est ouverte via un serveur local (ex. : python -m http.server) " +
            "et non en double-cliquant sur index.html."
        );
    }
}

// ─── COUCHES ───────────────────────────────────────────────────────────────────

// Masque hors EMS, façon plugin « Mask » de QGIS : extérieur éclairci + ombre en dégradé le long de la limite.
// Le clip-path (percé à l'emplacement des communes) ne laisse voir que la moitié extérieure de l'ombre.
// Recalculé à chaque déplacement de la carte.
let emsMask = null;

function emsOuterRings(geojson) {
    const polys = [], lines = [];
    turf.flattenEach(geojson, f => {
        const t = f.geometry && f.geometry.type;
        if (t === "Polygon") polys.push(turf.polygon(f.geometry.coordinates));
        else if (t === "LineString") lines.push(turf.lineString(f.geometry.coordinates));
    });
    if (!polys.length && lines.length) {
        try { polys.push(...turf.polygonize(turf.featureCollection(lines)).features); }
        catch (err) { console.warn("Limites EMS non polygonisables :", err); }
    }
    if (!polys.length) return [];

    // Fusion des communes en une seule emprise (pas de limites internes)
    let parts = polys;
    try {
        const merged = polys.reduce((acc, p) => turf.union(acc, p));
        parts = turf.flatten(merged).features;
    } catch (err) {
        console.warn("Fusion des communes impossible, masque par commune :", err);
    }
    // Anneaux extérieurs seulement : les micro-trous entre communes sont ignorés
    return parts.map(p => p.geometry.coordinates[0]);
}

function addEmsMask(ems) {
    const rings = emsOuterRings(ems);
    if (!rings.length) { console.warn("Aucun polygone dans l'emprise EMS : masque non créé."); return; }

    emsMask = document.createElement("div");
    emsMask.className = "ems-mask";
    emsMask.setAttribute("aria-hidden", "true");
    emsMask.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg"><path/></svg>';
    const outline = emsMask.querySelector("path");
    map.getCanvas().after(emsMask);          // au-dessus de la carte, sous les marqueurs

    const update = () => {
        const { clientWidth: w, clientHeight: h } = map.getContainer();
        let d = "";
        for (const ring of rings) {
            d += ring.map((c, i) => {
                const p = map.project([c[0], c[1]]);
                return `${i ? "L" : "M"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
            }).join("") + "Z";
        }
        outline.setAttribute("d", d);
        emsMask.style.clipPath = `path(evenodd, "M-10 -10H${w + 10}V${h + 10}H-10Z${d}")`;
    };
    map.on("move", update);
    map.on("resize", update);
    update();
}

function addRoutesLayers() {
    const isChemin = ["==", ["get", "nature"], "Chemin"];

    map.addLayer({
        id: "routes-casing", type: "line", source: "routes",
        layout: { "line-cap": "round", "line-join": "round", visibility: "none" },
        paint: {
            "line-color": "#F7F7F4",
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1.5, 14, 4, 18, 9],
            "line-opacity": 0.8
        }
    });
    map.addLayer({
        id: "routes-roads", type: "line", source: "routes",
        filter: ["!", isChemin],
        layout: { "line-cap": "round", "line-join": "round", visibility: "none" },
        paint: {
            "line-color": "#23262F",
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.6, 14, 2, 18, 5]
        }
    });
    map.addLayer({
        id: "routes-chemins", type: "line", source: "routes",
        filter: isChemin,
        layout: { "line-cap": "butt", "line-join": "round", visibility: "none" },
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
    const itinLayers = ["itineraire-line", "itineraire-casing", "itineraire-line-off", "itineraire-casing-off"];
    const clickable  = ["routes-roads", "routes-chemins"];

    map.on("click", e => {
        if (pick.mode) { handlePick(e.lngLat); return; }

        const box = [[e.point.x - 5, e.point.y - 5], [e.point.x + 5, e.point.y + 5]];
        const itinHits = map.queryRenderedFeatures(box, { layers: itinLayers });
        if (itinHits.length && result) {
            const hit = itinHits.find(f => f.properties.group !== state.selected || Number(f.properties.idx) !== state.variant) || itinHits[0];
            const g = hit.properties.group;
            const i = Number(hit.properties.idx) || 0;
            if (g && groupAlts(g).length) {
                if (state.selected !== g || state.variant !== i) activateGroup(g, i, false);
                return;
            }
        }

        const features = map.queryRenderedFeatures(box, { layers: clickable });
        if (!features.length) return;

        new maplibregl.Popup({ maxWidth: "260px" })
            .setLngLat(e.lngLat)
            .setHTML(buildRoutePopup(features[0].properties))
            .addTo(map);
    });

    map.on("mousemove", e => {
        if (pick.mode) return;
        const box = [[e.point.x - 5, e.point.y - 5], [e.point.x + 5, e.point.y + 5]];
        const over = map.queryRenderedFeatures(box, { layers: [...itinLayers, ...clickable] }).length > 0;
        map.getCanvas().style.cursor = over ? "pointer" : "";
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
    $("btn-itin-vegetation").closest(".itineraires-bar").dataset.mode = mode;

    if (pick.markers.arrivee) pick.markers.arrivee.getElement().style.display = mode === "ab" ? "" : "none";
    if (pick.mode === "arrivee" && mode === "loop") stopPick();

    clearRoutes();
    computeIfReady();
}

function setupLoopSlider() {
    const slider = $("distance");
    const valEl  = $("distance-val");
    let lastKm = Math.round(parseFloat(slider.value));
    let timer  = null;

    const syncLabel = () => {
        const km = Math.round(parseFloat(slider.value));
        if (valEl) valEl.textContent = `${km} km`;
        return km;
    };
    syncLabel();

    const triggerCompute = () => {
        clearTimeout(timer);
        const km = syncLabel();
        if (km === lastKm) return;
        lastKm = km;
        if (state.mode === "loop") { clearRoutes(); computeIfReady(); }
    };

    slider.addEventListener("input", () => {
        syncLabel();
        clearTimeout(timer);
        timer = setTimeout(triggerCompute, 250);
    });
    slider.addEventListener("change", triggerCompute);
}

// Détour imposé (en km) quand l'interrupteur est actif ; null = automatique (tolérance dégressive)
function getDetourKm() {
    const toggle = $("detour-toggle");
    if (!toggle || toggle.getAttribute("aria-checked") !== "true") return null;
    return parseFloat($("detour-slider").value);
}

function setupDetourControls() {
    const toggle = $("detour-toggle");
    const slider = $("detour-slider");
    const valEl  = $("detour-val");
    if (!toggle || !slider || !valEl) return;

    let timer = null;
    const syncUI = () => {
        const on = toggle.getAttribute("aria-checked") === "true";
        slider.disabled = !on;
        valEl.textContent = on ? `${Math.round(parseFloat(slider.value))} km` : "Auto";
    };
    syncUI();

    toggle.addEventListener("click", () => {
        const next = toggle.getAttribute("aria-checked") !== "true";
        toggle.setAttribute("aria-checked", String(next));
        syncUI();
        if (state.mode === "ab") computeIfReady();
    });

    slider.addEventListener("input", () => {
        syncUI();
        if (toggle.getAttribute("aria-checked") !== "true") return;
        clearTimeout(timer);
        timer = setTimeout(() => { if (state.mode === "ab") computeIfReady(); }, 400);   // calcul plus lourd qu'en mode auto
    });
    slider.addEventListener("change", () => {
        clearTimeout(timer);
        if (toggle.getAttribute("aria-checked") === "true" && state.mode === "ab") computeIfReady();
    });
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

    if (!pick.markers[kind]) {
        const marker = new maplibregl.Marker({ color: MARKER_COLORS[kind], draggable: true })
            .setLngLat([node.lon, node.lat])
            .addTo(map);
        marker.getElement().title = "Glisser pour déplacer ce point";
        marker.on("dragstart", () => {
            if (pick.mode) stopPick();
            closeMenu();
        });
        marker.on("dragend", () => {
            const { lng, lat } = marker.getLngLat();
            const newSnap = snapOrWarn(lng, lat);
            if (!newSnap) {
                const prev = graph.nodes[pick.nodes[kind]];
                if (prev) marker.setLngLat([prev.lon, prev.lat]);
                return;
            }
            applyPoint(kind, newSnap, null);
        });
        pick.markers[kind] = marker;
    } else {
        pick.markers[kind].setLngLat([node.lon, node.lat]);
    }
    if (kind === "arrivee") pick.markers[kind].getElement().style.display = state.mode === "ab" ? "" : "none";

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

function loadRecentAddresses() {
    try {
        const raw = localStorage.getItem(RECENT_ADDR_KEY);
        const arr = raw ? JSON.parse(raw) : [];
        return Array.isArray(arr) ? arr : [];
    } catch { return []; }
}

function saveRecentAddress(entry) {
    if (!entry || !entry.label || !Number.isFinite(entry.lon) || !Number.isFinite(entry.lat)) return;
    const list = loadRecentAddresses().filter(r => r.label !== entry.label);
    list.unshift({ label: entry.label, context: entry.context || "", lon: entry.lon, lat: entry.lat });
    try { localStorage.setItem(RECENT_ADDR_KEY, JSON.stringify(list.slice(0, 5))); } catch {}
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

    const render = (header = "") => {
        list.innerHTML = "";
        if (header) {
            const h = document.createElement("li");
            h.className = "status";
            h.textContent = header;
            list.appendChild(h);
        }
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

    const optionItems = () => [...list.querySelectorAll('li[role="option"]')];

    const setActive = i => {
        active = i;
        const opts = optionItems();
        opts.forEach((li, j) => li.classList.toggle("active", j === i));
        if (i >= 0 && opts[i]) {
            input.setAttribute("aria-activedescendant", `sugg-${kind}-${i}`);
            opts[i].scrollIntoView({ block: "nearest" });
        } else {
            input.removeAttribute("aria-activedescendant");
        }
    };

    const showRecents = () => {
        const recents = loadRecentAddresses();
        if (!recents.length) { close(); return; }
        suggestions = recents;
        render("Adresses récentes");
    };

    const choose = i => {
        const s = suggestions[i];
        if (!s) return;
        saveRecentAddress(s);
        close();
        usePoint(kind, s.lon, s.lat, s.label);
    };

    const runSearch = async () => {
        const text = input.value;
        const myId = ++requestId;
        abortCtl?.abort();
        abortCtl = new AbortController();

        if (!text.trim()) { showRecents(); return; }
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
        if (!input.value.trim()) { showRecents(); return; }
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
            if (input.value.trim().length < Geocoding.MIN_CHARS) return;
            if (!suggestions.length) await runSearch();   // Entrée avant la fin du délai : on lance tout de suite
            if (suggestions.length) choose(0);            // sinon : première suggestion
        }
    });

    input.addEventListener("blur", () => setTimeout(close, 120));
    input.addEventListener("focus", () => {
        if (pick.mode) stopPick();
        if (!input.value.trim()) showRecents();
    });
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

// Curseur continu de 2 à 15 km (valeur arrondie au kilomètre)
const loopLengthM = () => Math.round(parseFloat($("distance").value)) * 1000;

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
            groups: {
                vegetation: loops.vegetations.map((route, i) => ({ route, color: VEG_COLORS[i], label: `Boucle végétation ${i + 1}` })),
                eau:        loops.waters.map((route, i) => ({ route, color: EAU_COLORS[i], label: `Boucle eau ${i + 1}` })),
                bruit:      (loops.noises || []).map((route, i) => ({ route, color: BRUIT_COLORS[i], label: `Boucle calme ${i + 1}` })),
                vegeeau:    loops.vegeWaters.map((route, i) => ({ route, color: VEGEEAU_COLORS[i], label: `Boucle végé & eau ${i + 1}` })),
                rapide:     []
            }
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

    const detourKm = getDetourKm();
    if (detourKm !== null) { computeDetourIfReady(depart, arrivee, detourKm); return; }

    const res = Routing.computeRoutes(graph, depart, arrivee);
    if (!res) {
        result = null;
        clearRoutes();
        showMapMessage("Aucun chemin entre ces deux points dans le réseau chargé.", 4000);
        return;
    }

    // A → B : végétation, eau (si présente), calme, végé & eau (si eau présente) et le plus rapide
    result = {
        loop: false,
        groups: {
            vegetation: [{ route: res.vegetation, color: ROUTE_COLORS.vegetation, label: "Végétation" }],
            eau:        res.water ? [{ route: res.water, color: ROUTE_COLORS.eau, label: "Eau" }] : [],
            bruit:      res.noise ? [{ route: res.noise, color: ROUTE_COLORS.bruit, label: "Moins de bruit" }] : [],
            vegeeau:    res.vegeWater ? [{ route: res.vegeWater, color: ROUTE_COLORS.vegeeau, label: "Végé & eau" }] : [],
            rapide:     [{ route: res.fastest, color: ROUTE_COLORS.rapide, label: "Le plus rapide" }]
        }
    };
    afterCompute();
}

// Détour imposé : l'itinéraire végétation (et eau) fait « plus court + N km » (± 2 %), avec le maximum de végétation (voir loops.js)
let detourToken = 0, detourPending = false;
function computeDetourIfReady(depart, arrivee, km) {
    if (typeof Loops === "undefined") { showMapMessage("loops.js n'est pas chargé.", 4000); return; }
    const token = ++detourToken;
    detourPending = true;
    showMapMessage("Calcul de l'itinéraire avec détour…", 0, true);
    setTimeout(() => {                                    // laisse le navigateur afficher le message
        if (token !== detourToken) return;                // un choix plus récent a pris le relais
        detourPending = false;
        const d = Loops.computeDetour(graph, depart, arrivee, km * 1000);
        if (!d) { result = null; clearRoutes(); showMapMessage("Aucun chemin entre ces deux points dans le réseau chargé.", 4000); return; }
        console.info("Détour imposé :", d.stats);
        const plus = r => ` (+${kmText(r.detour)})`;
        result = {
            loop: false,
            groups: {
                vegetation: [{ route: d.vegetation, color: ROUTE_COLORS.vegetation, label: "Végétation" + plus(d.vegetation) }],
                eau:        d.water ? [{ route: d.water, color: ROUTE_COLORS.eau, label: "Eau" + plus(d.water) }] : [],
                bruit:      d.noise ? [{ route: d.noise, color: ROUTE_COLORS.bruit, label: "Moins de bruit" + plus(d.noise) }] : [],
                vegeeau:    d.vegeWater ? [{ route: d.vegeWater, color: ROUTE_COLORS.vegeeau, label: "Végé & eau" + plus(d.vegeWater) }] : [],
                rapide:     [{ route: d.fastest, color: ROUTE_COLORS.rapide, label: "Le plus rapide" }]
            }
        };
        afterCompute();
        const got = d.vegetation.detour;
        if (Math.abs(got - km * 1000) > d.tolerance) {
            showMapMessage(`Détour obtenu : +${kmText(got)} (demandé : ${km} km). Le réseau ne permet pas mieux ici.`, 5000);
        } else hideMapMessage();
    }, 30);
}

function resetSelectionUI() {
    state.selected = null;
    state.variant  = 0;
    closeMenu();
    document.querySelectorAll("#page-calc .itin-btn").forEach(b => b.classList.remove("active"));
    $("env-section").hidden = true;
    updateHealth(null);
    updateExportButton();
    updateLegend();
}

// Après un calcul : met à jour les boutons et affiche le meilleur itinéraire de chaque catégorie
function afterCompute() {
    resetSelectionUI();
    updateItineraryButtons(result);
    showRoutes(null, 0, false);
    fitToRoutes(shownItems(null).map(it => it.alt.route));
    updateLegend();
}

const groupAlts = g => (result && result.groups[g]) || [];

function clearRoutes() {
    result = null;
    detourToken++;                                    // annule un calcul de détour en attente
    if (detourPending) { detourPending = false; hideMapMessage(); }
    animationId++;                                    // interrompt une animation en cours
    map.getSource?.("itineraire") && map.getSource("itineraire").setData(emptyCollection());
    resetSelectionUI();

    const idle = state.mode === "loop" ? "Place le point de départ" : "Place le départ et la destination";
    ["vegetation", "eau", "bruit", "rapide", "vegeeau"].forEach(type => {
        const btn = $(`btn-itin-${type}`);
        btn.disabled = true;
        btn.querySelector("small").textContent = ((type === "eau" || type === "vegeeau") && !(graph && graph.hasWater))
            ? "Données eau à venir"
            : (type === "bruit" && !(graph && graph.hasNoise))
            ? "Données bruit à venir"
            : idle;
    });
}

// ─── BOUTONS DES ITINÉRAIRES ───────────────────────────────────────────────────

function setupItineraryButtons() {
    $("btn-itin-vegetation").closest(".itineraires-bar").dataset.mode = state.mode;

    ["vegetation", "eau", "bruit", "rapide", "vegeeau"].forEach(g => {
        $(`btn-itin-${g}`).addEventListener("click", () => {
            if (!result || !groupAlts(g).length) return;
            if (state.selected !== g) activateGroup(g, 0, true);   // 1er clic : on met ce groupe en avant (+ menu en mode boucle)
            else if (result.loop) toggleMenu(g);                   // clics suivants : menu des 3 boucles
        });
    });

    // le menu se ferme au clic ailleurs ou sur Échap
    document.addEventListener("click", e => {
        if (!e.target.closest("#itin-menu") && !e.target.closest(".itin-btn")) closeMenu();
    });
    document.addEventListener("keydown", e => { if (e.key === "Escape") closeMenu(); });
}

const kmText     = m => (m / 1000).toFixed(1).replace(".", ",") + " km";
const pctVege    = r => Math.round((r.classScoreVege ?? r.score) * 100) + " % de végétation";
const pctEau     = r => Math.round((r.classScoreEau ?? r.scoreEau) * 100) + " % d'eau";
const pctVegeEau = r => `${Math.round((r.classScoreVege ?? r.score) * 100)} % végé · ${Math.round((r.classScoreEau ?? r.scoreEau ?? 0) * 100)} % eau`;
const dbText     = r => (r.avgBruit ?? 0).toFixed(1).replace(".", ",") + " dB moy.";

function updateItineraryButtons(res) {
    const info = (g, metric) => {
        const alts = groupAlts(g);
        const btn = $(`btn-itin-${g}`);
        if (!alts.length) {
            btn.disabled = true;
            btn.classList.remove("active");
            if (g === "eau" || g === "vegeeau") {
                btn.querySelector("small").textContent = (graph && graph.hasWater)
                    ? "Pas d'eau à proximité (0 %)"
                    : "Données eau à venir";
            } else if (g === "bruit") {
                btn.querySelector("small").textContent = "Données bruit à venir";
            }
            return;
        }
        const n = alts.length;
        const r = alts[0].route;
        setButtonInfo(g, `${kmText(r.length)} · ${metric(r)}` + (res.loop ? ` · ${n} boucle${n > 1 ? "s" : ""}` : ""));
    };
    info("vegetation", pctVege);
    info("eau", pctEau);
    info("bruit", dbText);
    info("rapide", pctVege);
    info("vegeeau", pctVegeEau);
}

function setButtonInfo(type, text) {
    const btn = $(`btn-itin-${type}`);
    btn.disabled = false;
    btn.querySelector("small").textContent = text;
}

// ─── MENU DES BOUCLES (au-dessus du bouton cliqué, mode boucle seulement) ──────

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

function renderMenu(group) {
    const menu = getMenu();
    menu.dataset.group = group;
    menu.innerHTML = "";
    const pct = group === "eau" ? pctEau : group === "vegeeau" ? pctVegeEau : group === "bruit" ? dbText : pctVege;
    groupAlts(group).forEach((alt, i) => {
        const on = state.selected === group && i === state.variant;
        const b = document.createElement("button");
        b.type = "button";
        b.setAttribute("role", "menuitemradio");
        b.setAttribute("aria-checked", String(on));
        b.style.setProperty("--sw", alt.color);
        b.classList.toggle("active", on);
        b.innerHTML = `<span class="dot"></span><span>${escapeHtml(alt.label)}` +
            `<small>${kmText(alt.route.length)} · ${pct(alt.route)}</small></span>`;
        b.addEventListener("click", () => { activateGroup(group, i, false); closeMenu(); });
        menu.appendChild(b);
    });
}

function openMenu(group) {
    if (!result || !result.loop) return;
    const btn = $(`btn-itin-${group}`), menu = getMenu();
    renderMenu(group);
    menu.style.left  = btn.offsetLeft + "px";
    menu.style.width = btn.offsetWidth + "px";
    menu.hidden = false;
}
function closeMenu() { const m = $("itin-menu"); if (m) m.hidden = true; }
function toggleMenu(group) {
    const m = getMenu();
    if (m.hidden || m.dataset.group !== group) openMenu(group); else closeMenu();
}

// Met en avant un itinéraire : tracé (animé), panneau de gauche (environnement, composition, kcal)
function activateGroup(group, index, withMenu) {
    const alts = groupAlts(group);
    if (!alts.length) return;
    state.selected = group;
    state.variant  = Math.min(index, alts.length - 1);
    document.querySelectorAll("#page-calc .itin-btn").forEach(b => b.classList.toggle("active", b.dataset.type === group));

    const route = alts[state.variant].route;
    showRoutes(group, state.variant, true);
    updateEnvironment(group, route);
    updateHealth(route);
    updateExportButton();
    updateLegend();
    if (result.loop) { renderMenu(group); if (withMenu) openMenu(group); }
}

const LEGEND_AB_META = [
    ["vegetation", ROUTE_COLORS.vegetation, "Itinéraire végétation"],
    ["eau",        ROUTE_COLORS.eau,        "Itinéraire eau"],
    ["bruit",      ROUTE_COLORS.bruit,      "Itinéraire calme"],
    ["vegeeau",    ROUTE_COLORS.vegeeau,    "Itinéraire végé & eau"],
    ["rapide",     ROUTE_COLORS.rapide,     "Itinéraire rapide"]
];

const LEGEND_LOOP_META = [
    ["vegetation", VEG_COLORS[0],     "Itinéraire végétation"],
    ["eau",        EAU_COLORS[0],     "Itinéraire eau"],
    ["bruit",      BRUIT_COLORS[0],   "Itinéraire calme"],
    ["vegeeau",    VEGEEAU_COLORS[0], "Itinéraire végé & eau"]
];

function updateLegend() {
    const el = $("map-legend");
    if (!el) return;
    el.innerHTML = "";

    const addRow = (colors, label) => {
        const row = document.createElement("div");
        row.className = "legend-row";
        const lines = document.createElement("span");
        lines.className = "legend-lines";
        lines.setAttribute("aria-hidden", "true");
        colors.forEach(c => {
            const i = document.createElement("i");
            i.style.background = c;
            lines.appendChild(i);
        });
        row.appendChild(lines);
        row.appendChild(document.createTextNode(label));
        el.appendChild(row);
    };

    if (state.mode === "loop") {
        if (state.selected && result && groupAlts(state.selected).length) {
            groupAlts(state.selected).forEach(alt => addRow([alt.color], alt.label));
            return;
        }
        const entries = result
            ? LEGEND_LOOP_META.filter(([g]) => groupAlts(g).length)
            : LEGEND_LOOP_META;
        entries.forEach(([, color, label]) => addRow([color], label));
        return;
    }

    const entries = result
        ? LEGEND_AB_META.filter(([g]) => groupAlts(g).length)
        : LEGEND_AB_META;
    entries.forEach(([, color, label]) => addRow([color], label));
}

// ─── ANIMATION DU TRACÉ (≈ 1 s) ────────────────────────────────────────────────

let animationId = 0;

// Itinéraires dessinés :
//  · A → B : le meilleur de chaque groupe, tous en même temps ;
//  · boucle : sans choix, les 3 meilleurs (végétation, eau, végé & eau) ; avec un choix, les 3 boucles du groupe choisi.
// Celui qui est sélectionné est épais et animé ; les autres restent visibles, plus fins et atténués.
function shownItems(selGroup) {
    const items = [];
    const add = (g, i) => items.push({ group: g, idx: i, alt: groupAlts(g)[i] });
    if (result.loop && selGroup) groupAlts(selGroup).forEach((_, i) => add(selGroup, i));
    else ["vegetation", "eau", "bruit", "rapide", "vegeeau"].forEach(g => { if (groupAlts(g).length) add(g, 0); });
    return items;
}

function showRoutes(selGroup, selIdx, animate) {
    const id  = ++animationId;
    const src = map.getSource("itineraire");
    if (!src || !result) return;
    const items = shownItems(selGroup);
    const isSel = it => it.group === selGroup && it.idx === selIdx;

    const collection = partial => ({
        type: "FeatureCollection",
        features: items.map(it => ({
            type: "Feature",
            properties: {
                color: it.alt.color,
                active: selGroup === null || isSel(it),
                group: it.group,
                idx: it.idx
            },
            geometry: { type: "LineString", coordinates: (partial && isSel(it)) ? partial : it.alt.route.coords }
        })).filter(f => f.geometry.coordinates.length >= 2)
    });

    const sel = items.find(isSel);
    if (!animate || !sel || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        src.setData(collection(null));
        return;
    }

    const line  = turf.lineString(sel.alt.route.coords);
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

const ENV_META = {
    veg:    { cls: "seg-vert",  label: "Végétation" },
    eau:    { cls: "seg-bleu",  label: "Eau" },
    mix:    { cls: "seg-mix",   label: "Mix végé / eau" },
    urbain: { cls: "seg-blanc", label: "Urbain" }
};

function stepCategory(step) {
    const cat = (step.classeGeneral || (step.vege ? "vege" : "autre")).toLowerCase();
    if (cat === "vege") return "veg";
    if (cat === "eau") return "eau";
    if (cat === "vegeeau" || cat === "vege_eau" || cat === "vege-eau") return "mix";
    return "urbain";
}

function updateEnvironment(type, route) {
    $("env-section").hidden = false;

    // Barre : végétation (vert), eau (bleu), mix végé/eau (dégradé), urbain (blanc)
    const bar = $("env-bar");
    bar.innerHTML = "";

    const runs = [];
    route.steps.forEach(s => {
        const cat = stepCategory(s);
        const last = runs[runs.length - 1];
        if (last && last.cat === cat) last.length += s.length;
        else runs.push({ cat, length: s.length });
    });
    runs.forEach(r => addBarSegment(bar, ENV_META[r.cat], r.length));
    $("env-total").textContent = (route.length / 1000).toFixed(1).replace(".", ",") + " km";

    // Composition (treemap) calculée à partir du champ « classe_general » : autre / eau / vege / vegeeau
    renderTreemap(computeTreemapParts(route));
}

function computeTreemapParts(route) {
    const totals = { veg: 0, eau: 0, mix: 0, urbain: 0 };
    let totalLen = 0;

    for (const s of route.steps || []) {
        const len = s.length || 0;
        totalLen += len;
        totals[stepCategory(s)] += len;
    }

    if (totalLen <= 0) return { veg: 0, eau: 0, mix: 0, urbain: 100 };

    const keys = ["veg", "eau", "mix", "urbain"];
    const exact = keys.map(k => ({ k, pct: (100 * totals[k]) / totalLen }));
    const rounded = {};
    let sum = 0;
    for (const item of exact) {
        const floor = Math.floor(item.pct);
        rounded[item.k] = floor;
        sum += floor;
    }
    exact.sort((a, b) => (b.pct - Math.floor(b.pct)) - (a.pct - Math.floor(a.pct)));
    for (let i = 0; i < 100 - sum; i++) {
        rounded[exact[i % exact.length].k]++;
    }
    return rounded;
}

function addBarSegment(bar, meta, length) {
    const seg = document.createElement("span");
    seg.className = meta.cls;
    seg.style.flex = String(length);
    seg.title = `${meta.label} (${Math.round(length)} m)`;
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

function setupHealthInputs() {
    const refresh = () => {
        const cur = getSelectedItinerary();
        updateHealth(cur ? cur.route : null);
    };
    $("user-sexe")?.addEventListener("change", refresh);
    $("user-poids")?.addEventListener("input", refresh);
    updateHealth(null);
}

function updateHealth(route) {
    const sexe = $("user-sexe")?.value || "";
    const rawW = parseFloat($("user-poids")?.value);
    const hasW = Number.isFinite(rawW) && rawW > 0;
    const kg   = hasW ? rawW : (DEFAULT_WEIGHT[sexe] || DEFAULT_WEIGHT.default);
    const ref  = DAILY_KCAL_REF[sexe] || DAILY_KCAL_REF.default;

    if (!route) {
        ["marche", "course"].forEach(act => {
            if ($(`kcal-${act}`)) $(`kcal-${act}`).textContent = "–";
            if ($(`pct-${act}`))  $(`pct-${act}`).textContent  = "–";
        });
    } else {
        const km = route.length / 1000;
        Object.entries(ACTIVITY_RATES).forEach(([act, rate]) => {
            const kcal = Math.round(rate * kg * km);
            const pct  = Math.round((kcal / ref) * 100);
            if ($(`kcal-${act}`)) $(`kcal-${act}`).textContent = `${kcal}`;
            if ($(`pct-${act}`))  $(`pct-${act}`).textContent  = `${pct} %`;
        });
    }

    const noteEl = $("health-note");
    if (!noteEl) return;
    if (hasW) {
        noteEl.textContent = `Calculé pour ${Math.round(kg)} kg${sexe ? ` (${sexe})` : ""}.`;
    } else if (sexe === "femme") {
        noteEl.textContent = `Calculé pour une femme moyenne (${kg} kg).`;
    } else {
        noteEl.textContent = `Calculé pour un homme moyen (${kg} kg).`;
    }
}

// ─── EXPORT GPX ────────────────────────────────────────────────────────────────

function setupExportButton() {
    const btn = $("btn-export-gpx");
    if (!btn) return;
    btn.addEventListener("click", exportSelectedRouteGpx);
    updateExportButton();
}

function getSelectedItinerary() {
    if (!result || !state.selected) return null;
    const alts = groupAlts(state.selected);
    return alts[state.variant] || null;
}

function updateExportButton() {
    const btn = $("btn-export-gpx");
    if (!btn) return;
    const item = getSelectedItinerary();
    const ready = Boolean(item && item.route && item.route.coords && item.route.coords.length >= 2);
    btn.disabled = !ready;
    btn.title = ready
        ? `Télécharger l'itinéraire « ${item.label} » au format GPX`
        : "Sélectionnez un itinéraire sur la carte pour l'exporter en GPX";
}

function buildGpx(item) {
    const route = item.route;
    const name = item.label || "Itinéraire";
    const km = (route.length / 1000).toFixed(2).replace(".", ",");
    const vegPct = Math.round((route.classScoreVege ?? route.score ?? 0) * 100);
    const eauPct = Math.round((route.classScoreEau ?? route.scoreEau ?? 0) * 100);
    const parts = [`Distance : ${km} km`, `Végétation : ${vegPct} %`];
    if (eauPct > 0) parts.push(`Eau : ${eauPct} %`);
    if (state.selected === "bruit" || route.avgBruit > 0) parts.push(`Bruit moyen : ${dbText(route)}`);
    const desc = parts.join(" · ");
    const time = new Date().toISOString();

    const trkpts = route.coords
        .filter(c => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]))
        .map(([lon, lat]) => `      <trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"></trkpt>`)
        .join("\n");

    return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<gpx version="1.1" creator="Calculateur d\'itinéraire nature" xmlns="http://www.topografix.com/GPX/1/1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">',
        '  <metadata>',
        `    <name>${escapeHtml(name)}</name>`,
        `    <desc>${escapeHtml(desc)}</desc>`,
        `    <time>${time}</time>`,
        '  </metadata>',
        '  <trk>',
        `    <name>${escapeHtml(name)}</name>`,
        `    <desc>${escapeHtml(desc)}</desc>`,
        '    <type>walking</type>',
        '    <trkseg>',
        trkpts,
        '    </trkseg>',
        '  </trk>',
        '</gpx>',
        ''
    ].join("\n");
}

function slugifyFilename(text) {
    const slug = String(text || "itineraire")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
    return `itineraire-${slug || "export"}.gpx`;
}

function exportSelectedRouteGpx() {
    const item = getSelectedItinerary();
    if (!item || !item.route || !item.route.coords || item.route.coords.length < 2) {
        showMapMessage("Sélectionnez d'abord un itinéraire à exporter.", 3500);
        return;
    }

    const gpx = buildGpx(item);
    const blob = new Blob([gpx], { type: "application/gpx+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = slugifyFilename(item.label);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ─── UTILITAIRES ───────────────────────────────────────────────────────────────

function emptyCollection() {
    return { type: "FeatureCollection", features: [] };
}

function fitToData(primary, fallback) {
    try {
        const source = primary?.features?.length ? primary : fallback;
        if (!source?.features?.length) return;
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
