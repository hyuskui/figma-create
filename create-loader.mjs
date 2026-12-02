// Imports ui.hyuskui.com/create's theme code straight from apps/www, for build.mjs and the tests.
// Node (22.18 and later) strips the TypeScript types itself; this hook only resolves the site's
// "@/..." imports to apps/www/src/....ts.
import { register } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const src = join(dirname(fileURLToPath(import.meta.url)), "../../apps/www/src/");
let registered = false;

export async function loadCreate() {
  if (!registered) {
    const base = pathToFileURL(src).href;
    // apps/www's package.json has no "type": "module", so `load` says the .ts files are modules
    // (otherwise Node guesses, and warns that it re-parsed them).
    register("data:text/javascript," + encodeURIComponent(
      `const base = ${JSON.stringify(base)};
      export async function resolve(spec, ctx, next) {
        if (spec.startsWith("@/")) return next(base + spec.slice(2) + ".ts", ctx);
        return next(spec, ctx);
      }
      export async function load(url, ctx, next) {
        if (url.startsWith(base) && url.endsWith(".ts")) return next(url, { ...ctx, format: "module-typescript" });
        return next(url, ctx);
      }`));
    registered = true;
  }
  return import(pathToFileURL(join(src, "lib/create.ts")).href);
}
