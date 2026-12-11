// Narration with OpenAI's gpt-4o-mini-tts, called directly (OPENAI_API_KEY) or through OpenRouter (OPENROUTER_API_KEY).
// Keys are read from the environment or video/.env (gitignored). Writes the same files as scripts/voice.mjs.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { LINES } from "../src/script.js";

if (fs.existsSync(".env")) for (const l of fs.readFileSync(".env", "utf8").split("\n")) {
  const m = l.match(/^\s*([A-Z_]+)\s*=\s*"?([^"\n]*)"?\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const VOICE = process.env.VOICE || "ash";
const STYLE = "Calm, confident developer-tool demo narrator. Clear and warm, moderate pace, slight emphasis on numbers.";
const say = (t) => t.replace(/M C P/g, "M.C.P.").replace(/L L M/g, "L.L.M.");

async function openai(text) {
  const r = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "gpt-4o-mini-tts", voice: VOICE, input: text, instructions: STYLE, response_format: "wav" }),
  });
  if (!r.ok) throw new Error(`OpenAI ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return { buf: Buffer.from(await r.arrayBuffer()), fmt: "wav" };
}

// OpenRouter: chat completions with audio output (streamed pcm16, 24 kHz mono)
async function openrouter(text) {
  const r = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: process.env.OR_MODEL || "openai/gpt-audio", stream: true,
      modalities: ["text", "audio"], audio: { voice: VOICE, format: "pcm16" },
      messages: [{ role: "system", content: `You are a professional voice actor recording narration for a software product demo video. The user sends one line of the script. Speak exactly that line, word for word. ${STYLE} Do not add, answer, comment on or change anything.` },
        { role: "user", content: `Script line:\n${text}` }],
    }),
  });
  if (!r.ok) throw new Error(`OpenRouter ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const chunks = [];
  let rest = "", transcript = "";
  for await (const part of r.body) {
    rest += Buffer.from(part).toString();
    const lines = rest.split("\n"); rest = lines.pop();
    for (const l of lines) {
      if (!l.startsWith("data: ") || l === "data: [DONE]") continue;
      const a = JSON.parse(l.slice(6)).choices?.[0]?.delta?.audio;
      if (a?.data) chunks.push(Buffer.from(a.data, "base64"));
      if (a?.transcript) transcript += a.transcript;
    }
  }
  if (!chunks.length) throw new Error("OpenRouter returned no audio");
  // the audio model is a chat model: make sure it read the line rather than answering it
  const words = (t) => t.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  const want = words(text), got = new Set(words(transcript));
  const hit = want.filter((w) => got.has(w)).length / want.length;
  if (hit < 0.9 || words(transcript).length > want.length * 1.15) throw new Error(`transcript mismatch: ${transcript.slice(0, 120)}`);
  return { buf: Buffer.concat(chunks), fmt: "pcm" };
}

const tts = process.env.OPENAI_API_KEY ? openai : process.env.OPENROUTER_API_KEY ? openrouter : null;
if (!tts) { console.error("Set OPENAI_API_KEY or OPENROUTER_API_KEY (environment or video/.env)"); process.exit(1); }
fs.mkdirSync("public/voice", { recursive: true });
const out = {};
const only = process.env.ONLY ? process.env.ONLY.split(",") : null;
const prev = fs.existsSync("src/voice.json") ? JSON.parse(fs.readFileSync("src/voice.json", "utf8")).durations : {};
for (const [id, text] of Object.entries(LINES)) {
  if (only && !only.includes(id)) { out[id] = prev[id]; continue; }
  let res;
  for (let attempt = 1; !res; attempt++) {
    try { res = await tts(say(text)); } catch (e) { if (attempt >= 4) throw e; console.log(id, "retry:", e.message); }
  }
  const { buf, fmt } = res;
  const raw = `public/voice/${id}.raw`, wav = `public/voice/${id}.wav`;
  fs.writeFileSync(raw, buf);
  const inArgs = fmt === "pcm" ? ["-f", "s16le", "-ar", "24000", "-ac", "1", "-i", raw] : ["-i", raw];
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...inArgs, "-af", `${process.env.TEMPO ? `atempo=${process.env.TEMPO},` : ""}silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse,loudnorm=I=-16:TP=-1.5`, "-ar", "48000", "-ac", "2", wav]);
  fs.unlinkSync(raw);
  out[id] = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", wav]).toString().trim());
  console.log(id, out[id].toFixed(1), "s");
}
fs.writeFileSync("src/voice.json", JSON.stringify({ voice: `${tts.name}:${VOICE}`, durations: out }, null, 2));
console.log("total", Object.values(out).reduce((a, b) => a + b, 0).toFixed(1), "s");
