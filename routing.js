/* =============================================================================
   routing.js : graphe de tronçons + calcul des 2 itinéraires A → B

   Entrée : troncons_classes.geojson (export du Colab), avec par tronçon
            longueur_m, aire, surface_vege, part_vege, classe.

   1) Itinéraire « le plus rapide » = plus court chemin en distance (Dijkstra).
   2) Itinéraire « végétation » = chemin qui maximise
            Σ surface_vege / Σ aire
      parmi les chemins dont la longueur ≤ plus court × (1 + tolérance).
      Tolérance dégressive : < 2 km : 50 %, 2–5 km : 30 %, 5–10 km : 20 %, ≥ 10 km : 10 %.

   Pourquoi pas « tous les chemins possibles » ? Leur nombre explose
   (exponentiel avec le nombre d'intersections). Le problème « maximiser la végétation
   sous une contrainte de longueur » est un plus-court-chemin sous contrainte (NP-difficile).
   On le résout par relaxation de Lagrange : on cherche le plus court chemin pour un coût
        coût(tronçon) = longueur × (1 + μ × (1 − part_vege))
   et on augmente μ (le chemin devient plus vert, donc plus long) jusqu'à atteindre la
   limite de distance (dichotomie). On garde, parmi tous les chemins trouvés dans la limite,
   celui qui a le meilleur score de végétation. C'est une heuristique : très bonne en
   pratique, mais pas une preuve d'optimalité absolue.
============================================================================= */

(function (root) {
    "use strict";

    const SEUIL_VEGE = 0.20;           // même seuil que le Colab (classe « vege »)
    const AIRE_PAR_METRE = 20;         // repli si « aire » manque : buffer 10 m de chaque côté

    // ─── Tolérance dégressive ──────────────────────────────────────────────────
    function tolerance(lengthM) {
        if (lengthM < 2000)  return 0.50;
        if (lengthM < 5000)  return 0.30;
        if (lengthM < 10000) return 0.20;
        return 0.10;
    }

    // ─── Tas binaire (file de priorité) ────────────────────────────────────────
    class MinHeap {
        constructor() { this.a = []; }
        get size() { return this.a.length; }
        push(key, val) {
            const a = this.a;
            a.push([key, val]);
            let i = a.length - 1;
            while (i > 0) {
                const p = (i - 1) >> 1;
                if (a[p][0] <= a[i][0]) break;
                [a[p], a[i]] = [a[i], a[p]];
                i = p;
            }
        }
        pop() {
            const a = this.a;
            const top = a[0];
            const last = a.pop();
            if (a.length) {
                a[0] = last;
                let i = 0;
                for (;;) {
                    const l = 2 * i + 1, r = l + 1;
                    let m = i;
                    if (l < a.length && a[l][0] < a[m][0]) m = l;
                    if (r < a.length && a[r][0] < a[m][0]) m = r;
                    if (m === i) break;
                    [a[m], a[i]] = [a[i], a[m]];
                    i = m;
                }
            }
            return top;
        }
    }

    // ─── Construction du graphe ────────────────────────────────────────────────
    // Les extrémités de tronçons issues du noding du Colab sont identiques d'un tronçon
    // à l'autre ; on arrondit à 6 décimales (~0,1 m) par sécurité.
    function nodeKey(c) { return c[0].toFixed(6) + "," + c[1].toFixed(6); }

    function polylineLengthM(coords) {
        let total = 0;
        for (let i = 1; i < coords.length; i++) {
            const [lon1, lat1] = coords[i - 1], [lon2, lat2] = coords[i];
            const dx = (lon2 - lon1) * 111320 * Math.cos(((lat1 + lat2) / 2) * Math.PI / 180);
            const dy = (lat2 - lat1) * 111320;
            total += Math.hypot(dx, dy);
        }
        return total;
    }

    /**
     * options.excludedNatures      : valeurs de « nature » à exclure (ex. autoroutes)
     * options.excludedAccesPieton  : valeurs de « acces_pieton » à exclure
     * Les valeurs exactes dépendent de votre extraction BD TOPO : à ajuster.
     * Le sens de circulation est ignoré (on marche dans les deux sens).
     */
    function buildGraph(geojson, options = {}) {
        const excludedNatures = (options.excludedNatures || []).map(s => s.toLowerCase());
        const excludedAcces   = (options.excludedAccesPieton || []).map(s => s.toLowerCase());

        const nodes = [];            // { lon, lat, adj: [edgeId], comp }
        const index = new Map();
        const edges = [];
        let skipped = 0;
        let hasWater = false;
        let hasNoise = false;
        let maxBruit = 0;

        const getNode = c => {
            const k = nodeKey(c);
            let id = index.get(k);
            if (id === undefined) {
                id = nodes.length;
                nodes.push({ lon: c[0], lat: c[1], adj: [], comp: -1 });
                index.set(k, id);
            }
            return id;
        };

        for (const f of geojson.features || []) {
            const g = f.geometry;
            const p = f.properties || {};
            if (!g || g.type !== "LineString" || g.coordinates.length < 2) { skipped++; continue; }
            if (p.nature && excludedNatures.includes(String(p.nature).toLowerCase())) { skipped++; continue; }
            if (p.acces_pieton && excludedAcces.includes(String(p.acces_pieton).toLowerCase())) { skipped++; continue; }

            const coords = g.coordinates.map(c => [c[0], c[1]]);
            const u = getNode(coords[0]);
            const v = getNode(coords[coords.length - 1]);

            const length  = p.longueur_m > 0 ? +p.longueur_m : polylineLengthM(coords);
            const aire    = p.aire > 0 ? +p.aire : length * AIRE_PAR_METRE;
            let   part    = Number.isFinite(p.part_vege) ? +p.part_vege
                          : (Number.isFinite(p.surface_vege) ? p.surface_vege / aire : 0);
            part = Math.min(1, Math.max(0, part));
            const surface = Number.isFinite(p.surface_vege) ? +p.surface_vege : part * aire;
            const vege    = p.classe ? p.classe === "vege" : part >= SEUIL_VEGE;
            const rawClass = p.classe_general ? String(p.classe_general).trim().toLowerCase() : "";
            const isVegeCls = p.classe ? String(p.classe).trim().toLowerCase() === "vege" : vege;
            const isEauCls  = p.classe_eau ? String(p.classe_eau).trim().toLowerCase() === "eau" : false;
            const classeGeneral = rawClass || (isVegeCls && isEauCls ? "vegeeau" : isVegeCls ? "vege" : isEauCls ? "eau" : "autre");

            // Eau (optionnel, quand la couche existera) : champs « part_eau » et/ou « surface_eau »
            const hasEauField = Number.isFinite(p.part_eau) || Number.isFinite(p.surface_eau);
            if (hasEauField) hasWater = true;
            let partEau = Number.isFinite(p.part_eau) ? +p.part_eau
                        : (Number.isFinite(p.surface_eau) ? p.surface_eau / aire : 0);
            partEau = Math.min(1, Math.max(0, partEau));
            const surfaceEau = Number.isFinite(p.surface_eau) ? +p.surface_eau : partEau * aire;

            const hasBruitField = Number.isFinite(p.bruit_max);
            if (hasBruitField) hasNoise = true;
            const bruitMax = hasBruitField ? Math.max(0, +p.bruit_max) : 0;
            if (bruitMax > maxBruit) maxBruit = bruitMax;

            const id = edges.length;
            edges.push({ id, u, v, length, aire, surface, part, vege, partEau, surfaceEau, bruitMax, bruitNorm: 0, classeGeneral, coords, props: p });
            nodes[u].adj.push(id);
            if (v !== u) nodes[v].adj.push(id);
        }

        if (maxBruit > 0) {
            for (const e of edges) e.bruitNorm = e.bruitMax / maxBruit;
        }

        // Composantes connexes (BFS) : permet de ne « snapper » que sur le réseau principal
        let nComp = 0;
        const sizes = [];
        for (let s = 0; s < nodes.length; s++) {
            if (nodes[s].comp !== -1) continue;
            let size = 0;
            const stack = [s];
            nodes[s].comp = nComp;
            while (stack.length) {
                const u = stack.pop();
                size++;
                for (const eid of nodes[u].adj) {
                    const e = edges[eid];
                    const w = e.u === u ? e.v : e.u;
                    if (nodes[w].comp === -1) { nodes[w].comp = nComp; stack.push(w); }
                }
            }
            sizes.push(size);
            nComp++;
        }
        const mainComp = sizes.length ? sizes.indexOf(Math.max(...sizes)) : -1;

        return { nodes, edges, skipped, nComponents: nComp, mainComp, hasWater, hasNoise };
    }

    // ─── Accrochage d'un clic au nœud le plus proche (réseau principal) ────────
    function snapToNode(graph, lon, lat, maxM = 500) {
        const cos = Math.cos(lat * Math.PI / 180);
        let best = -1, bestD = Infinity;
        for (let i = 0; i < graph.nodes.length; i++) {
            const n = graph.nodes[i];
            if (n.comp !== graph.mainComp) continue;
            const d = Math.hypot((n.lon - lon) * 111320 * cos, (n.lat - lat) * 111320);
            if (d < bestD) { bestD = d; best = i; }
        }
        return best >= 0 && bestD <= maxM ? { node: best, dist: bestD } : null;
    }

    // ─── Dijkstra avec coût paramétré par μ ────────────────────────────────────
    // crit : "vege" (par défaut), "eau", "vegeeau" ou "bruit"
const edgeCost = (e, mu, crit) => crit === "vegeeau"
    ? e.length * (1 + mu * (1 - e.part)) * (1 + mu * (1 - e.partEau))
    : crit === "bruit"
    ? e.length * (1 + mu * e.bruitNorm)
    : e.length * (1 + mu * (1 - (crit === "eau" ? e.partEau : e.part)));

    function makeRoute(graph, src, edgeIds) {
        let cur = src, length = 0, aire = 0, surface = 0, surfaceEau = 0, noiseLen = 0, lenVege = 0, lenEau = 0, costVE = 0;
        const MU_VEGE_EAU = 10;
        const coords = [], steps = [];
        for (const id of edgeIds) {
            const e = graph.edges[id];
            const forward = e.u === cur;
            const c = forward ? e.coords : e.coords.slice().reverse();
            for (let i = coords.length ? 1 : 0; i < c.length; i++) coords.push(c[i]);
            cur = forward ? e.v : e.u;
            length += e.length; aire += e.aire; surface += e.surface; surfaceEau += e.surfaceEau;
            noiseLen += e.bruitMax * e.length;
            costVE += e.length * (1 + MU_VEGE_EAU * (1 - e.part)) * (1 + MU_VEGE_EAU * (1 - e.partEau));
            const isMix = e.classeGeneral === "vegeeau" || e.classeGeneral === "vege_eau" || e.classeGeneral === "vege-eau";
            if (e.classeGeneral === "vege" || isMix) lenVege += e.length;
            if (e.classeGeneral === "eau"  || isMix) lenEau  += e.length;
            steps.push({ id, length: e.length, vege: e.vege, classeGeneral: e.classeGeneral });
        }
        return {
            steps, coords, length, aire, surface,
            score: aire > 0 ? surface / aire : 0,      // Σ surface_vege / Σ aire
            scoreEau: aire > 0 ? surfaceEau / aire : 0,
            avgBruit: length > 0 ? noiseLen / length : 0,
            costVegeEau: length > 0 ? costVE / length : Infinity,
            classScoreVege: length > 0 ? lenVege / length : 0,
            classScoreEau: length > 0 ? lenEau / length : 0,
            key: edgeIds.join("-")
        };
    }

    function hasWaterRoute(route) {
        return Boolean(route && Math.round((route.classScoreEau || 0) * 100) > 0);
    }

    function dijkstra(graph, src, dst, mu, crit) {
        const n = graph.nodes.length;
        const dist = new Float64Array(n).fill(Infinity);
        const prevEdge = new Int32Array(n).fill(-1);
        const prevNode = new Int32Array(n).fill(-1);
        const heap = new MinHeap();
        dist[src] = 0;
        heap.push(0, src);

        while (heap.size) {
            const [d, u] = heap.pop();
            if (d > dist[u]) continue;
            if (u === dst) break;
            for (const eid of graph.nodes[u].adj) {
                const e = graph.edges[eid];
                const v = e.u === u ? e.v : e.u;
                const nd = d + edgeCost(e, mu, crit);
                if (nd < dist[v]) {
                    dist[v] = nd; prevEdge[v] = eid; prevNode[v] = u;
                    heap.push(nd, v);
                }
            }
        }
        if (!isFinite(dist[dst])) return null;

        const ids = [];
        for (let v = dst; v !== src; v = prevNode[v]) ids.push(prevEdge[v]);
        ids.reverse();
        return makeRoute(graph, src, ids);
    }

    // Part de la longueur de a qui est aussi dans b (tronçons en commun)
    function sharedFraction(a, b) {
        const ids = new Set(b.steps.map(s => s.id));
        let com = 0, tot = 0;
        for (const s of a.steps) { tot += s.length; if (ids.has(s.id)) com += s.length; }
        return tot > 0 ? com / tot : 1;
    }

    // ─── Les itinéraires ───────────────────────────────────────────────────────
    // Pour un critère (« vege » ou « eau »), jusqu'à 3 itinéraires : meilleur score dans le budget de
    // distance, puis les suivants de préférence assez différents (au plus 80 % en commun avec ceux pris).
    function bestAlternatives(graph, src, dst, crit, fastest, budget) {
        const scoreOf = r => crit === "eau" ? r.scoreEau : r.score;
        const candidates = [fastest];

        // Phase 1 : on monte μ jusqu'à dépasser le budget
        let lo = 0, hi = null;
        for (const mu of [0.1, 0.25, 0.5, 1, 2, 4, 8, 16, 32, 64, 128]) {
            const r = dijkstra(graph, src, dst, mu, crit);
            if (r.length <= budget) { candidates.push(r); lo = mu; }
            else { hi = mu; break; }
        }
        // Phase 2 : dichotomie entre le dernier μ valide et le premier μ trop long
        if (hi !== null) {
            for (let i = 0; i < 14; i++) {
                const mid = (lo + hi) / 2;
                const r = dijkstra(graph, src, dst, mid, crit);
                if (r.length <= budget) { candidates.push(r); lo = mid; }
                else hi = mid;
            }
        }

        const isBetter = crit === "bruit"
            ? (x, y) => x.avgBruit - y.avgBruit
            : crit === "vegeeau"
            ? (x, y) => x.costVegeEau - y.costVegeEau
            : (x, y) => scoreOf(y) - scoreOf(x);
        const uniq = [...new Map(candidates.map(c => [c.key, c])).values()]
            .sort((x, y) => isBetter(x, y) || x.length - y.length);
        const alternatives = [];
        for (const c of uniq) {
            if (alternatives.length >= 3) break;
            if (alternatives.every(a => sharedFraction(c, a) <= 0.8)) alternatives.push(c);
        }
        for (const c of uniq) {                       // complète avec les suivants s'il en manque
            if (alternatives.length >= 3) break;
            if (!alternatives.includes(c)) alternatives.push(c);
        }
        return alternatives;
    }

    function computeRoutes(graph, src, dst, opts = {}) {
        const fastest = dijkstra(graph, src, dst, 0);
        if (!fastest) return null;

        const tol    = Number.isFinite(opts.tolerance) ? opts.tolerance : tolerance(fastest.length);
        const budget = fastest.length * (1 + tol);   // borne basse inutile : le plus court est le minimum

        const alternatives = bestAlternatives(graph, src, dst, "vege", fastest, budget);
        const waterAlternatives = graph.hasWater
            ? bestAlternatives(graph, src, dst, "eau", fastest, budget).filter(hasWaterRoute)
            : [];
        const vegeWaterAlternatives = (graph.hasWater && waterAlternatives.length)
            ? bestAlternatives(graph, src, dst, "vegeeau", fastest, budget).filter(hasWaterRoute)
            : [];
        const noiseAlternatives = graph.hasNoise
            ? bestAlternatives(graph, src, dst, "bruit", fastest, budget)
            : [];

        return {
            fastest,
            vegetation: alternatives[0], alternatives,
            water: waterAlternatives[0] || null, waterAlternatives,
            vegeWater: vegeWaterAlternatives[0] || null, vegeWaterAlternatives,
            noise: noiseAlternatives[0] || null, noiseAlternatives,
            tolerance: tol, budget,
            sameRoute: fastest.key === alternatives[0].key
        };
    }

    const api = { buildGraph, snapToNode, computeRoutes, dijkstra, tolerance, makeRoute, hasWaterRoute, edgeCost, MinHeap, SEUIL_VEGE };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else root.Routing = api;

})(typeof window !== "undefined" ? window : globalThis);
