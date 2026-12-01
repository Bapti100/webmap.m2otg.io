// ─── CONFIGURATION ─────────────────────────────────────────────────────────────

const DATA_DIR = "./donee_emprise/";
const FILES = {
    routes:     DATA_DIR + "bd_route_ems_simple_emprise.geojson",
    vegetation: DATA_DIR + "vege_haute_emprise.geojson"
};

// Vue par défaut (Strasbourg, Orangerie) : remplacée par l'emprise des données une fois chargées
const DEFAULT_CENTER = [7.7716, 48.5886];
const DEFAULT_ZOOM   = 13;

let map;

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
});

// ─── CHARGEMENT DES DONNÉES ────────────────────────────────────────────────────

async function fetchGeoJSON(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url} : HTTP ${response.status}`);
    return response.json();
}

async function loadData() {
    try {
        const [routes, vegetation] = await Promise.all([
            fetchGeoJSON(FILES.routes),
            fetchGeoJSON(FILES.vegetation)
        ]);

        warnIfNotWGS84(routes,     "routes");
        warnIfNotWGS84(vegetation, "végétation");

        map.addSource("vegetation", { type: "geojson", data: vegetation });
        map.addSource("routes",     { type: "geojson", data: routes });

        addVegetationLayers();
        addRoutesLayers();
        setupRoutePopup();

        fitToData(routes, vegetation);
    } catch (error) {
        console.error("Erreur de chargement des données :", error);
        showMapMessage(
            "Impossible de charger les données. " +
            "Vérifie que les fichiers sont dans « donee_emprise » et que la page est ouverte " +
            "via un serveur local (ex. : python -m http.server) et non en double-cliquant sur index.html."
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

// ─── INTERACTIONS ──────────────────────────────────────────────────────────────

function setupRoutePopup() {
    const clickable = ["routes-roads", "routes-chemins"];

    map.on("click", e => {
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
        map.on("mouseenter", layer, () => map.getCanvas().style.cursor = "pointer");
        map.on("mouseleave", layer, () => map.getCanvas().style.cursor = "");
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
        ["Sens",           p.sens_de_circulation],
        ["Vitesse moy.",   p.vitesse_moyenne_vl ? `${p.vitesse_moyenne_vl} km/h` : ""],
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

function showMapMessage(text) {
    const el = document.getElementById("map-message");
    if (!el) return;
    el.textContent = text;
    el.hidden = false;
}

function escapeHtml(str) {
    return str.replace(/[&<>"']/g, c => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
}