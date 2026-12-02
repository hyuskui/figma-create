// Where the hyuskui/ui checkout is. The build imports /create's theme code
// (apps/www/src/lib/create.ts) and figma-sync's Tailwind palette (tools/figma-sync/src/palette.js)
// from it, so a theme in Figma is the theme the site builds.
//
// HYUSKUI_UI=<path> uses that checkout as it is. Otherwise .ui/ holds a shallow clone of
// hyuskui/ui's main, made on first use and brought up to date on each build (HYUSKUI_UI_OFFLINE=1
// skips the update).
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const REPO = "https://github.com/hyuskui/ui.git";
const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();

function locate() {
  if (process.env.HYUSKUI_UI) {
    const dir = resolve(process.env.HYUSKUI_UI);
    if (!existsSync(join(dir, "apps/www/src/lib/create.ts"))) throw new Error(`HYUSKUI_UI=${dir} isn't a hyuskui/ui checkout`);
    return dir;
  }
  const dir = join(here, ".ui");
  if (!existsSync(join(dir, ".git"))) git("clone", "--quiet", "--depth", "1", REPO, dir);
  else if (!process.env.HYUSKUI_UI_OFFLINE) {
    git("-C", dir, "fetch", "--quiet", "--depth", "1", "origin", "main");
    git("-C", dir, "reset", "--quiet", "--hard", "FETCH_HEAD");
  }
  return dir;
}

let cached;
/** The hyuskui/ui checkout: { dir, commit }. */
export function ui() {
  if (!cached) {
    const dir = locate();
    let commit = "unknown";
    try { commit = git("-C", dir, "rev-parse", "--short", "HEAD"); } catch {}
    cached = { dir, commit };
  }
  return cached;
}
