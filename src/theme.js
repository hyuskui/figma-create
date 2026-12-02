// Apply: writes a /create theme into the file's variables and text styles. Every collection has
// one mode (Figma's Starter plan), so light and dark are two collections with the same names.
// Apply only sets values and adds what is missing: it never deletes, and a second run with the
// same settings changes nothing.

const PALETTE_COL = "Palette";
const LIGHT_COL = "Theme / Light";
const DARK_COL = "Theme / Dark";
const RADIUS_COL = "Radius";
const THEME_COLS = [[LIGHT_COL, "light"], [DARK_COL, "dark"]];
const CHART_VARS = ["chart/1", "chart/2", "chart/3", "chart/4", "chart/5"];
const CONFIG_KEY = "config"; // figma.root plugin data: the settings last applied

// theme.rs's corner scale as multiples of `radius`, keyed by the names hyuskui files use. Fixed
// by name, never read back from values: after "None" every value is 0 and the ratios would be lost.
// radius-card is the file's name for the 14px (xl) step. radius-full stays a pill.
const RADIUS_SCALE = {
  "radius-sm": 0.6, "radius-md": 0.8, radius: 1, "radius-lg": 1, "radius-xl": 1.4, "radius-card": 1.4,
  "radius-2xl": 1.8, "radius-3xl": 2.2, "radius-4xl": 2.6,
};
const RADIUS_FIXED = new Set(["radius-full", "radius-none"]);
// What "Create collections" adds to a new Radius collection.
const RADIUS_NEW = ["radius-sm", "radius-md", "radius", "radius-xl", "radius-2xl", "radius-3xl", "radius-4xl"];
// tint/<token>/<pct>, pct with "_" for "." (4_5 is 4.5%). The token may hold "/" (chart/1).
const TINT = /^tint\/(.+)\/(\d+(?:_\d+)?)$/;

const round2 = (n) => Math.round(n * 100) / 100;
const hexRgba = (hex) => ({ r: ((hex >> 16) & 255) / 255, g: ((hex >> 8) & 255) / 255, b: (hex & 255) / 255, a: 1 });

/** The file's hyuskui collections and text styles, with every variable by name. */
async function readFile() {
  const file = { cols: {}, byId: {}, styles: {} };
  const cols = await figma.variables.getLocalVariableCollectionsAsync();
  for (const name of [PALETTE_COL, LIGHT_COL, DARK_COL, RADIUS_COL]) {
    const col = cols.find((c) => c.name === name);
    if (!col) continue;
    const vars = {};
    for (const id of col.variableIds) {
      const v = await figma.variables.getVariableByIdAsync(id);
      if (v) { vars[v.name] = v; file.byId[v.id] = v; }
    }
    file.cols[name] = { col, vars, mode: col.modes[0].modeId };
  }
  const styles = await figma.getLocalTextStylesAsync();
  // A style group counts too: "text/sm", "text/base"… are all "text".
  for (const key of ["text", "mono"]) file.styles[key] = styles.filter((s) => { const n = s.name.trim().toLowerCase(); return n === key || n.startsWith(key + "/"); });
  return file;
}

function fileStatus(file) {
  const missing = [PALETTE_COL, LIGHT_COL, DARK_COL, RADIUS_COL].filter((n) => !file.cols[n]);
  const styles = ["text", "mono"].filter((k) => !file.styles[k].length);
  return { hyuskui: !!(file.cols[LIGHT_COL] && file.cols[DARK_COL]), missing, styles };
}

let FONT_LIST = null; // family -> styles
async function fontList() {
  if (!FONT_LIST) {
    FONT_LIST = {};
    for (const f of await figma.listAvailableFontsAsync()) (FONT_LIST[f.fontName.family] = FONT_LIST[f.fontName.family] || []).push(f.fontName.style);
  }
  return FONT_LIST;
}

/**
 * The families the "text" and "mono" styles get. /create has one font: "text" takes it; "mono"
 * stays Geist Mono unless the font is itself a mono. A family Figma can't load falls back
 * (Geist, then Inter; Geist Mono), and `fallback` says so.
 */
function fontPlan(config, list) {
  const picked = DATA.fonts.find((f) => f.value === config.font) || DATA.fonts[0];
  const first = (names) => names.find((n) => list[n]) || null;
  const text = first([picked.family, "Geist", "Inter"]);
  const monoWant = picked.mono ? picked.family : "Geist Mono";
  const mono = first([monoWant, "Geist Mono"]);
  return {
    text: { want: picked.family, family: text, fallback: text !== picked.family },
    mono: { want: monoWant, family: mono, fallback: mono !== monoWant },
  };
}

const isAlias = (v) => v && typeof v === "object" && v.type === "VARIABLE_ALIAS";
function sameValue(a, b) {
  if (isAlias(a) || isAlias(b)) return isAlias(a) && isAlias(b) && a.id === b.id;
  if (typeof a === "number" || typeof b === "number") return a === b;
  if (!a || !b) return false;
  return ["r", "g", "b"].every((k) => Math.abs(a[k] - b[k]) < 1e-6) && Math.abs((a.a ?? 1) - (b.a ?? 1)) < 1e-6;
}

/** Sets `value` unless the variable already holds it. Returns whether it changed. */
function put(v, modeId, value) {
  if (sameValue((v.valuesByMode || {})[modeId], value)) return false;
  v.setValueForMode(modeId, value);
  return true;
}

/** A colour variable's value, following aliases. */
function resolveColor(file, value, depth = 0) {
  if (isAlias(value)) {
    const t = file.byId[value.id];
    if (!t || depth > 8) return null;
    const m = Object.keys(t.valuesByMode || {})[0];
    return m ? resolveColor(file, t.valuesByMode[m], depth + 1) : null;
  }
  return value && typeof value === "object" && "r" in value ? value : null;
}

/** A DATA token spec as a variable value: an alias to its Palette variable, or a raw colour. */
function valueOf(file, spec, stats) {
  if (typeof spec === "string") {
    const p = file.cols[PALETTE_COL] && file.cols[PALETTE_COL].vars[spec];
    if (p) { stats.aliases++; return figma.variables.createVariableAlias(p); }
    stats.rawForAlias++;
    return hexRgba(DATA.palette[spec]);
  }
  return { r: spec[0], g: spec[1], b: spec[2], a: spec[3] };
}

function variableIn(c, name, type, stats) {
  let v = c.vars[name];
  if (!v) {
    v = figma.variables.createVariable(name, c.col, type);
    c.vars[name] = v;
    stats.added++;
  }
  return v;
}

const post = (msg) => figma.ui.postMessage(msg);
// Figma shows nothing from the panel until the plugin yields, so each step gives it a frame.
const progress = (done, total, label) => { post({ type: "progress", done, total, label }); return new Promise((r) => setTimeout(r, 16)); };

/** Writes `config` into the file. Returns a report, or { needsSetup } if this isn't a hyuskui file. */
async function applyTheme(input, { retype = true } = {}) {
  const config = sanitizeConfig(DATA, input);
  // Out of 100: the variable steps take a moment, the text-layer scan nearly all of a run.
  const total = 100;
  await progress(0, total, "Reading variables");
  const file = await readFile();
  const status = fileStatus(file);
  if (!status.hyuskui) return { needsSetup: true, status };

  const report = { config, themes: {}, tints: { count: 0, changed: 0 }, radius: { changed: 0, unknown: [] }, fonts: {}, notes: [] };
  const chartKey = config.chart === "base" ? config.base : config.chart;
  let step = 1;
  for (const [colName, mode] of THEME_COLS) {
    await progress(2 * step++, total, `${colName}`);
    const c = file.cols[colName];
    const stats = { changed: 0, added: 0, aliases: 0, rawForAlias: 0 };
    const specs = DATA.tokens[config.base][config.theme][mode];
    const chart = DATA.charts[chartKey][mode];
    const entries = [...DATA.tokenNames.map((n) => [n, specs[n]]), ...CHART_VARS.map((n, i) => [n, chart[i]])];
    for (const [name, spec] of entries) {
      const v = variableIn(c, name, "COLOR", stats);
      if (put(v, c.mode, valueOf(file, spec, stats))) stats.changed++;
      file.byId[v.id] = v;
    }
    report.themes[colName] = stats;
    if (stats.rawForAlias) report.notes.push(`${colName}: ${stats.rawForAlias} colours written raw (no Palette variable to alias)`);
  }

  // Tints copy their token's colour, alias followed, with the percentage as alpha.
  await progress(2 * step++, total, "Tints");
  for (const [colName] of THEME_COLS) {
    const c = file.cols[colName];
    for (const [name, v] of Object.entries(c.vars)) {
      const m = name.match(TINT);
      if (!m || !c.vars[m[1]]) continue;
      const base = resolveColor(file, c.vars[m[1]].valuesByMode[c.mode]);
      if (!base) continue;
      report.tints.count++;
      const pct = Number(m[2].replace("_", ".")) / 100;
      if (put(v, c.mode, { r: base.r, g: base.g, b: base.b, a: (base.a ?? 1) * pct })) report.tints.changed++;
    }
  }

  await progress(2 * step++, total, "Radius");
  const rc = file.cols[RADIUS_COL];
  const px = (DATA.radii.find((r) => r.value === config.radius) || { px: 10 }).px;
  if (rc) {
    for (const [name, v] of Object.entries(rc.vars)) {
      if (v.resolvedType !== "FLOAT") continue;
      const mult = RADIUS_SCALE[name];
      if (mult == null) { if (!RADIUS_FIXED.has(name)) report.radius.unknown.push(name); continue; }
      if (put(v, rc.mode, round2(px * mult))) report.radius.changed++;
    }
  } else report.notes.push("no Radius collection");

  await progress(2 * step++, total, "Fonts");
  report.fonts = await applyFonts(file, config);
  const plan = fontPlan(config, await fontList());
  report.layers = retype && plan.text.family
    ? await retypeText(plan.text.family, await fontList(), new Set(["Geist Mono", plan.mono.family].filter(Boolean)),
      (i, n) => progress(10 + 90 * (i / n), total, `Text layers: page ${i + 1} of ${n}`))
    : { layers: 0, ranges: 0, failed: 0, styled: 0, from: [] };

  figma.root.setPluginData(CONFIG_KEY, JSON.stringify(config));
  await progress(total, total, "Done");
  report.summary = summarize(report);
  return report;
}

async function applyFonts(file, config) {
  const list = await fontList();
  const plan = fontPlan(config, list);
  const out = {};
  for (const key of ["text", "mono"]) {
    const group = file.styles[key];
    const p = plan[key];
    if (!group.length) { out[key] = { missing: true }; continue; }
    if (!p.family) { out[key] = { family: group[0].fontName.family, unavailable: p.want, changed: false }; continue; }
    const styles = list[p.family];
    let changed = 0;
    for (const style of group) {
      // Each style keeps its own weight, or the nearest the new family has.
      const fontStyle = nearestStyle(style.fontName.style, styles);
      if (style.fontName.family === p.family && style.fontName.style === fontStyle) continue;
      await figma.loadFontAsync({ family: p.family, style: fontStyle });
      style.fontName = { family: p.family, style: fontStyle };
      changed++;
    }
    out[key] = { family: p.family, styles: group.length, changed: changed > 0, count: changed, fallback: p.fallback ? p.want : null };
  }
  return out;
}

function summarize(r) {
  const parts = [];
  for (const [name, s] of Object.entries(r.themes)) {
    const what = name.replace("Theme / ", "");
    // A variable just added was also "changed" (it had no value); count it once.
    parts.push(s.added ? `${what}: ${s.added} added, ${s.changed - s.added} changed` : `${what}: ${s.changed} changed`);
  }
  parts.push(`tints: ${r.tints.changed} of ${r.tints.count} changed`);
  parts.push(`radius: ${r.radius.changed} changed`);
  for (const key of ["text", "mono"]) {
    const f = r.fonts[key];
    if (f.missing) parts.push(`no "${key}" text style`);
    else if (f.unavailable) parts.push(`"${key}": ${f.unavailable} isn't available, kept ${f.family}`);
    else parts.push(`"${key}"${f.styles > 1 ? ` (${f.styles} styles)` : ""} ${f.changed ? "→" : "stays"} ${f.family}${f.fallback ? ` (${f.fallback} isn't available)` : ""}`);
  }
  const l = r.layers;
  if (l.layers || l.failed) parts.push(`text layers: ${l.layers} → ${l.to || r.fonts.text.family}${l.failed ? ` (${l.failed} failed: ${l.firstError})` : ""}`);
  if (r.radius.unknown.length) parts.push(`left unknown radius ${r.radius.unknown.join(", ")}`);
  parts.push(...r.notes);
  const changed = Object.values(r.themes).reduce((n, s) => n + s.changed + s.added, 0) + r.tints.changed + r.radius.changed +
    ["text", "mono"].filter((k) => r.fonts[k].changed).length + l.layers;
  return (changed ? "" : "Nothing changed: the file already has this theme. ") + parts.join(" · ");
}

/**
 * For a file without hyuskui's collections: adds the missing Palette, Theme / Light, Theme / Dark
 * and Radius collections and the "text" and "mono" text styles, then applies `config`. Never
 * touches what exists.
 */
async function setupFile(input) {
  const file = await readFile();
  const created = [];
  const make = (name) => { const col = figma.variables.createVariableCollection(name); created.push(name); return col; };
  if (!file.cols[PALETTE_COL]) {
    const col = make(PALETTE_COL);
    const mode = col.modes[0].modeId;
    for (const [name, hex] of Object.entries(DATA.palette)) figma.variables.createVariable(name, col, "COLOR").setValueForMode(mode, hexRgba(hex));
  }
  for (const [name] of THEME_COLS) if (!file.cols[name]) make(name);
  if (!file.cols[RADIUS_COL]) {
    const col = make(RADIUS_COL);
    for (const name of RADIUS_NEW) {
      const v = figma.variables.createVariable(name, col, "FLOAT");
      v.scopes = ["CORNER_RADIUS"];
      v.setValueForMode(col.modes[0].modeId, round2(10 * RADIUS_SCALE[name]));
    }
  }
  const list = await fontList();
  for (const [key, families] of [["text", ["Geist", "Inter"]], ["mono", ["Geist Mono", "Roboto Mono", "Inter"]]]) {
    if (file.styles[key].length) continue;
    const family = families.find((f) => list[f] && list[f].includes("Regular"));
    if (!family) continue;
    await figma.loadFontAsync({ family, style: "Regular" });
    const s = figma.createTextStyle();
    s.name = key;
    s.fontName = { family, style: "Regular" };
    s.fontSize = 14;
    s.lineHeight = { unit: "PIXELS", value: 20 };
    created.push(`text style "${key}"`);
  }
  // Text already in this file is its own, not figma-sync's: setup leaves its fonts alone.
  const report = await applyTheme(input, { retype: false });
  return { created, report };
}

function savedConfig() {
  const raw = figma.root.getPluginData(CONFIG_KEY);
  if (!raw) return null;
  try { return sanitizeConfig(DATA, JSON.parse(raw)); } catch (e) { return null; }
}
