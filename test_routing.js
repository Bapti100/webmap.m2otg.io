const R = require("./routing.js");
const assert = require("assert");

function edge(a, b, len, part, extra = {}) {
  const aire = len * 20;
  return { type: "Feature", properties: { longueur_m: len, aire, surface_vege: part * aire, part_vege: part,
           classe: part >= 0.2 ? "vege" : "autre", nature: "Chemin", ...extra },
           geometry: { type: "LineString", coordinates: [a, b] } };
}
const A=[7.70,48.60], B=[7.72,48.60], C=[7.71,48.61], D=[7.71,48.62], E=[7.71,48.59], F=[7.60,48.50], G=[7.61,48.50];

// Court (1000 m, 0 % vege) / détour C (1200 m, 100 %) / détour D (2000 m, 100 % : hors budget 50 % = 1500 m)
// Détour E : 1100 m à 40 %. Composante isolée F-G.
const gj = { type: "FeatureCollection", features: [
  edge(A,B,1000,0.0),
  edge(A,C,600,1.0), edge(C,B,600,1.0),
  edge(A,D,1000,1.0), edge(D,B,1000,1.0),
  edge(A,E,550,0.4), edge(E,B,550,0.4),
  edge(F,G,300,0.5),
  edge([7.9,48.9],[7.91,48.9],100,0.5,{nature:"Autoroute"}),
]};
const g = R.buildGraph(gj, { excludedNatures: ["Autoroute"] });
assert.strictEqual(g.skipped, 1, "autoroute exclue");
assert.strictEqual(g.nComponents, 2, "2 composantes");

const s = R.snapToNode(g, 7.7001, 48.6001); const t = R.snapToNode(g, 7.7199, 48.6001);
assert(s && t);
const res = R.computeRoutes(g, s.node, t.node);
console.log("tolérance", res.tolerance, "budget", res.budget);
console.log("rapide    ", res.fastest.length, res.fastest.score.toFixed(3));
console.log("végétation", res.vegetation.length, res.vegetation.score.toFixed(3));
assert.strictEqual(res.fastest.length, 1000);
assert.strictEqual(res.vegetation.length, 1200, "doit choisir le détour C (hors D trop long)");
assert(res.vegetation.length <= res.budget);
assert(res.vegetation.score >= res.fastest.score);
assert(res.vegetation.coords.length === 3, "géométrie A-C-B");

// Snap sur composante isolée : doit être ignorée (hors réseau principal)
assert.strictEqual(R.snapToNode(g, 7.60, 48.50), null, "île ignorée");

// Tolérances
assert.deepStrictEqual([1999,2000,4999,5000,9999,10000].map(R.tolerance), [0.5,0.3,0.3,0.2,0.2,0.1]);

// Aucun chemin plus vert possible : même route
const gj2 = { type:"FeatureCollection", features:[edge(A,B,1000,0.3)] };
const g2 = R.buildGraph(gj2);
const r2 = R.computeRoutes(g2, 0, 1);
assert(r2.sameRoute);

// Perf : grille 60x60 (~7000 tronçons)
const N=60, feats=[]; const P=(i,j)=>[7.7+i*0.001, 48.6+j*0.001];
for(let i=0;i<N;i++)for(let j=0;j<N;j++){
  if(i+1<N) feats.push(edge(P(i,j),P(i+1,j),75,Math.random()));
  if(j+1<N) feats.push(edge(P(i,j),P(i,j+1),111,Math.random()));
}
const gg=R.buildGraph({type:"FeatureCollection",features:feats});
const t0=Date.now(); const rr=R.computeRoutes(gg,0,gg.nodes.length-1);
console.log("grille", gg.edges.length, "arêtes :", Date.now()-t0, "ms ; rapide", rr.fastest.length.toFixed(0), rr.fastest.score.toFixed(2),
            "| vég", rr.vegetation.length.toFixed(0), rr.vegetation.score.toFixed(2), "budget", rr.budget.toFixed(0));
assert(rr.vegetation.length <= rr.budget && rr.vegetation.score >= rr.fastest.score);
console.log("TOUS LES TESTS OK");
