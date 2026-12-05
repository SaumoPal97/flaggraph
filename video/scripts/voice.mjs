// Voice-over: one audio file per scene from macOS `say`, plus durations for the composition.
//   VOICE="Ava (Premium)" node scripts/voice.mjs   (default Samantha)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { LINES } from "../src/script.js";

const voice = process.env.VOICE || "Samantha";
const rate = process.env.RATE || "178";
const out = {};
for (const [id, text] of Object.entries(LINES)) {
  const aiff = `public/voice/${id}.aiff`, wav = `public/voice/${id}.wav`;
  execFileSync("say", ["-v", voice, "-r", rate, "-o", aiff, text]);
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", aiff, "-ar", "48000", "-ac", "2", wav]);
  fs.unlinkSync(aiff);
  out[id] = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", wav]).toString().trim());
}
fs.writeFileSync("src/voice.json", JSON.stringify({ voice, durations: out }, null, 2));
console.log(out, "total", Object.values(out).reduce((a, b) => a + b, 0).toFixed(1), "s");
