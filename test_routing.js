/* =============================================================================
   geocoding.js : adresse → latitude / longitude

   Service : API de géocodage de la Géoplateforme (IGN), qui a repris l'API Adresse
   de la Base Adresse Nationale. Pas de clé nécessaire.
        https://data.geopf.fr/geocodage/search/?q=...&limit=5&autocomplete=1&lat=..&lon=..
   Réponse : GeoJSON (FeatureCollection). Chaque feature a
        geometry.coordinates = [longitude, latitude]
        properties.label     = libellé complet (ex. « 1 Avenue de l'Europe 67000 Strasbourg »)
        properties.context   = département, région
   Limite indiquée par l'IGN : 50 requêtes / seconde / IP.

   Ancienne adresse (api-adresse.data.gouv.fr) : en cours d'arrêt au profit de celle-ci.
============================================================================= */

(function (root) {
    "use strict";

    const ENDPOINT  = "https://data.geopf.fr/geocodage/search/";
    const MIN_CHARS = 3;                 // en dessous, l'API refuse la requête

    /**
     * Reconnaît des coordonnées saisies à la main : « 48.57610, 7.75320 » (latitude, longitude).
     * Les deux nombres doivent avoir une partie décimale avec un point, pour ne pas confondre
     * avec une adresse (« 12 34 »). Séparateur : virgule, point-virgule ou espace.
     * C'est le format que la carte écrit dans le champ après un pointage.
     */
    function parseCoordinates(text) {
        if (typeof text !== "string") return null;
        const m = text.trim().match(/^(-?\d{1,3}\.\d+)\s*[,;\s]\s*(-?\d{1,3}\.\d+)$/);
        if (!m) return null;
        const lat = parseFloat(m[1]), lon = parseFloat(m[2]);
        if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
        return { lat, lon };
    }

    /**
     * Cherche des adresses.
     * @param {string} query            texte tapé par l'utilisateur
     * @param {object} [opts]
     * @param {number} [opts.limit=5]   nombre de suggestions
     * @param {{lat:number, lon:number}} [opts.bias]  favorise les résultats proches de ce point
     * @param {AbortSignal} [opts.signal]             pour annuler une requête devenue inutile
     * @param {Function} [opts.fetchFn]               (tests) remplace fetch
     * @returns {Promise<Array<{label, context, type, lon, lat}>>}
     */
    async function search(query, opts = {}) {
        const q = (query || "").trim();
        if (q.length < MIN_CHARS) return [];

        const params = new URLSearchParams({
            q: q.slice(0, 200),
            limit: String(opts.limit || 5),
            autocomplete: "1"
        });
        if (opts.bias && Number.isFinite(opts.bias.lat) && Number.isFinite(opts.bias.lon)) {
            params.set("lat", opts.bias.lat.toFixed(5));
            params.set("lon", opts.bias.lon.toFixed(5));
        }

        const doFetch = opts.fetchFn || ((url, init) => fetch(url, init));
        const response = await doFetch(`${ENDPOINT}?${params}`, {
            signal: opts.signal,
            headers: { accept: "application/json" }
        });
        if (!response.ok) throw new Error(`Géocodage : HTTP ${response.status}`);

        const data = await response.json();
        return (data.features || []).map(f => {
            const c = f.geometry && f.geometry.coordinates;
            const p = f.properties || {};
            if (!Array.isArray(c) || !Number.isFinite(+c[0]) || !Number.isFinite(+c[1])) return null;
            return {
                label:   p.label || p.name || "Adresse",
                context: p.context || "",
                type:    p.type || "",
                lon:     +c[0],
                lat:     +c[1]
            };
        }).filter(Boolean);
    }

    const api = { search, parseCoordinates, ENDPOINT, MIN_CHARS };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else root.Geocoding = api;

})(typeof window !== "undefined" ? window : globalThis);
