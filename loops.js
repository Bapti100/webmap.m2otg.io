/* =============================================================================
   loops.js : boucles de longueur fixée (mode « boucle »)
   Recherche locale de Pareto LS(24), adaptée de :
     Lewis & Corcoran (2024), « Fast Algorithms for Computing Fixed-Length Round Trips
     in Real-World Street Networks », SN Computer Science. https://doi.org/10.1007/s42979-024-03223-3

   Ce qui vient de l'article                         Ce qui est notre adaptation
   ───────────────────────────────────────────────    ───────────────────────────────────────────────
   · objectifs f1 = |k − L| et f2 = % de recouvrement  · solutions initiales : l'article appelle l'API
   · dominance de Pareto + archive non dominée           OpenRouteService (isochrone-polygone) ; ici on
   · Pareto local search (marquage visité / non visité)  construit les 24 trajets sur NOTRE graphe
   · graphe de travail G = rues des solutions initiales  (polygones de 4 sommets, 2 tailles × 12 rotations)
   · voisinage : retirer les arêtes de S, sommet        · choix final : on ajoute un critère de
     fictif u'_i, arbre BFS depuis u_i, sous-cycles        végétation (absent de l'article)
   · arrêt : toutes les solutions de l'archive visitées · garde-fou de temps (3 s)

   Le corps exact des algorithmes 3 et 4 n'a pas pu être lu mot à mot : le voisinage est
   reconstruit d'après leur description (voir README, section « Boucles »).
============================================================================= */

(function (root) {
    "use strict";

    const Routing = (typeof module !== "undefined" && module.exports) ? require("./routing.js") : root.Routing;

    const NB_ROTATIONS   = 12;            // 12 trajets par « appel » (n = 4) comme l'API de l'article
    const SCALES         = [1.0, 0.75];   // 2 « appels » → 24 solutions initiales
    const DETOUR         = 1.35;          // facteur de détour moyen pour dimensionner le polygone
    const MAX_LEN_FACTOR = 2;             // on écarte les marches > 2 k
    const MAX_CYCLES     = 3;             // sous-cycles gardés par sommet
    const TIME_BUDGET_MS = 3000;
    const LOOP_TOL       = 0.10;          // choix final : |k − L| ≤ 10 % de k
    const F2_MAX         = 20;            // choix final : ≤ 20 % de recouvrement

    const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

    // ─── Recherche (Dijkstra borné, tableaux réutilisés) ───────────────────────
    class Searcher {
        constructor(graph) {
            const n = graph.nodes.length;
            this.g = graph;
            this.dist = new Float64Array(n);
            this.stamp = new Int32Array(n);
            this.prevE = new Int32Array(n);
            this.cur = 0;
        }
        // plus court chemin en longueur ; retourne la liste d'arêtes ou null
        path(src, dst, maxDist) {
            if (src === dst) return [];
            const { g, dist, stamp, prevE } = this;
            const id = ++this.cur;
            const heap = new Routing.MinHeap();
            dist[src] = 0; stamp[src] = id; prevE[src] = -1;
            heap.push(0, src);
            while (heap.size) {
                const [d, u] = heap.pop();
                if (d > dist[u]) continue;
                if (u === dst) break;
                if (d > maxDist) return null;
                for (const eid of g.nodes[u].adj) {
                    const e = g.edges[eid];
                    const v = e.u === u ? e.v : e.u;
                    const nd = d + e.length;
                    if (stamp[v] !== id || nd < dist[v]) {
                        stamp[v] = id; dist[v] = nd; prevE[v] = eid;
                        heap.push(nd, v);
                    }
                }
            }
            if (stamp[dst] !== id) return null;
            const out = [];
            for (let v = dst; v !== src;) {
                const eid = prevE[v];
                out.push(eid);
                const e = g.edges[eid];
                v = e.v === v ? e.u : e.v;
            }
            return out.reverse();
        }
    }

    // ─── Marches fermées : { edges:[ids], verts:[v0 … vl] } ────────────────────
    function otherEnd(e, u) { return e.u === u ? e.v : e.u; }

    function makeWalk(graph, start, edges) {
        const verts = [start];
        let cur = start;
        for (const id of edges) { cur = otherEnd(graph.edges[id], cur); verts.push(cur); }
        return { edges, verts };
    }

    // Suppression des aller-retours immédiats (« pointes » de degré 1)
    function removeSpurs(edges) {
        const st = [];
        for (const id of edges) {
            if (st.length && st[st.length - 1] === id) st.pop(); else st.push(id);
        }
        return st;
    }

    // ─── Objectifs ─────────────────────────────────────────────────────────────
    function evaluate(graph, walk, k) {
        const mult = new Map();
        let L = 0;
        for (const id of walk.edges) {
            L += graph.edges[id].length;
            mult.set(id, (mult.get(id) || 0) + 1);
        }
        let over = 0;
        for (const [id, x] of mult) over += (x - 1) * graph.edges[id].length;
        return { f1: Math.abs(k - L), f2: L > 0 ? 100 * over / L : 0, L };
    }

    // a domine b ? (définition 7 de l'article)
    function dominates(a, b) {
        return (a.f1 <= b.f1 && a.f2 < b.f2) || (a.f1 < b.f1 && a.f2 <= b.f2);
    }

    // ─── 1) Solutions initiales (substitut de la méthode isochrone-polygone) ───
    function initialSolutions(graph, src, k, searcher) {
        const s = graph.nodes[src];
        const cos = Math.cos(s.lat * Math.PI / 180);
        const main = [];
        for (let i = 0; i < graph.nodes.length; i++) {
            const n = graph.nodes[i];
            if (n.comp === graph.mainComp) main.push([i, (n.lon - s.lon) * 111320 * cos, (n.lat - s.lat) * 111320]);
        }
        const nearest = (x, y) => {
            let best = -1, bd = Infinity;
            for (const [i, nx, ny] of main) {
                const d = (nx - x) ** 2 + (ny - y) ** 2;
                if (d < bd) { bd = d; best = i; }
            }
            return best;
        };

        // carré inscrit dans un cercle passant par src : src + 3 sommets
        const build = (rho, theta) => {
            const cx = rho * Math.cos(theta), cy = rho * Math.sin(theta);
            const wp = [];
            for (let j = 1; j <= 3; j++) {
                const a = theta + Math.PI + j * Math.PI / 2;
                const p = nearest(cx + rho * Math.cos(a), cy + rho * Math.sin(a));
                if (p >= 0 && p !== src && wp[wp.length - 1] !== p) wp.push(p);
            }
            if (wp.length < 2) return null;
            const stops = [src, ...wp, src];
            let edges = [];
            for (let i = 0; i + 1 < stops.length; i++) {
                const leg = searcher.path(stops[i], stops[i + 1], 3 * k);
                if (!leg) return null;
                edges = edges.concat(leg);
            }
            edges = removeSpurs(edges);
            return edges.length ? edges : null;
        };

        const sols = [];
        for (const scale of SCALES) {
            for (let r = 0; r < NB_ROTATIONS; r++) {
                const theta = (r / NB_ROTATIONS) * 2 * Math.PI;
                let rho = scale * k / (4 * Math.SQRT2 * DETOUR);
                let edges = build(rho, theta);
                if (!edges) continue;
                const L = makeWalk(graph, src, edges).edges.reduce((a, id) => a + graph.edges[id].length, 0);
                if (Math.abs(L - k) / k > 0.05) {              // un seul recalibrage de la taille
                    const e2 = build(rho * k / L, theta);
                    if (e2) edges = e2;
                }
                sols.push(makeWalk(graph, src, edges));
            }
        }
        return sols;
    }

    // ─── 2) Voisinage (algorithme 4 de l'article, reconstruit) ─────────────────
    // Pour chaque sommet u_i de S : on retire de G les arêtes de S, on lance un BFS depuis u_i
    // (le sommet fictif u'_i = « revenir en u_i » n'est jamais ré-expansé). Chaque chemin
    // trouvé donne un voisin :
    //   · vers u_j (j > i)  → on remplace le tronçon de S entre u_i et u_j par ce chemin ;
    //   · vers u'_i         → on insère un sous-cycle en u_i.
    class Neighbourhood {
        constructor(graph, adjG) {
            const n = graph.nodes.length;
            this.g = graph; this.adj = adjG;
            this.stamp = new Int32Array(n);
            this.parE = new Int32Array(n);
            this.depth = new Int32Array(n);
            this.cur = 0;
        }
        pathTo(v, src) {
            const out = [];
            while (v !== src) {
                const eid = this.parE[v];
                out.push(eid);
                v = otherEnd(this.g.edges[eid], v);
            }
            return out.reverse();
        }
        *neighbours(S, src, maxLen) {
            const g = this.g, l = S.edges.length;
            const removed = new Set(S.edges);
            for (let i = 0; i < l; i++) {
                const ui = S.verts[i];
                const id = ++this.cur;
                const { stamp, parE, depth } = this;
                // sommets-cibles u_{i+1..l} → indices
                const targets = new Map();
                for (let j = i + 1; j <= l; j++) {
                    const v = S.verts[j];
                    if (v === ui) continue;
                    (targets.get(v) || targets.set(v, []).get(v)).push(j);
                }
                const head = S.edges.slice(0, i);
                let cycles = 0;

                stamp[ui] = id; depth[ui] = 0; parE[ui] = -1;
                const first = new Map();                 // sommet → première arête de son chemin
                const queue = [ui];
                for (let q = 0; q < queue.length; q++) {
                    const x = queue[q];
                    for (const eid of (this.adj.get(x) || [])) {
                        if (removed.has(eid)) continue;
                        const e = g.edges[eid];
                        const y = otherEnd(e, x);
                        if (y === ui) {                  // arc entrant vers u_i → u'_i
                            const fe = x === ui ? eid : first.get(x);
                            if (cycles < MAX_CYCLES && (x === ui || fe !== eid)) {
                                const cyc = x === ui ? [eid] : this.pathTo(x, ui).concat(eid);
                                cycles++;
                                yield head.concat(cyc, S.edges.slice(i));
                            }
                            continue;
                        }
                        if (stamp[y] === id) continue;
                        stamp[y] = id; parE[y] = eid; depth[y] = depth[x] + 1;
                        first.set(y, x === ui ? eid : first.get(x));
                        queue.push(y);
                        const js = targets.get(y);
                        if (js) {
                            const p = this.pathTo(y, ui);
                            for (const j of js) yield head.concat(p, S.edges.slice(j));
                        }
                    }
                }
            }
        }
    }

    // ─── 3) Pareto local search (algorithme 3) ─────────────────────────────────
    function paretoLocalSearch(graph, src, k, starts, opts = {}) {
        const t0 = now();
        const budget = opts.timeBudgetMs || TIME_BUDGET_MS;
        const maxLen = MAX_LEN_FACTOR * k;

        // graphe de travail G : rues des solutions initiales
        const adj = new Map();
        const seenEdge = new Set();
        for (const w of starts) for (const id of w.edges) {
            if (seenEdge.has(id)) continue;
            seenEdge.add(id);
            const e = graph.edges[id];
            for (const x of e.u === e.v ? [e.u] : [e.u, e.v]) {
                if (!adj.has(x)) adj.set(x, []);
                adj.get(x).push(id);
            }
        }
        const nb = new Neighbourhood(graph, adj);

        let archive = [];                       // { walk, f1, f2, L, visited }
        const pool = new Map();                 // toutes les marches distinctes évaluées
        const consider = walk => {
            const key = walk.edges.join("-");
            if (pool.has(key)) return false;
            const ev = evaluate(graph, walk, k);
            const cand = { walk, ...ev, visited: false, key };
            if (pool.size < 5000) pool.set(key, cand);
            if (archive.some(a => dominates(a, cand) || (a.f1 === cand.f1 && a.f2 === cand.f2))) return false;
            archive = archive.filter(a => !dominates(cand, a));
            archive.push(cand);
            return true;
        };
        starts.forEach(consider);

        let iterations = 0, timedOut = false;
        for (;;) {
            const S = archive.filter(a => !a.visited).sort((a, b) => a.f1 - b.f1)[0];
            if (!S) break;                                          // toutes visitées → fin
            if (now() - t0 > budget) { timedOut = true; break; }
            S.visited = true;
            iterations++;
            for (const edges of nb.neighbours(S.walk, src, maxLen)) {
                let L = 0;
                for (const id of edges) L += graph.edges[id].length;
                if (L > maxLen) continue;
                consider(makeWalk(graph, src, edges));
            }
        }
        return { archive, pool: [...pool.values()], iterations, timedOut, ms: now() - t0, nEdgesG: seenEdge.size };
    }

    // ─── 4) Point d'entrée ─────────────────────────────────────────────────────
    /**
     * Retourne { best, vegetation, vegetation2, vegetations, archive, stats } ou null.
     *  best       : boucle de l'article (f1 minimal, puis f2 minimal)
     *  vegetation : parmi les marches évaluées proches de k et peu redondantes, meilleur Σsurface/Σaire
     *  vegetation2 : 2e meilleur score, de préférence assez différente de la 1re
     */
    function computeLoops(graph, src, k, opts = {}) {
        const t0 = now();
        const searcher = new Searcher(graph);
        const starts = initialSolutions(graph, src, k, searcher);
        if (!starts.length) return null;
        const tInit = now() - t0;

        const res = paretoLocalSearch(graph, src, k, starts, opts);
        const route = c => {
            const r = Routing.makeRoute(graph, src, c.walk.edges);
            r.f1 = c.f1; r.f2 = c.f2;
            return r;
        };

        const bestC = res.archive.slice().sort((a, b) => a.f1 - b.f1 || a.f2 - b.f2)[0];

        let cands = res.pool.filter(c => c.f1 <= LOOP_TOL * k && c.f2 <= F2_MAX);
        if (!cands.length) cands = [bestC];

        // Score d'une marche : Σ surface / Σ aire pour « vege » ou « eau »,
        // et coût = longueur × (1 + μ × (1 − part_vege)) × (1 + μ × (1 − part_eau)) pour « vegeeau »
        const MU_VEGE_EAU = 10;
        const score = (c, crit) => {
            let a = 0, s = 0;
            for (const id of c.walk.edges) {
                const e = graph.edges[id];
                a += e.aire; s += crit === "eau" ? e.surfaceEau : e.surface;
            }
            return a > 0 ? s / a : 0;
        };
        const costVegeEau = c => {
            let L = 0, cost = 0;
            for (const id of c.walk.edges) {
                const e = graph.edges[id];
                L += e.length;
                cost += e.length * (1 + MU_VEGE_EAU * (1 - e.part)) * (1 + MU_VEGE_EAU * (1 - e.partEau));
            }
            return L > 0 ? cost / L : Infinity;
        };
        const shared = (c, other) => {
            const o = new Set(other.walk.edges);
            let tot = 0, com = 0;
            for (const id of new Set(c.walk.edges)) { const len = graph.edges[id].length; tot += len; if (o.has(id)) com += len; }
            return tot > 0 ? com / tot : 1;
        };
        // 3 meilleures boucles pour un critère : meilleur score (ou moindre coût), puis les suivantes de préférence assez
        // différentes (au plus 80 % de longueur en commun avec celles déjà retenues), sinon les suivantes.
        const top3 = crit => {
            const ranked = crit === "vegeeau"
                ? cands.map(c => ({ c, sc: costVegeEau(c) }))
                    .sort((x, y) => x.sc - y.sc || x.c.f2 - y.c.f2).map(r => r.c)
                : cands.map(c => ({ c, sc: score(c, crit) }))
                    .sort((x, y) => y.sc - x.sc || x.c.f2 - y.c.f2).map(r => r.c);
            const chosen = [];
            for (const c of ranked) {
                if (chosen.length >= 3) break;
                if (chosen.every(o => shared(c, o) <= 0.8)) chosen.push(c);
            }
            for (const c of ranked) {
                if (chosen.length >= 3) break;
                if (!chosen.includes(c)) chosen.push(c);
            }
            return chosen.map(route);
        };

        const best = route(bestC);
        const vegetations = top3("vege");
        const waters = graph.hasWater ? top3("eau") : [];
        const vegeWaters = graph.hasWater ? top3("vegeeau") : [];
        const vegetation = vegetations[0];
        return {
            best, vegetation, vegetation2: vegetations[1] || null, vegetations, waters, vegeWaters,
            sameRoute: best.key === vegetation.key,
            archive: res.archive.map(c => ({ f1: c.f1, f2: c.f2, L: c.L })),
            stats: {
                nInitial: starts.length, iterations: res.iterations, nEvaluated: res.pool.length,
                nCandidates: cands.length, nEdgesG: res.nEdgesG, timedOut: res.timedOut,
                msInit: tInit, msSearch: res.ms, msTotal: now() - t0
            }
        };
    }

    const api = { computeLoops, evaluate, dominates, removeSpurs, initialSolutions, paretoLocalSearch, Searcher, makeWalk };
    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else root.Loops = api;

})(typeof window !== "undefined" ? window : globalThis);
