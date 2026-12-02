// Renders cover.html and icon.html to the PNGs Figma Community asks for: a 1920 × 960 cover and a
// 128 × 128 icon. Uses headless Chrome; set CHROME to its binary if it isn't in the usual place.
// Usage: node tools/figma-create/assets/render.mjs
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const chrome = process.env.CHROME || ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(existsSync);
if (!chrome) throw new Error("No Chrome found; set CHROME=/path/to/chrome");

for (const [name, w, h] of [["cover", 1920, 960], ["icon", 128, 128]]) {
  const out = join(here, `${name}.png`);
  execFileSync(chrome, [
    "--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1",
    "--allow-file-access-from-files", "--virtual-time-budget=2000",
    `--window-size=${w},${h}`, `--screenshot=${out}`, pathToFileURL(join(here, `${name}.html`)).href,
  ], { stdio: "ignore" });
  console.log(`${name}.png (${w} × ${h})`);
}
