# Demo video

The ~1:45 hackathon video: real screen recordings of the web app, a voice-over, and the real `flaggraph`
CLI output, composed with [Remotion](https://www.remotion.dev).

```bash
cd video && npm install
(cd ../viewer && python3 -m http.server 8765 --bind 127.0.0.1) &   # the web app being recorded

npm run record                     # Playwright drives the app at 1920x1080 → public/recordings/*.mp4 + marks.json
npm run voice:ai                   # narration (src/script.js) → public/voice/*.wav via OpenAI gpt-audio on OpenRouter
                                   #   (OPENROUTER_API_KEY or OPENAI_API_KEY in video/.env); `npm run voice` uses macOS `say`
npm run graph                      # graph scene data: read from examples/acme-shop/.flaggraph/graph.rl, laid out with d3-force
npm run render                     # → out/flaggraph-demo.mp4
npm run studio                     # optional: preview and tweak in Remotion Studio
```

* `VOICE="Ava (Premium)" npm run voice` uses a better macOS voice (System Settings → Accessibility →
  Spoken Content → Manage Voices). Or record your own lines as `public/voice/<scene>.wav` and rerun only render.
* Scene lengths follow the narration; `marks.json` records when each moment happened in a recording so long
  waits (downloading Unleash) are cut, with a caption saying how long they took.
* `src/terminal.json` is captured from `flaggraph plan` and `flaggraph verify` on the acme-shop demo.
* `npm run render` uses Playwright's Chromium, since Remotion's downloaded headless shell hangs on some macOS setups.
* Remotion is free for individuals and companies of up to three people; see its license.
