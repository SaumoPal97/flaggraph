// FlagGraph demo: real screen recordings (scripts/record.mjs) + voice-over (scripts/voice.mjs).
import { AbsoluteFill, Audio, interpolate, OffthreadVideo, Sequence, spring, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import marks from "../public/recordings/marks.json";
import graph from "./graph.json";
import { LINES } from "./script.js";
import terminal from "./terminal.json";
import voice from "./voice.json";

const FPS = 30;
const PAD = 0.5; // seconds of air after each line
const BLUE = "#215bd6", TEAL = "#0b7a75", INK = "#0f1520";
const FONT = "Public Sans, Inter, -apple-system, Helvetica, Arial, sans-serif";
const MONO = "JetBrains Mono, SFMono-Regular, Menlo, monospace";

// clips: [file, from, to] in recording seconds; several clips in a scene play back to back (jump cuts)
const SCENES = [
  { id: "intro", kind: "intro" },
  { id: "analyze", kind: "rec", clips: [["analyze", Math.max(0, marks.analyze.analyze - 4.5), marks.analyze.duration - 0.3]], title: "Any GitHub repo, analysed in your browser", zoom: [1.12, 1.2] },
  { id: "flag", kind: "rec", clips: [["flag", marks.flag.flow - 2, marks.flag.duration - 0.3]], title: "Where a flag's value goes, and what it keeps", zoom: [1.12, 1.2], origin: "50% 45%" },
  { id: "graph", kind: "graph", title: "The graph, in Relate" },
  { id: "grafana", kind: "rec", clips: [["grafana", marks.grafana.overview + 0.2, marks.grafana.duration - 0.3]], title: "Grafana, with its real flag registry: click any box for its code", zoom: [1.1, 1.18], origin: "50% 40%" },
  { id: "agent", kind: "terminal", title: "Any agent edits, FlagGraph verifies" },
  { id: "verify", kind: "rec", clips: [["verify", marks.verify.click - 1.2, marks.verify.started + 2.5], ["verify", marks.verify.result - 1.5, marks.verify.duration - 0.5]],
    gap: "≈50 s later · 3,801 files downloaded, both graphs built in Relate", title: "Verify a real pull request: Unleash #11686", zoom: [1.12, 1.22] },
  { id: "relate", kind: "rec", clips: [["relate", marks.relate.relate + 0.2, marks.relate.duration - 0.5]], title: "Every number is a Cypher query in Relate", zoom: [1.1, 1.16] },
  { id: "outro", kind: "outro" },
];

const sceneFrames = (s) => {
  const v = voice.durations[s.id] + PAD;
  return Math.round((s.kind === "intro" ? Math.max(v, 15.8) : s.kind === "outro" ? Math.max(v, 6.5) : v) * FPS);
};
export const totalFrames = () => SCENES.reduce((a, s) => a + sceneFrames(s), 0);

export const FlagGraphVideo = () => {
  let at = 0;
  return (
    <AbsoluteFill style={{ background: "#f6f7f9", fontFamily: FONT }}>
      {SCENES.map((s) => {
        const from = at;
        const len = sceneFrames(s);
        at += len;
        return (
          <Sequence key={s.id} from={from} durationInFrames={len} name={s.id}>
            <Scene scene={s} len={len} />
            <Audio src={staticFile(`voice/${s.id}.wav`)} />
            <Subtitles text={LINES[s.id]} len={len} />
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
};

function Scene({ scene, len }) {
  if (scene.kind === "intro") return <Intro len={len} />;
  if (scene.kind === "outro") return <Outro />;
  if (scene.kind === "graph") return <><GraphScene len={len} /><Title text={scene.title} /></>;
  if (scene.kind === "terminal") return <><Terminal len={len} /><Title text={scene.title} /></>;
  return <><Recording scene={scene} len={len} /><Title text={scene.title} />{scene.id === "analyze" ? <PrefixHint len={len} /> : null}</>;
}

// ---------------------------------------------------------------- recordings
function Recording({ scene, len }) {
  const frame = useCurrentFrame();
  const total = scene.clips.reduce((a, [, f, t]) => a + (t - f), 0);
  const rate = total / (len / FPS);
  const [z0, z1] = scene.zoom || [1.1, 1.16];
  const scale = interpolate(frame, [0, len], [z0, z1]);
  let start = 0;
  return (
    <AbsoluteFill style={{ background: "#fff", overflow: "hidden" }}>
      {scene.clips.map(([file, from, to], i) => {
        const dur = Math.round(((to - from) / rate) * FPS);
        const seq = (
          <Sequence key={i} from={start} durationInFrames={dur}>
            <AbsoluteFill style={{ transform: `scale(${scale})`, transformOrigin: scene.origin || "50% 30%" }}>
              <OffthreadVideo src={staticFile(`recordings/${file}.mp4`)} startFrom={Math.round(from * FPS)} playbackRate={rate} muted />
            </AbsoluteFill>
            {i > 0 && scene.gap ? <JumpCut text={scene.gap} /> : null}
          </Sequence>
        );
        start += dur;
        return seq;
      })}
    </AbsoluteFill>
  );
}

function JumpCut({ text }) {
  const frame = useCurrentFrame();
  const o = interpolate(frame, [0, 6, 60, 75], [0, 1, 1, 0], { extrapolateRight: "clamp" });
  return (
    <AbsoluteFill style={{ alignItems: "center", justifyContent: "center", pointerEvents: "none" }}>
      <div style={{ opacity: o, background: "rgba(15,21,32,.88)", color: "#fff", padding: "18px 30px", borderRadius: 14, fontSize: 34, fontWeight: 600 }}>{text}</div>
    </AbsoluteFill>
  );
}

function Title({ text }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const y = spring({ frame, fps, config: { damping: 18 } });
  return (
    <div style={{ position: "absolute", left: 60, top: 48, transform: `translateY(${(1 - y) * -30}px)`, opacity: y,
      background: INK, color: "#fff", padding: "14px 24px", borderRadius: 12, fontSize: 36, fontWeight: 700, boxShadow: "0 10px 30px rgba(0,0,0,.2)",
      display: "flex", alignItems: "center", gap: 14 }}>
      <span style={{ width: 12, height: 12, borderRadius: 6, background: "#14a39b" }} />{text}
    </div>
  );
}

// burned-in subtitles: sentences timed by length across the line's duration
function Subtitles({ text, len }) {
  const frame = useCurrentFrame();
  const parts = text.replace(/M C P/g, "MCP").replace(/L L M/g, "LLM").match(/[^.:]+[.:]?/g).map((p) => p.trim()).filter(Boolean);
  const speak = len - PAD * FPS;
  const weights = parts.map((p) => p.length);
  const sum = weights.reduce((a, b) => a + b, 0);
  let acc = 0, current = parts[parts.length - 1];
  for (let i = 0; i < parts.length; i++) {
    const end = acc + (weights[i] / sum) * speak;
    if (frame < end) { current = parts[i]; break; }
    acc = end;
  }
  return (
    <div style={{ position: "absolute", left: 0, right: 0, bottom: 46, display: "flex", justifyContent: "center" }}>
      <div style={{ maxWidth: 1500, background: "rgba(15,21,32,.82)", color: "#fff", fontSize: 34, lineHeight: 1.35, padding: "12px 26px", borderRadius: 10, textAlign: "center" }}>{current}</div>
    </div>
  );
}

// ---------------------------------------------------------------- terminal (real CLI output)
function Terminal({ len }) {
  const frame = useCurrentFrame();
  const verify = terminal.verify.trim();
  const blocks = [
    { cmd: "flaggraph plan new-checkout-pipeline", out: terminal.plan.trim(), at: 0.06 },
    { cmd: "flaggraph verify new-checkout-pipeline --after .", out: verify, at: 0.5 },
  ];
  const shown = (b) => Math.max(0, Math.min(1, (frame / len - b.at) / 0.25));
  return (
    <AbsoluteFill style={{ background: "linear-gradient(135deg,#0b1220,#13233c)", alignItems: "center", justifyContent: "center" }}>
      <div style={{ width: 1680, height: 880, background: "#0f1520", borderRadius: 18, boxShadow: "0 30px 80px rgba(0,0,0,.45)", overflow: "hidden", marginTop: 10, marginBottom: 60 }}>
        <div style={{ height: 46, background: "#1b2333", display: "flex", alignItems: "center", gap: 10, padding: "0 18px" }}>
          {["#ff5f57", "#febc2e", "#28c840"].map((c) => <span key={c} style={{ width: 14, height: 14, borderRadius: 7, background: c }} />)}
          <span style={{ color: "#8b93a7", fontFamily: MONO, fontSize: 20, marginLeft: 12 }}>acme-shop · real flaggraph output</span>
        </div>
        <div style={{ padding: "22px 30px", fontFamily: MONO, fontSize: 19.5, lineHeight: 1.4, color: "#d9e1ee", whiteSpace: "pre-wrap" }}>
          {blocks.map((b, i) => {
            const p = shown(b);
            if (p <= 0) return null;
            const cmd = b.cmd.slice(0, Math.ceil(b.cmd.length * Math.min(1, p * 3)));
            const lines = b.out.split("\n");
            const n = p * 3 > 1 ? Math.ceil(lines.length * Math.min(1, (p * 3 - 1) / 2)) : 0;
            return (
              <div key={i} style={{ marginBottom: 18 }}>
                <div><span style={{ color: "#14a39b" }}>$ </span>{cmd}</div>
                {lines.slice(0, n).map((l, j) => (
                  <div key={j} style={{ color: /FAIL/.test(l) ? "#ff7b8a" : /PASS/.test(l) ? "#7ee2a8" : /not ready/.test(l) ? "#ff7b8a" : "#d9e1ee",
                    fontWeight: /FAIL|not ready/.test(l) ? 700 : 400 }}>{l}</div>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </AbsoluteFill>
  );
}

// ---------------------------------------------------------------- cards
function Intro({ len }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const a = spring({ frame, fps, config: { damping: 16 } });
  const stat = interpolate(frame, [len * 0.38, len * 0.46], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const brand = interpolate(frame, [len * 0.7, len * 0.78], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  return (
    <AbsoluteFill style={{ background: "linear-gradient(135deg,#0b1220 0%,#13233c 60%,#0b3b3a 100%)", color: "#fff", alignItems: "center", justifyContent: "center", textAlign: "center" }}>
      <div style={{ opacity: a, transform: `translateY(${(1 - a) * 30}px)`, fontSize: 84, fontWeight: 800, letterSpacing: -2 }}>Stale feature flags never die.</div>
      <div style={{ opacity: stat, marginTop: 30, fontSize: 40, color: "#b9c4d8" }}>Uber built an in-house system to clean them up. <b style={{ color: "#fff" }}>Most teams can't.</b></div>
      <div style={{ opacity: brand, marginTop: 70, display: "flex", alignItems: "center", gap: 26 }}>
        <Logo size={96} />
        <div style={{ textAlign: "left" }}>
          <div style={{ fontSize: 72, fontWeight: 800 }}>FlagGraph</div>
          <div style={{ fontSize: 32, color: "#9fe3dd" }}>for every team · powered by Relate</div>
        </div>
      </div>
    </AbsoluteFill>
  );
}

function Outro() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const a = spring({ frame, fps, config: { damping: 16 } });
  return (
    <AbsoluteFill style={{ background: "linear-gradient(135deg,#0b1220 0%,#13233c 60%,#0b3b3a 100%)", color: "#fff", alignItems: "center", justifyContent: "center", textAlign: "center" }}>
      <div style={{ opacity: a, display: "flex", alignItems: "center", gap: 26 }}>
        <Logo size={110} />
        <div style={{ fontSize: 96, fontWeight: 800 }}>FlagGraph</div>
      </div>
      <div style={{ opacity: a, marginTop: 26, fontSize: 40, color: "#b9c4d8" }}>Find stale flags. Delete them safely. Verify every cleanup.</div>
      <div style={{ opacity: a, marginTop: 60, fontSize: 38, fontFamily: MONO, color: "#9fe3dd" }}>saumopal97.github.io/flaggraph</div>
      <div style={{ opacity: a, marginTop: 14, fontSize: 30, fontFamily: MONO, color: "#8b93a7" }}>github.com/SaumoPal97/flaggraph</div>
      <div style={{ opacity: a, marginTop: 56, fontSize: 28, color: "#8b93a7" }}>Built on Relate · runs in your browser, your CLI and your agent · Apache-2.0</div>
    </AbsoluteFill>
  );
}

function Logo({ size }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32">
      <rect width="32" height="32" rx="8" fill={BLUE} />
      <path d="M10 9v14M10 9h10l-3 4 3 4H10" stroke="white" strokeWidth="2.4" fill="none" strokeLinejoin="round" />
    </svg>
  );
}

// both ways in: paste a URL into Set up (what the recording shows), or prefix the GitHub URL with our address
function PrefixHint({ len }) {
  const frame = useCurrentFrame();
  const o = interpolate(frame, [12, 24, len * 0.45, len * 0.45 + 12], [0, 1, 1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  return (
    <div style={{ position: "absolute", right: 60, top: 48, opacity: o, background: "#fff", border: "2px solid #215bd6", borderRadius: 12,
      padding: "14px 22px", boxShadow: "0 10px 30px rgba(0,0,0,.18)", fontSize: 26, color: INK }}>
      <div style={{ fontSize: 20, color: "#5b6475", marginBottom: 6 }}>or open it directly:</div>
      <span style={{ fontFamily: MONO, color: BLUE, fontWeight: 700 }}>saumopal97.github.io/flaggraph/</span>
      <span style={{ fontFamily: MONO }}>github.com/owner/repo</span>
    </div>
  );
}

// ---------------------------------------------------------------- the graph itself (exported from the committed Relate store)
const COLORS = { Flag: "#215bd6", Function: "#8b93a7", Branch: "#475467", Param: "#7a5af8", ConfigField: "#0b7a75", File: "#c4cad6", Team: "#d9a514" };
const FLOW_Q = `MATCH p = (:Flag {key: "legacy-tax-engine"})
      -[:FLOWS_TO*0..12]->(x)-[:GUARDS]->(b:Branch)
      -[:IN]->(fn:Function)
RETURN nodes(p)`;
const ORPHAN_Q = `MATCH (c:Function)-[k:CALLS|REFERENCES]->(g:Function)
WITH g, collect({caller: c.id, arms: k.arms}) AS calls
WHERE all(x IN calls WHERE x.caller IN $dead
      OR any(a IN x.arms WHERE a IN $dead_arms))
RETURN g          // repeated until nothing changes`;

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const ramp = (p, a, b) => clamp01((p - a) / (b - a));

function GraphScene({ len }) {
  const frame = useCurrentFrame();
  const p = frame / len;
  const byId = Object.fromEntries(graph.nodes.map((n) => [n.id, n]));
  const flow = new Set(graph.flow);
  const orphanAt = Object.fromEntries(graph.orphans.map((id, i) => [id, 0.76 + i * 0.08]));
  const show = (i) => ramp(p, 0.01 + (i / graph.nodes.length) * 0.12, 0.03 + (i / graph.nodes.length) * 0.12);
  const flowOn = ramp(p, 0.34, 0.39);
  const red = (id) => (orphanAt[id] != null ? ramp(p, orphanAt[id], orphanAt[id] + 0.03) : 0);
  const anyFocus = Math.max(flowOn, ramp(p, 0.54, 0.58));
  const focus = (id) => flow.has(id) || orphanAt[id] != null;
  const edgeIn = ramp(p, 0.08, 0.18);
  const OX = 820, OY = 110, SC = 0.98;
  const fnodes = graph.nodes.filter((n) => focus(n.id));
  const cx = fnodes.reduce((a, n) => a + n.x, 0) / fnodes.length, cy = fnodes.reduce((a, n) => a + n.y, 0) / fnodes.length;
  const k = anyFocus;
  const z = 1 + 1.3 * k;
  const mx = graph.width / 2 + (cx - graph.width / 2) * k, my = graph.height / 2 + (cy - graph.height / 2) * k;
  const cam = `translate(${graph.width / 2},${graph.height / 2}) scale(${z}) translate(${-mx},${-my})`;
  const label = (n) => (n.label === "Branch" ? `branch @ line ${n.id.split("@")[1]}` : n.name.split("::").pop());
  const typed = (q, a, b) => q.slice(0, Math.floor(q.length * ramp(p, a, b)));
  return (
    <AbsoluteFill style={{ background: "#0b1220" }}>
      {/* left: the store and the queries */}
      <div style={{ position: "absolute", left: 60, top: 130, width: 720, fontFamily: MONO, color: "#d9e1ee" }}>
        <Panel title="Python · relate-db" o={ramp(p, 0.0, 0.04)}>
          <div><span style={{ color: "#c792ea" }}>import</span> relate</div>
          <div>db = relate.connect(<span style={{ color: "#9fe3dd" }}>"examples/acme-shop/.flaggraph/graph.rl"</span>)</div>
          <div style={{ color: "#7ee2a8", marginTop: 8, opacity: ramp(p, 0.1, 0.14) }}>→ {graph.nodes.length} nodes · {graph.edges.length} relationships · one file</div>
        </Panel>
        <Panel title="Cypher · follow the value" o={ramp(p, 0.22, 0.25)} hl={flowOn * (1 - ramp(p, 0.52, 0.56))}>
          <pre style={{ margin: 0, fontFamily: MONO, whiteSpace: "pre-wrap" }}>{typed(FLOW_Q, 0.25, 0.34)}</pre>
        </Panel>
        <Panel title="Cypher · who loses their last caller" o={ramp(p, 0.5, 0.53)} hl={ramp(p, 0.74, 0.77)} red>
          <pre style={{ margin: 0, fontFamily: MONO, whiteSpace: "pre-wrap" }}>{typed(ORPHAN_Q, 0.53, 0.66)}</pre>
        </Panel>
        <div style={{ opacity: ramp(p, 0.9, 0.94), marginTop: 14, fontFamily: FONT, fontSize: 30, color: "#fff", fontWeight: 700 }}>
          2 functions lose their last caller · {graph.dead_lines} dead lines
        </div>
      </div>
      {/* right: the graph */}
      <svg style={{ position: "absolute", left: OX, top: OY }} width={graph.width * SC} height={graph.height * SC} viewBox={`0 0 ${graph.width} ${graph.height}`}>
        <g transform={cam}>
        {graph.edges.map((e, i) => {
          const a = byId[e.source], b = byId[e.target];
          if (!a || !b) return null;
          const inFlow = flow.has(e.source) && flow.has(e.target);
          const dead = orphanAt[e.target] != null && e.type === "CALLS";
          const r = dead ? red(e.target) : 0;
          const base = 0.55 * edgeIn * (1 - 0.45 * anyFocus);
          const stroke = r > 0 ? "#f04452" : inFlow && flowOn > 0 ? "#5b8def" : "#5a6478";
          const op = r > 0 ? r : inFlow ? Math.max(base, flowOn) : base;
          return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={stroke} strokeOpacity={op} strokeWidth={(inFlow || r > 0 ? 5 : 2) / z} />;
        })}
        {graph.nodes.map((n, i) => {
          const s = show(i);
          const f = focus(n.id);
          const r = red(n.id);
          const isFlow = flow.has(n.id) && flowOn > 0;
          const dim = f ? 1 : 1 - 0.55 * anyFocus;
          const rad = (n.label === "Flag" ? 15 : n.label === "Function" ? 12 : n.label === "File" || n.label === "Team" ? 9 : 10) / Math.sqrt(z);
          const fill = r > 0 ? "#f04452" : COLORS[n.label] || "#8b93a7";
          const grow = (isFlow ? 1 + 0.5 * flowOn : 1) + 0.6 * r;
          return (
            <g key={n.id} opacity={s * dim} transform={`translate(${n.x},${n.y}) scale(${(0.4 + 0.6 * s) * grow})`}>
              {(isFlow || r > 0) && <circle r={rad + 8} fill={r > 0 ? "#f04452" : "#5b8def"} opacity={0.25} />}
              <circle r={rad} fill={fill} stroke="#0b1220" strokeWidth={2} />
            </g>
          );
        })}
        {graph.nodes.filter((n) => focus(n.id)).map((n) => {
          const o = flow.has(n.id) ? flowOn : red(n.id);
          const left = n.x < cx;
          const dy = n.y < cy ? -14 : 30;
          return (
            <text key={`t${n.id}`} x={n.x + (left ? -20 : 20) / z} y={n.y + dy / z} opacity={o} fill="#fff" fontSize={26 / z} fontFamily={MONO} fontWeight={700}
              textAnchor={left ? "end" : "start"} style={{ paintOrder: "stroke", stroke: "#0b1220", strokeWidth: 6 / z }}>{label(n)}</text>
          );
        })}
        </g>
      </svg>
      {/* legend */}
      <div style={{ position: "absolute", right: 50, top: 40, display: "flex", gap: 22, opacity: ramp(p, 0.12, 0.18), fontSize: 20, color: "#b9c4d8", fontFamily: FONT }}>
        {Object.entries(COLORS).map(([k, c]) => (
          <span key={k} style={{ display: "flex", alignItems: "center", gap: 7 }}><span style={{ width: 13, height: 13, borderRadius: 7, background: c }} />{k}</span>
        ))}
      </div>
    </AbsoluteFill>
  );
}

function Panel({ title, o, hl = 0, red, children }) {
  const c = red ? "240,68,82" : "91,141,239";
  return (
    <div style={{ opacity: o, marginBottom: 18, background: "#121a2b", borderRadius: 12, padding: "14px 18px", fontSize: 19, lineHeight: 1.45,
      border: `2px solid rgba(${c},${0.15 + 0.85 * hl})`, boxShadow: hl ? `0 0 ${30 * hl}px rgba(${c},.35)` : "none" }}>
      <div style={{ fontFamily: FONT, fontSize: 16, color: "#8b93a7", marginBottom: 8, textTransform: "uppercase", letterSpacing: 1 }}>{title}</div>
      {children}
    </div>
  );
}
