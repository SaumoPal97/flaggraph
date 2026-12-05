// Renders with Playwright's Chromium: Remotion's downloaded headless shell hangs on some macOS setups.
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
const extra = process.argv.slice(2);
execFileSync("npx", ["remotion", "render", "src/index.jsx", "FlagGraph", "out/flaggraph-demo.mp4", "--codec", "h264", "--crf", "18",
  `--browser-executable=${chromium.executablePath()}`, ...extra], { stdio: "inherit" });
