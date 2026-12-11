// Precompute a force layout for src/graph.json (deterministic: seeded, fixed iterations), so every frame renders the same.
import fs from "node:fs";
import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from "d3-force";

const g = JSON.parse(fs.readFileSync("src/graph.json", "utf8"));
const W = 1060, H = 860;
let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const nodes = g.nodes.map((n) => ({ ...n, x: W / 2 + (rand() - 0.5) * W * 0.6, y: H / 2 + (rand() - 0.5) * H * 0.6 }));
const links = g.edges.map((e) => ({ ...e }));
const sim = forceSimulation(nodes).randomSource(rand)
  .force("link", forceLink(links).id((d) => d.id).distance((l) => (l.type === "DEFINES" || l.type === "OWNED_BY" ? 46 : 62)).strength(0.7))
  .force("charge", forceManyBody().strength(-120))
  .force("collide", forceCollide(16))
  .force("x", forceX(W / 2).strength(0.06)).force("y", forceY(H / 2).strength(0.08))
  .force("center", forceCenter(W / 2, H / 2)).stop();
for (let i = 0; i < 600; i++) sim.tick();
const pad = 40;
const xs = nodes.map((n) => n.x), ys = nodes.map((n) => n.y);
const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
const s = Math.min((W - 2 * pad) / (x1 - x0), (H - 2 * pad) / (y1 - y0));
g.nodes = nodes.map(({ id, label, name, x, y }) => ({ id, label, name, x: Math.round(pad + (x - x0) * s), y: Math.round(pad + (y - y0) * s) }));
g.width = W; g.height = H;
fs.writeFileSync("src/graph.json", JSON.stringify(g, null, 1));
console.log("laid out", g.nodes.length, "nodes");
