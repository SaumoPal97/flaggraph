// FlagGraph demo: real screen recordings (scripts/record.mjs) + voice-over (scripts/voice.mjs).
import { AbsoluteFill, Audio, interpolate, OffthreadVideo, Sequence, spring, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import marks from "../public/recordings/marks.json";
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
  { id: "flag", kind: "rec", clips: [["flag", 2.5, marks.flag.duration - 0.3]], title: "Where a flag's value goes, and what dies", zoom: [1.18, 1.3], origin: "50% 38%" },
  { id: "grafana", kind: "rec", clips: [["grafana", marks.grafana.overview + 0.2, marks.grafana.duration - 0.3]], title: "Grafana, with its real flag registry", zoom: [1.12, 1.2] },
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
