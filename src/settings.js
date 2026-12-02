// A /create configuration (base, theme, chart, radius, font) and its Export and Import forms.
// build.mjs puts this file in both code.js and ui.html, so it uses no Figma or browser APIs
// (no URLSearchParams in Figma's sandbox). `data` is DATA from build.mjs, or the option lists the
// plugin sends the panel.

const SETTING_KEYS = ["base", "theme", "chart", "radius", "font"];
const CREATE_URL = "https://ui.hyuskui.com/create";

function settingValues(data) {
  return {
    base: data.baseColors,
    theme: ["base", ...data.accentColors],
    chart: data.chartColors,
    radius: data.radii.map((r) => r.value),
    font: data.fonts.map((f) => f.value),
  };
}

// Base color, Theme and Chart color also take a custom "#rrggbb" from the panel's color picker.
const COLOR_KEYS = ["base", "theme", "chart"];
const HEX_VALUE = /^#[0-9a-f]{6}$/i;

/** Like /create's fromSearch: a value it doesn't offer falls back to the default. */
function sanitizeConfig(data, input) {
  const allowed = settingValues(data);
  const out = {};
  for (const key of SETTING_KEYS) {
    const v = input ? input[key] : undefined;
    out[key] = typeof v === "string" && allowed[key].includes(v) ? v
      : COLOR_KEYS.includes(key) && typeof v === "string" && HEX_VALUE.test(v) ? v.toLowerCase()
      : data.defaultConfig[key];
  }
  return out;
}

/** Like /create's toSearch: only what differs from the default, in /create's key order. */
function configToSearch(data, config) {
  const parts = SETTING_KEYS.filter((k) => config[k] !== data.defaultConfig[k]).map((k) => `${k}=${encodeURIComponent(config[k])}`);
  return parts.length ? `?${parts.join("&")}` : "";
}

const configToUrl = (data, config) => CREATE_URL + configToSearch(data, config);

function exportSettings(data, config) {
  const c = sanitizeConfig(data, config);
  return JSON.stringify({ hyuskui: "create", version: 1, ...c, url: configToUrl(data, c) }, null, 2);
}

function parseQuery(text) {
  let q = text.trim();
  const at = q.indexOf("?");
  if (at >= 0) q = q.slice(at + 1);
  q = q.split("#")[0];
  const out = {};
  for (const pair of q.split("&")) {
    if (!pair) continue;
    const eq = pair.indexOf("=");
    const dec = (s) => { try { return decodeURIComponent(s.replace(/\+/g, " ")); } catch (e) { return s; } };
    const key = dec(eq < 0 ? pair : pair.slice(0, eq));
    if (SETTING_KEYS.includes(key)) out[key] = dec(eq < 0 ? "" : pair.slice(eq + 1));
  }
  return out;
}

/**
 * Reads what Export wrote, a ui.hyuskui.com/create link or its query ("?base=stone&theme=blue").
 * Returns { config, source, ignored }: `ignored` lists keys whose values /create doesn't offer,
 * which fall back to the default as they do on /create.
 */
function importSettings(data, text) {
  const s = String(text || "").trim();
  if (!s) throw new Error("Paste settings JSON or a ui.hyuskui.com/create link.");
  let raw, source;
  if (s.startsWith("{")) {
    let obj;
    try { obj = JSON.parse(s); } catch (e) { throw new Error("That isn't valid JSON."); }
    raw = obj && typeof obj.config === "object" && obj.config ? obj.config : obj;
    // A JSON with only a url (or a hand-edited one) still works.
    if (!SETTING_KEYS.some((k) => k in raw) && typeof obj.url === "string") raw = parseQuery(obj.url);
    source = "json";
  } else if (/^(https?:\/\/|[\w.-]*\/create|\?|[a-z]+=)/i.test(s)) {
    raw = parseQuery(s);
    source = "url";
  } else {
    throw new Error("Paste settings JSON or a ui.hyuskui.com/create link.");
  }
  const config = sanitizeConfig(data, raw);
  const ignored = SETTING_KEYS.filter((k) => k in raw && raw[k] !== config[k]);
  return { config, source, ignored };
}
