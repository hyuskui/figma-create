// Runs code.js against a strict stand-in for the Figma Plugin API and checks it against
// ui.hyuskui.com/create's own code (apps/www/src/lib/create.ts, imported here separately from
// the table build.mjs bakes into code.js).
//
// The stand-in throws where Figma throws or where a rule has broken a real run: sync variable and
// style getters, "." in variable names, a font that isn't loaded or isn't installed, mutating a
// frozen paint, values out of range, aliases of the wrong type. It also fails on any node created
// or removed, and on any variable, collection or style deleted.
//
// Scenarios:
//   1. a hyuskui file: apply a preset and compare every theme colour, chart colour, tint, radius
//      and text style with create.ts; every base × theme; apply twice (the second changes nothing);
//      mono fonts and fonts Figma can't load.
//   2. Light / Dark: a frame with fills, strokes, gradient stops, effects, mixed text, an instance
//      and a main component goes light → dark → light and gets the same bindings back.
//   3. Export → Import, /create links both ways, and bad input.
//   4. a file that isn't a hyuskui file: Apply changes nothing and asks; setup adds the collections
//      and styles, then the theme; setup again adds nothing.
// Usage: node test/mock.mjs
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { loadCreate } from "../create-loader.mjs";
import { ui } from "../ui.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const code = readFileSync(join(root, "code.js"), "utf8");
const uiHtml = readFileSync(join(root, "ui.html"), "utf8");
const settingsSrc = readFileSync(join(root, "src/settings.js"), "utf8");
const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
const create = await loadCreate();
// The Palette the hyuskui file holds: figma-sync's palette.js, which wrote it.
const PALETTE = new Function(readFileSync(join(ui().dir, "tools/figma-sync/src/palette.js"), "utf8") + "; return PALETTE;")();

const problems = [];
const check = (ok, msg) => { if (!ok) problems.push(msg); return ok; };
const fail = (m) => { throw new Error(m); };

// ---------------------------------------------------------------------------------------------
// Colour helpers, independent of the plugin's.
const hslToRgb = ([h, s, l]) => {
  s /= 100; l /= 100;
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  return [0, 8, 4].map((n) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)));
};
const hexRgba = (h, a = 1) => ({ r: ((h >> 16) & 255) / 255, g: ((h >> 8) & 255) / 255, b: (h & 255) / 255, a });
const paletteHex = {};
for (const [n, s] of Object.entries(PALETTE)) {
  if (typeof s === "number") paletteHex[n] = s;
  else for (const [shade, hex] of Object.entries(s)) paletteHex[`${n}/${shade}`] = hex;
}

// ---------------------------------------------------------------------------------------------
// The stand-in.
const FONTS_ALL = [
  ...["Regular", "Medium", "SemiBold", "Bold"].flatMap((s) => ["Geist", "Inter", "Figtree", "DM Sans"].map((f) => [f, s])),
  ...["Regular", "Medium", "Bold"].flatMap((s) => ["Geist Mono", "JetBrains Mono", "Roboto Mono"].map((f) => [f, s])),
];
const FONTS_NO_GEIST = FONTS_ALL.filter(([f]) => !f.startsWith("Geist"));

function simulate({ hyuskui = true, fonts = FONTS_ALL } = {}) {
  let nextId = 100;
  const MIXED = Symbol("figma.mixed");
  const available = new Set(fonts.map(([f, s]) => `${f}/${s}`));
  const loaded = new Set();
  const counters = { nodesCreated: 0, setValue: 0, createVariable: 0, createCollection: 0, createStyle: 0, fontSets: 0, textScans: 0 };
  const vars = {}; // id -> variable
  const collections = [];
  const styles = [];
  const deep = (o) => Object.freeze(Array.isArray(o) ? o.map(deep) : o && typeof o === "object" ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, deep(v)])) : o);
  const aliasOk = (a, what) => { if (!a || a.type !== "VARIABLE_ALIAS" || !vars[a.id]) fail(`${what}: bound to a missing variable`); if (vars[a.id].resolvedType !== "COLOR") fail(`${what}: bound to a ${vars[a.id].resolvedType}`); };
  const checkPaints = (ps, what) => {
    if (!Array.isArray(ps)) fail(`${what} must be an array`);
    for (const p of ps) {
      if (p.type === "SOLID") {
        if ("a" in p.color) fail(`${what}: color has an "a" field`);
        if (p.boundVariables && p.boundVariables.color) aliasOk(p.boundVariables.color, what);
      } else if (p.type.startsWith("GRADIENT_")) {
        for (const s of p.gradientStops) { if (!("a" in s.color)) fail(`${what}: gradient stop without alpha`); if (s.boundVariables && s.boundVariables.color) aliasOk(s.boundVariables.color, what); }
      } else fail(`${what}: unexpected paint ${p.type}`);
    }
  };

  const mkVar = (name, type, col) => {
    if (/[.{}]/.test(name)) fail(`Figma rejects the variable name "${name}"`);
    if (col.variableIds.some((id) => vars[id].name === name)) fail(`createVariable: "${name}" already exists in ${col.name}`);
    const v = {
      id: `VariableID:${nextId++}`, name, resolvedType: type, values: {}, _scopes: ["ALL_SCOPES"], variableCollectionId: col.id,
      get valuesByMode() { return { ...this.values }; },
      set scopes(s) { if (!Array.isArray(s)) fail("scopes"); this._scopes = s; }, get scopes() { return this._scopes; },
      setValueForMode(mode, val) {
        if (!col.modes.some((m) => m.modeId === mode)) fail(`setValueForMode ${name}: mode ${mode} isn't in ${col.name}`);
        if (val && val.type === "VARIABLE_ALIAS") { if (!vars[val.id]) fail(`${name}: alias to a missing variable`); if (vars[val.id].resolvedType !== type) fail(`${name}: alias to a ${vars[val.id].resolvedType}`); if (val.id === this.id) fail(`${name}: alias to itself`); }
        else if (type === "FLOAT") { if (typeof val !== "number" || Number.isNaN(val)) fail(`${name}: FLOAT value ${val}`); }
        else for (const k of ["r", "g", "b", "a"]) if (!(val[k] >= 0 && val[k] <= 1)) fail(`setValueForMode ${name}: ${k} = ${val[k]}`);
        counters.setValue++;
        this.values[mode] = deep(val);
      },
      remove() { fail(`deleted variable ${name}`); },
    };
    vars[v.id] = v;
    col.variableIds.push(v.id);
    return v;
  };
  const mkCol = (name) => {
    if (collections.some((c) => c.name === name)) fail(`collection "${name}" already exists`);
    const c = { name, id: `VariableCollectionId:${nextId++}`, modes: [{ modeId: `${nextId++}:0`, name: "Mode 1" }], variableIds: [], remove() { fail(`deleted collection ${name}`); } };
    collections.push(c);
    return c;
  };
  const mkStyle = (name, family, style) => {
    const s = {
      id: `S:${nextId++}`, name, _font: { family, style }, fontSize: 14, lineHeight: { unit: "AUTO" },
      get fontName() { return { ...this._font }; },
      set fontName(v) {
        if (!available.has(`${v.family}/${v.style}`)) fail(`text style ${this.name}: ${v.family} ${v.style} isn't available`);
        if (!loaded.has(`${v.family}/${v.style}`)) fail(`text style ${this.name}: font not loaded: ${v.family} ${v.style}`);
        this._font = { ...v };
      },
      remove() { fail(`deleted text style ${name}`); },
    };
    styles.push(s);
    return s;
  };

  class Node {
    constructor(type, name) {
      this.id = `1:${nextId++}`; this.type = type; this.name = name || type; this.parent = null; this._data = {};
      if (!["TEXT", "RECTANGLE", "ELLIPSE", "VECTOR"].includes(type)) this.children = [];
      if (type !== "PAGE" && type !== "DOCUMENT") { this._fills = deep([]); this._strokes = deep([]); this._effects = deep([]); }
    }
    get fills() { return this._fills; }
    set fills(v) { checkPaints(v, `${this.name}.fills`); this._fills = deep(v); this._log("fills"); }
    get strokes() { return this._strokes; }
    set strokes(v) { checkPaints(v, `${this.name}.strokes`); this._strokes = deep(v); this._log("strokes"); }
    get effects() { return this._effects; }
    set effects(v) {
      if (!Array.isArray(v)) fail("effects must be an array");
      for (const e of v) { if (!["DROP_SHADOW", "INNER_SHADOW", "LAYER_BLUR", "BACKGROUND_BLUR"].includes(e.type)) fail(`effect ${e.type}`); if (e.boundVariables && e.boundVariables.color) aliasOk(e.boundVariables.color, `${this.name}.effects`); }
      this._effects = deep(v); this._log("effects");
    }
    _log(what) { if (this._override === undefined && this._inInstance) this._override = []; if (this._inInstance) this._override.push(what); }
    appendChild(c) { if (c.parent) c.parent.children.splice(c.parent.children.indexOf(c), 1); c.parent = this; this.children.push(c); }
    setPluginData(k, v) { if (typeof v !== "string") fail("plugin data must be a string"); this._data[k] = v; }
    getPluginData(k) { return this._data[k] || ""; }
    findAll(fn) { const out = []; const walk = (n) => { for (const c of n.children || []) { if (fn(c)) out.push(c); walk(c); } }; walk(this); return out; }
    findAllWithCriteria({ types }) {
      // dynamic-page: another page's layers can't be read until it is loaded.
      if (this.type === "PAGE" && !this._loaded && this !== figma.currentPage) fail(`read page "${this.name}" before loadAsync`);
      counters.textScans++;
      return this.findAll((n) => types.includes(n.type));
    }
    remove() { fail(`removed node ${this.name}`); }
    async loadAsync() { this._loaded = true; }
  }
  class Text extends Node {
    constructor(name, segments) { super("TEXT", name); this._segs = segments.map((s) => ({ ...s, fills: deep(s.fills) })); this._fills = undefined; }
    get characters() { return "x".repeat(this._segs.at(-1).end); }
    get fills() {
      const f = this._segs.map((s) => JSON.stringify(s.fills));
      return f.every((x) => x === f[0]) ? this._segs[0].fills : MIXED;
    }
    // Setting a whole text node's fills needs no font, as in Figma.
    set fills(v) { checkPaints(v, `${this.name}.fills`); for (const s of this._segs) s.fills = deep(v); }
    getStyledTextSegments(fields) {
      if (JSON.stringify(fields) === '["fills"]') return this._segs.map((s) => ({ start: s.start, end: s.end, characters: "x".repeat(s.end - s.start), fills: s.fills }));
      if (JSON.stringify(fields) !== '["fontName","textStyleId"]') fail(`getStyledTextSegments(${fields})`);
      // Figma merges neighbours that agree on the fields asked for.
      const out = [];
      for (const s of this._segs) {
        const last = out.at(-1), style = s.styleId || "";
        if (last && last.fontName.family === s.font.family && last.fontName.style === s.font.style && last.textStyleId === style) last.end = s.end;
        else out.push({ start: s.start, end: s.end, fontName: { ...s.font }, textStyleId: style });
      }
      return out;
    }
    get fontName() {
      const f = this._segs.map((s) => `${s.font.family}/${s.font.style}`);
      return f.every((x) => x === f[0]) ? { ...this._segs[0].font } : MIXED;
    }
    _setFont(segs, v, what) {
      if (!available.has(`${v.family}/${v.style}`)) fail(`${this.name}: ${what} ${v.family} ${v.style} isn't available`);
      if (!loaded.has(`${v.family}/${v.style}`)) fail(`${this.name}: ${what} with unloaded font ${v.family} ${v.style}`);
      for (const s of segs) if (!loaded.has(`${s.font.family}/${s.font.style}`)) fail(`${this.name}: ${what} over unloaded font ${s.font.family} ${s.font.style}`);
      if (segs.some((s) => s.styleId)) fail(`${this.name}: ${what} on a range with a text style (detaches it)`);
      for (const s of segs) s.font = { family: v.family, style: v.style };
      counters.fontSets++;
    }
    set fontName(v) { this._setFont(this._segs, v, "fontName"); }
    setRangeFontName(start, end, v) {
      const segs = this._segs.filter((s) => s.start >= start && s.end <= end);
      if (!segs.length || segs[0].start !== start || segs.at(-1).end !== end) fail(`${this.name}: setRangeFontName(${start}, ${end}) doesn't line up with its ranges`);
      this._setFont(segs, v, "setRangeFontName");
    }
    getRangeAllFontNames(start, end) { return this._segs.filter((s) => s.start < end && s.end > start).map((s) => ({ ...s.font })); }
    setRangeFills(start, end, fills) {
      checkPaints(fills, `${this.name} range fills`);
      const segs = this._segs.filter((s) => s.start >= start && s.end <= end);
      if (!segs.length || segs[0].start !== start || segs.at(-1).end !== end) fail(`${this.name}: setRangeFills(${start}, ${end}) doesn't line up with its ranges`);
      for (const s of segs) {
        if (!loaded.has(`${s.font.family}/${s.font.style}`)) fail(`${this.name}: setRangeFills with unloaded font ${s.font.family} ${s.font.style}`);
        s.fills = deep(fills);
      }
    }
  }

  const page = (name) => { const p = new Node("PAGE", name); p.selection = []; return p; };
  const doc = new Node("DOCUMENT", "Document");
  const pages = [page("Cover"), page("Components")];
  // figma-sync's Create page: /create's preview, which Apply opens and zooms to.
  let preview = null;
  if (hyuskui) {
    const p = page("Create");
    preview = new Node("FRAME", "Create / Dashboard");
    p.appendChild(preview);
    pages.push(p);
  }
  for (const p of pages) doc.appendChild(p);
  const zoomed = [];

  // A hyuskui file as figma-sync leaves it.
  const LIGHT = { background: 0xffffff, foreground: 0x000000, card: 0xffffff, card_foreground: 0x000000, muted: 0xf5f5f5, muted_foreground: 0x737373,
    primary: 0x000000, primary_foreground: 0xfafafa, secondary: 0xf5f5f5, secondary_foreground: 0x171717, accent: 0xf5f5f5, accent_foreground: 0x171717,
    destructive: 0xe7000b, destructive_foreground: 0xfafafa, border: 0xe5e5e5, input: 0xe5e5e5, ring: 0xa1a1a1 };
  const DARK = { background: 0x0a0a0a, foreground: 0xfafafa, card: 0x171717, card_foreground: 0xfafafa, muted: 0x262626, muted_foreground: 0xa1a1a1,
    primary: 0xe5e5e5, primary_foreground: 0x171717, secondary: 0x262626, secondary_foreground: 0xfafafa, accent: 0x404040, accent_foreground: 0xfafafa,
    destructive: 0xff6467, destructive_foreground: 0xfafafa, border: [0xffffff, 0.1], input: [0xffffff, 0.15], ring: 0x737373 };
  const EXTRA = { "chart/1": 0x8ec5ff, "chart/2": 0x2b7fff, "chart/3": 0x155dfc, "chart/4": 0x1447e6, "chart/5": 0x193cb8, send: 0x1447e6 };
  const TINTS = ["tint/primary/5", "tint/foreground/4_5", "tint/chart/1/20", "tint/border/50", "tint/market/up/10", "tint/muted/100"];
  let LEGACY = null;
  if (hyuskui) {
    const pal = mkCol("Palette");
    const byHex = {};
    for (const [n, hex] of Object.entries(paletteHex)) { const v = mkVar(n, "COLOR", pal); v.setValueForMode(pal.modes[0].modeId, hexRgba(hex)); byHex[hex] = byHex[hex] || v; }
    for (const [name, values, market] of [["Theme / Light", LIGHT, [0x059669, 0xe11d48]], ["Theme / Dark", DARK, [0x34d399, 0xfb7185]]]) {
      const col = mkCol(name); const m = col.modes[0].modeId;
      for (const [n, val] of Object.entries({ ...values, ...EXTRA, "market/up": market[0], "market/down": market[1] })) {
        const v = mkVar(n, "COLOR", col);
        if (Array.isArray(val)) v.setValueForMode(m, hexRgba(val[0], val[1]));
        else if (byHex[val]) v.setValueForMode(m, { type: "VARIABLE_ALIAS", id: byHex[val].id });
        else v.setValueForMode(m, hexRgba(val));
      }
      for (const t of TINTS) mkVar(t, "COLOR", col).setValueForMode(m, hexRgba(0x123456, 0.5));
      if (name === "Theme / Light") { LEGACY = mkVar("legacy", "COLOR", col); LEGACY.setValueForMode(m, hexRgba(0x777777)); }
    }
    const rad = mkCol("Radius");
    for (const [n, px] of Object.entries({ radius: 10, "radius-card": 14, "radius-md": 8, "radius-sm": 6, "radius-full": 9999, "radius-2xl": 18, "radius-3xl": 22, "radius-4xl": 26, "radius-weird": 3 }))
      mkVar(n, "FLOAT", rad).setValueForMode(rad.modes[0].modeId, px);
    const sp = mkCol("Spacing");
    mkVar("spacing/4", "FLOAT", sp).setValueForMode(sp.modes[0].modeId, 16);
    mkStyle("text", "Geist", "Regular");
    mkStyle("mono", "Geist Mono", "Regular");
    mkStyle("heading", "Geist", "SemiBold");
    // The real file groups its styles: text/… and mono/… belong to "text" and "mono".
    mkStyle("text/large", "Geist", "Medium");
    mkStyle("mono/code", "Geist Mono", "Regular");
  } else {
    // Some other file: its own collection and style, which must stay as they are.
    const brand = mkCol("Brand");
    mkVar("brand/primary", "COLOR", brand).setValueForMode(brand.modes[0].modeId, hexRgba(0xff0000));
    mkStyle("Body", "Inter", "Regular");
  }
  const counts0 = { ...counters };
  for (const k of Object.keys(counters)) counters[k] = 0;

  const posts = [];
  const waiters = [];
  const handlers = {};
  let notice = "";
  const noNodes = (what) => () => fail(`the plugin created a ${what} node`);
  const figma = {
    mixed: MIXED,
    root: doc,
    currentPage: pages[0],
    showUI(html, opts) { if (html !== uiHtml) fail("showUI without __html__"); if (!opts || opts.width !== 320) fail(`showUI width ${opts && opts.width}`); },
    ui: {
      onmessage: null,
      postMessage(m) {
        const copy = structuredClone(m); // throws, as Figma does, on what can't be cloned
        posts.push(copy);
        for (const w of [...waiters]) if (w.test(copy)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(copy); }
      },
    },
    variables: {
      getLocalVariableCollectionsAsync: async () => [...collections],
      getVariableByIdAsync: async (id) => vars[id] || null,
      getVariableById: () => fail("sync getVariableById"),
      getLocalVariableCollections: () => fail("sync getLocalVariableCollections"),
      getLocalVariables: () => fail("sync getLocalVariables"),
      getLocalVariablesAsync: async () => Object.values(vars),
      createVariableCollection: (name) => { counters.createCollection++; return mkCol(name); },
      createVariable: (name, col, type) => {
        if (!collections.includes(col)) fail("createVariable: pass the collection object");
        if (!["COLOR", "FLOAT"].includes(type)) fail(`createVariable type ${type}`);
        counters.createVariable++;
        return mkVar(name, type, col);
      },
      createVariableAlias: (v) => { if (!v || !vars[v.id]) fail("createVariableAlias"); return { type: "VARIABLE_ALIAS", id: v.id }; },
      setBoundVariableForPaint: (p, field, v) => {
        if (field !== "color" || !v || !vars[v.id]) fail("setBoundVariableForPaint");
        if (p.type !== "SOLID") fail("setBoundVariableForPaint on a non-solid paint");
        const { opacity: _dropped, ...rest } = p; // a bound paint ignores its opacity
        return deep({ ...rest, boundVariables: { ...(p.boundVariables || {}), color: { type: "VARIABLE_ALIAS", id: v.id } } });
      },
      setBoundVariableForEffect: (e, field, v) => {
        if (field !== "color" || !v || !vars[v.id]) fail("setBoundVariableForEffect");
        if (!["DROP_SHADOW", "INNER_SHADOW"].includes(e.type)) fail(`setBoundVariableForEffect on ${e.type}`);
        return deep({ ...e, boundVariables: { ...(e.boundVariables || {}), color: { type: "VARIABLE_ALIAS", id: v.id } } });
      },
    },
    getLocalTextStylesAsync: async () => [...styles],
    getLocalTextStyles: () => fail("sync getLocalTextStyles"),
    getNodeById: () => fail("sync getNodeById"),
    createTextStyle: () => { counters.createStyle++; return mkStyle("Text style", "Inter", "Regular"); },
    listAvailableFontsAsync: async () => fonts.map(([family, style]) => ({ fontName: { family, style } })),
    loadFontAsync: async (f) => {
      if (!available.has(`${f.family}/${f.style}`)) throw new Error(`The font "${f.family} ${f.style}" could not be loaded`);
      loaded.add(`${f.family}/${f.style}`);
    },
    createFrame: noNodes("frame"), createRectangle: noNodes("rectangle"), createText: noNodes("text"), createComponent: noNodes("component"),
    createPage: noNodes("page"), createEllipse: noNodes("ellipse"), createVector: noNodes("vector"),
    setCurrentPageAsync: async (p) => { figma.currentPage = p; },
    viewport: { scrollAndZoomIntoView: (nodes) => { zoomed.push(...nodes); } },
    on: (ev, fn) => { (handlers[ev] = handlers[ev] || []).push(fn); },
    notify: (m) => { notice = m; },
    closePlugin: () => {},
  };

  vm.runInNewContext(code, { figma, __html__: uiHtml, console, structuredClone, setTimeout });

  let reqId = 1000;
  const waitFor = (test, what) => new Promise((resolve, reject) => {
    const hit = posts.find(test);
    if (hit) return resolve(hit);
    const w = { test, resolve };
    waiters.push(w);
    setTimeout(() => { if (waiters.includes(w)) reject(new Error(`timed out waiting for ${what}`)); }, 5000);
  });
  const send = async (msg) => {
    const id = ++reqId;
    figma.ui.onmessage({ ...msg, id });
    return waitFor((m) => m.id === id, `a reply to ${msg.type}`);
  };
  return { figma, vars, collections, styles, counters, counts0, posts, send, waitFor, Node, Text, pages, doc, LEGACY, MIXED, loaded, zoomed, notice: () => notice };
}

// ---------------------------------------------------------------------------------------------
// Reading the result back.
const colNamed = (w, n) => w.collections.find((c) => c.name === n);
const varsOf = (w, n) => Object.fromEntries((colNamed(w, n)?.variableIds || []).map((id) => [w.vars[id].name, w.vars[id]]));
const valueOf = (w, v) => Object.values(v.values)[0];
/** A colour variable's value, aliases followed; and the Palette name if it is an alias. */
function resolved(w, v) {
  let val = valueOf(w, v), alias = null;
  for (let i = 0; val && val.type === "VARIABLE_ALIAS" && i < 8; i++) {
    const t = w.vars[val.id];
    if (!alias) alias = { name: t.name, inPalette: colNamed(w, "Palette").variableIds.includes(t.id) };
    val = valueOf(w, t);
  }
  return { rgba: val, alias };
}
const near = (a, b, eps) => Math.abs(a - b) <= eps;

/** Every theme colour and chart colour in both collections equals create.ts for `config`. */
function checkTheme(w, config, tag) {
  let n = 0;
  for (const [colName, dark] of [["Theme / Light", false], ["Theme / Dark", true]]) {
    const vs = varsOf(w, colName);
    const want = create.tokens(config, dark);
    const chart = create.chart(config, dark);
    const expected = [...create.tokenNames.map((t) => [t, want[t]]), ...chart.map((hsl, i) => [`chart/${i + 1}`, hsl])];
    for (const [name, hsla] of expected) {
      const v = vs[name];
      if (!check(v, `${tag} ${colName} has no ${name}`)) continue;
      const { rgba, alias } = resolved(w, v);
      const rgb = hslToRgb(hsla);
      const a = hsla[3] ?? 1;
      if (alias) {
        // A palette alias: the palette colour is /create's colour to the 8-bit step.
        check(alias.inPalette, `${tag} ${colName}/${name} aliases ${alias.name}, outside Palette`);
        check(a === 1, `${tag} ${colName}/${name} is translucent (${a}) but aliased`);
        check(["r", "g", "b"].every((k, i) => near(rgba[k] * 255, rgb[i] * 255, 1.0001)), `${tag} ${colName}/${name} → ${alias.name} is ${JSON.stringify(rgba)}, /create has ${rgb}`);
      } else {
        check(["r", "g", "b"].every((k, i) => near(rgba[k], rgb[i], 1e-6)) && near(rgba.a, a, 1e-9), `${tag} ${colName}/${name} is ${JSON.stringify(rgba)}, /create has ${rgb} a ${a}`);
      }
      n++;
    }
    // Tints follow their token.
    for (const [name, v] of Object.entries(vs)) {
      const m = name.match(/^tint\/(.+)\/([\d_]+)$/);
      if (!m || !vs[m[1]]) continue;
      const base = resolved(w, vs[m[1]]).rgba;
      const t = valueOf(w, v);
      const pct = Number(m[2].replace("_", ".")) / 100;
      check(["r", "g", "b"].every((k) => near(t[k], base[k], 1e-9)) && near(t.a, (base.a ?? 1) * pct, 1e-9), `${tag} ${colName}/${name} is ${JSON.stringify(t)}, its token ${m[1]} is ${JSON.stringify(base)} at ${pct}`);
    }
  }
  return n;
}

const RADIUS_MULT = { "radius-sm": 0.6, "radius-md": 0.8, radius: 1, "radius-card": 1.4, "radius-xl": 1.4, "radius-2xl": 1.8, "radius-3xl": 2.2, "radius-4xl": 2.6 };
function checkRadius(w, config, tag, extra = {}) {
  const px = create.radiusPx(config);
  for (const [name, v] of Object.entries(varsOf(w, "Radius"))) {
    const got = valueOf(w, v);
    const want = name in extra ? extra[name] : Math.round(px * RADIUS_MULT[name] * 100) / 100;
    check(got === want, `${tag} Radius/${name} is ${got}, want ${want} (radius ${px}px)`);
  }
}

const styleNamed = (w, n) => w.styles.find((s) => s.name === n);
const snapshotVars = (w) => JSON.stringify(Object.values(w.vars).map((v) => [v.name, v.values]));

// ---------------------------------------------------------------------------------------------
// 0. Static: manifest, sync APIs, the panel's copy of settings.js.
check(JSON.stringify(manifest.editorType) === '["figma"]', `manifest editorType ${manifest.editorType}`);
check(manifest.documentAccess === "dynamic-page", "manifest documentAccess");
check(JSON.stringify(manifest.networkAccess) === '{"allowedDomains":["none"]}', "manifest networkAccess");
check(manifest.ui === "ui.html" && manifest.main === "code.js", "manifest main/ui");
for (const sync of ["getVariableById(", "getLocalVariableCollections(", "getLocalVariables(", "getLocalTextStyles(", "getNodeById(", "currentPage = "])
  check(!code.includes(sync), `code.js uses ${sync}`);
check(uiHtml.includes(settingsSrc), "ui.html doesn't hold src/settings.js as it is; run build.mjs");

// ---------------------------------------------------------------------------------------------
// 1. A hyuskui file.
{
  const w = simulate();
  const init = await w.waitFor((m) => m.type === "init", "init");
  check(init.status.hyuskui && !init.status.missing.length, `init status ${JSON.stringify(init.status)}`);
  check(init.fonts.every((f) => f.available === !["Outfit"].includes(f.family)), `font availability ${JSON.stringify(init.fonts.map((f) => [f.family, f.available]))}`);
  check(init.saved === null, "fresh file has saved settings");

  const varCount = w.collections.map((c) => `${c.name}:${c.variableIds.length}`).join("|");
  const preset = { base: "stone", theme: "blue", chart: "emerald", radius: "large", font: "inter" };
  const r1 = await w.send({ type: "apply", config: preset });
  check(r1.type === "applied", `apply: ${JSON.stringify(r1).slice(0, 300)}`);
  const n = checkTheme(w, preset, "[stone/blue]");
  checkRadius(w, preset, "[stone/blue]", { "radius-full": 9999, "radius-weird": 3 });
  check(r1.report.radius.unknown.join() === "radius-weird", `unknown radius names: ${r1.report.radius.unknown}`);
  check(styleNamed(w, "text").fontName.family === "Inter" && styleNamed(w, "text").fontName.style === "Regular", `text style ${JSON.stringify(styleNamed(w, "text").fontName)}`);
  check(styleNamed(w, "mono").fontName.family === "Geist Mono", "mono style changed for a sans font");
  check(styleNamed(w, "heading").fontName.family === "Geist", "an unrelated text style changed");
  check(styleNamed(w, "text/large").fontName.family === "Inter" && styleNamed(w, "text/large").fontName.style === "Medium", `grouped text style ${JSON.stringify(styleNamed(w, "text/large").fontName)}`);
  check(styleNamed(w, "mono/code").fontName.family === "Geist Mono", "grouped mono style changed for a sans font");
  check(!/undefined/.test(r1.report.summary), `summary says undefined: ${r1.report.summary}`);
  check(w.counters.createVariable === 0 && w.counters.createCollection === 0 && w.counters.createStyle === 0, `apply created things in a complete file: ${JSON.stringify(w.counters)}`);
  check(w.collections.map((c) => `${c.name}:${c.variableIds.length}`).join("|") === varCount, "variable counts changed");
  check(valueOf(w, varsOf(w, "Spacing")["spacing/4"]) === 16, "Spacing was touched");
  check(JSON.parse(w.doc.getPluginData("config")).base === "stone", "applied settings not saved on the document");
  const aliasCount = Object.values(varsOf(w, "Theme / Light")).filter((v) => valueOf(w, v).type === "VARIABLE_ALIAS").length;
  check(aliasCount >= 17, `only ${aliasCount} light colours alias the palette`);
  check(resolved(w, varsOf(w, "Theme / Light").primary).alias?.name.startsWith("blue/"), `stone/blue primary aliases ${resolved(w, varsOf(w, "Theme / Light").primary).alias?.name}`);
  check(resolved(w, varsOf(w, "Theme / Light").border).alias?.name.startsWith("stone/"), `stone border aliases ${resolved(w, varsOf(w, "Theme / Light").border).alias?.name}`);
  check(valueOf(w, varsOf(w, "Theme / Dark").border).type !== "VARIABLE_ALIAS", "translucent dark border was aliased");
  check(w.figma.currentPage.name === "Create" && w.zoomed.at(-1)?.name === "Create / Dashboard", `apply didn't open the Create page: on "${w.figma.currentPage.name}", zoomed to ${w.zoomed.map((z) => z.name)}`);
  check(w.notice().includes("Create page"), `apply notice: ${w.notice()}`);
  await w.figma.setCurrentPageAsync(w.doc.children[0]);
  console.log(`[hyuskui file] stone/blue/emerald/large/inter: ${n} colours match create.ts; ${r1.report.summary}`);

  // Idempotent: the same settings again change nothing.
  const before = snapshotVars(w);
  for (const k of Object.keys(w.counters)) w.counters[k] = 0;
  const r2 = await w.send({ type: "apply", config: preset });
  check(r2.type === "applied" && r2.report.summary.startsWith("Nothing changed"), `second apply: ${r2.report && r2.report.summary}`);
  check(w.counters.setValue === 0 && w.counters.createVariable === 0, `second apply wrote ${w.counters.setValue} values, created ${w.counters.createVariable}`);
  check(snapshotVars(w) === before, "second apply changed a variable");
  console.log(`[hyuskui file] second apply: ${r2.report.summary}`);

  // Custom colors from the picker: any "#rrggbb" for Base color, Theme and Chart color.
  {
    const hexOf = (c) => "#" + [c.r, c.g, c.b].map((x) => Math.round(x * 255).toString(16).padStart(2, "0")).join("");
    const col = (mode, n) => resolved(w, varsOf(w, `Theme / ${mode}`)[n]).rgba;
    const S = vm.runInNewContext(settingsSrc + "; ({ sanitizeConfig })");
    const d = { ...create, fonts: create.fonts };
    check(S.sanitizeConfig(d, { base: "#6B5B95", theme: "#E11D48", chart: "#10b981" }).base === "#6b5b95", "sanitize drops a custom base");
    check(S.sanitizeConfig(d, { base: "#zzz", theme: "red" }).base === create.defaultConfig.base, "sanitize kept a bad hex");
    const custom = { base: "#6b5b95", theme: "#e11d48", chart: "#10b981", radius: "default", font: "inter" };
    const rc = await w.send({ type: "apply", config: custom });
    check(rc.type === "applied" && rc.report.config.base === "#6b5b95", `custom apply: ${JSON.stringify(rc).slice(0, 300)}`);
    check(hexOf(col("Light", "primary")) === "#e11d48" && hexOf(col("Dark", "primary")) === "#e11d48", `custom theme isn't primary: ${hexOf(col("Light", "primary"))}`);
    check(hexOf(col("Light", "background")) === "#ffffff", `custom base light background ${hexOf(col("Light", "background"))}`);
    const muted = col("Light", "muted"), darkBg = col("Dark", "background");
    check(muted.b > muted.g && Math.abs(muted.r - muted.g) < 0.2, `custom base muted isn't a violet-gray: ${hexOf(muted)}`);
    check(darkBg.r + darkBg.g + darkBg.b < 0.3 && darkBg.b > darkBg.g, `custom base dark background isn't a dark violet-gray: ${hexOf(darkBg)}`);
    const charts = [1, 2, 3, 4, 5].map((i) => col("Light", `chart/${i}`));
    check(charts.every((c) => c.g > c.r && c.g > c.b) && new Set(charts.map(hexOf)).size === 5, `custom chart isn't five greens: ${charts.map(hexOf)}`);
    const tintFg = resolved(w, varsOf(w, "Theme / Light")["tint/primary/5"]).rgba;
    check(hexOf(tintFg) === "#e11d48" && Math.abs(tintFg.a - 0.05) < 1e-6, `tint/primary/5 doesn't follow the custom primary: ${hexOf(tintFg)} @ ${tintFg.a}`);
    const again = await w.send({ type: "apply", config: custom });
    check(again.report.summary.startsWith("Nothing changed"), `second custom apply: ${again.report.summary}`);
    // A preset base keeps its own tokens; only primary, its text and the ring take the custom theme.
    const mixed = await w.send({ type: "apply", config: { ...custom, base: "stone", chart: "default" } });
    check(mixed.type === "applied" && hexOf(col("Light", "primary")) === "#e11d48", "stone + custom theme: primary");
    check(resolved(w, varsOf(w, "Theme / Light").border).alias?.name === "stone/200", `stone + custom theme: border ${resolved(w, varsOf(w, "Theme / Light").border).alias?.name}`);
    check(hexOf(col("Light", "primary_foreground")) === "#ffffff", `stone + custom rose: primary text ${hexOf(col("Light", "primary_foreground"))}`);
    // A near-black theme color stays exact in light mode and moves to a lighter shade in dark mode.
    await w.send({ type: "apply", config: { base: "#f7dc03", theme: "#14190c", chart: "green", radius: "default", font: "inter" } });
    const lum = (c) => [c.r, c.g, c.b].map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)).reduce((s, x, i) => s + x * [0.2126, 0.7152, 0.0722][i], 0);
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    check(hexOf(col("Light", "primary")) === "#14190c", `near-black theme isn't exact in light: ${hexOf(col("Light", "primary"))}`);
    check(ratio(col("Dark", "primary"), col("Dark", "card")) >= 3, `dark primary ${hexOf(col("Dark", "primary"))} on card ${hexOf(col("Dark", "card"))} is under 3:1`);
    check(ratio(col("Dark", "primary"), col("Dark", "primary_foreground")) >= 4.5, `dark primary text unreadable: ${hexOf(col("Dark", "primary_foreground"))} on ${hexOf(col("Dark", "primary"))}`);
    console.log(`[custom colors] #14190c theme: light primary ${hexOf(col("Light", "primary"))}, dark primary ${hexOf(col("Dark", "primary"))} on ${hexOf(col("Dark", "card"))}`);
    console.log(`[custom colors] base #6b5b95 → muted ${hexOf(muted)}, dark bg ${hexOf(darkBg)}; theme #e11d48 = primary; chart #10b981 → ${charts.map(hexOf).join(" ")}`);
    await w.send({ type: "apply", config: preset });
  }

  // Every base × theme, with every chart colour and radius along the way.
  let combos = 0, colours = 0;
  const charts = create.chartColors;
  for (const base of create.baseColors) for (const theme of ["base", ...create.accentColors]) {
    const config = { base, theme, chart: charts[combos % charts.length], radius: create.radii[combos % create.radii.length].value, font: "geist" };
    const r = await w.send({ type: "apply", config });
    if (!check(r.type === "applied", `${base}/${theme}: ${r.message}`)) continue;
    colours += checkTheme(w, config, `[${base}/${theme}/${config.chart}]`);
    checkRadius(w, config, `[${base}/${theme}]`, { "radius-full": 9999, "radius-weird": 3 });
    combos++;
  }
  console.log(`[hyuskui file] ${combos} base × theme combinations, ${colours} colours, all equal to create.ts`);

  // The default, then a mono font: both styles take it; back to Geist puts mono back.
  const def = await w.send({ type: "apply", config: create.defaultConfig });
  checkTheme(w, create.defaultConfig, "[default]");
  check(resolved(w, varsOf(w, "Theme / Light").background).alias?.name === "white", "default background isn't white");
  check(def.report.config.font === "geist" && styleNamed(w, "text").fontName.family === "Geist", "default font");
  await w.send({ type: "apply", config: { ...create.defaultConfig, font: "jetbrains-mono" } });
  check(styleNamed(w, "text").fontName.family === "JetBrains Mono" && styleNamed(w, "mono").fontName.family === "JetBrains Mono", "a mono font should set both styles");
  await w.send({ type: "apply", config: create.defaultConfig });
  check(styleNamed(w, "mono").fontName.family === "Geist Mono", "mono should return to Geist Mono");
  // A font Figma can't load (Outfit isn't installed here) falls back to Geist and says so.
  const outfit = await w.send({ type: "apply", config: { ...create.defaultConfig, font: "outfit" } });
  check(styleNamed(w, "text").fontName.family === "Geist" && /Outfit isn't available/.test(outfit.report.summary), `Outfit fallback: ${outfit.report.summary}`);
  // Bad input falls back to the default, as on /create.
  const bad = await w.send({ type: "apply", config: { base: "pink", theme: 3, radius: "huge" } });
  check(bad.report.config.base === "neutral" && bad.report.config.radius === "default", `bad settings: ${JSON.stringify(bad.report.config)}`);
  check(w.counters.nodesCreated === 0, "nodes created");
}

// ---------------------------------------------------------------------------------------------
// 2. Light / Dark.
{
  const w = simulate();
  await w.waitFor((m) => m.type === "init", "init");
  const L = varsOf(w, "Theme / Light"), D = varsOf(w, "Theme / Dark"), P = varsOf(w, "Palette");
  const solid = (v, extra = {}) => ({ type: "SOLID", color: { r: 0, g: 0, b: 0 }, ...extra, ...(v ? { boundVariables: { color: { type: "VARIABLE_ALIAS", id: v.id } } } : {}) });
  const shadow = (v) => ({ type: "DROP_SHADOW", color: { r: 0, g: 0, b: 0, a: 0.1 }, offset: { x: 0, y: 1 }, radius: 2, spread: 0, visible: true, blendMode: "NORMAL", ...(v ? { boundVariables: { color: { type: "VARIABLE_ALIAS", id: v.id } } } : {}) });
  const page = w.pages[1];

  const frame = new w.Node("FRAME", "Card");
  frame.fills = [solid(L.background)];
  frame.strokes = [solid(L.border)];
  frame.effects = [shadow(L["tint/foreground/4_5"]), shadow(null), { type: "LAYER_BLUR", radius: 4, visible: true }];
  const rect = new w.Node("RECTANGLE", "Swatch");
  rect.fills = [solid(null, { color: { r: 1, g: 0, b: 0 } }), solid(P["blue/500"]), solid(w.LEGACY)];
  const grad = new w.Node("RECTANGLE", "Gradient");
  grad.fills = [{ type: "GRADIENT_LINEAR", gradientTransform: [[1, 0, 0], [0, 1, 0]], gradientStops: [
    { position: 0, color: { r: 0, g: 0, b: 0, a: 1 }, boundVariables: { color: { type: "VARIABLE_ALIAS", id: L.primary.id } } },
    { position: 1, color: { r: 1, g: 1, b: 1, a: 1 } }] }];
  const text = new w.Text("Mixed", [
    { start: 0, end: 5, fills: [solid(L.foreground)], font: { family: "Geist", style: "Regular" } },
    { start: 5, end: 9, fills: [solid(L.primary)], font: { family: "Geist", style: "Medium" } }]);
  const text2 = new w.Text("Plain", [{ start: 0, end: 4, fills: [solid(L.muted_foreground)], font: { family: "Geist", style: "Bold" } }]);
  const main = new w.Node("COMPONENT", "Badge");
  main.fills = [solid(L.card)];
  const mainKid = new w.Node("RECTANGLE", "Badge bg");
  mainKid.fills = [solid(L.secondary)];
  main.appendChild(mainKid);
  const inst = new w.Node("INSTANCE", "Badge instance");
  inst.mainComponent = main;
  const instKid = new w.Node("RECTANGLE", "Badge bg");
  instKid._inInstance = true;
  instKid.fills = [solid(L.secondary)];
  instKid._override = [];
  inst.appendChild(instKid);
  for (const k of [rect, grad, text, text2, main, inst]) frame.appendChild(k);
  page.appendChild(frame);
  await w.figma.setCurrentPageAsync(page);

  const bindings = (n) => {
    const out = [];
    const walk = (x, path) => {
      const take = (k, list) => { if (Array.isArray(list)) list.forEach((p, i) => {
        if (p.boundVariables?.color) out.push(`${path}.${k}[${i}]=${p.boundVariables.color.id}`);
        (p.gradientStops || []).forEach((s, j) => s.boundVariables?.color && out.push(`${path}.${k}[${i}].stop${j}=${s.boundVariables.color.id}`));
      }); };
      if (x instanceof w.Text) x._segs.forEach((s, i) => take(`seg${i}`, s.fills));
      else take("fills", x._fills);
      take("strokes", x._strokes); take("effects", x._effects);
      (x.children || []).forEach((c, i) => walk(c, `${path}/${i}:${c.name}`));
    };
    walk(n, n.name);
    return out;
  };
  const original = bindings(frame);
  const lightIds = new Set(colNamed(w, "Theme / Light").variableIds), darkIds = new Set(colNamed(w, "Theme / Dark").variableIds);

  page.selection = [frame];
  const dark = await w.send({ type: "mode", to: "dark", scope: "selection" });
  check(dark.type === "mode-done", `to dark: ${dark.message}`);
  const afterDark = bindings(frame);
  // Everything themed is now Theme / Dark, by name; the main component inside the frame isn't.
  const nameOf = (id) => w.vars[id].name;
  for (const [i, b] of afterDark.entries()) {
    const id = b.split("=")[1], was = original[i].split("=")[1];
    const inMain = b.includes(":Badge/") || /\/\d+:Badge\.fills/.test(b);
    if (!lightIds.has(was) || id === w.LEGACY.id || inMain) check(id === was, `to dark changed ${b} (was ${nameOf(was)})`);
    else check(darkIds.has(id) && nameOf(id) === nameOf(was), `to dark: ${b} is ${nameOf(id)}, want Theme / Dark/${nameOf(was)}`);
  }
  check(dark.result.missing.join() === "legacy", `missing names: ${dark.result.missing}`);
  check(dark.result.skippedComponents === 1, `skipped components: ${dark.result.skippedComponents}`);
  check(instKid._override.includes("fills"), "the instance's layer wasn't overridden");
  check(w.loaded.has("Geist/Regular") && w.loaded.has("Geist/Medium") && !w.loaded.has("Geist/Bold"), `fonts loaded for range fills: ${[...w.loaded]}`);
  const shown = await w.waitFor((m) => m.type === "selection" && m.mode === "mixed", "selection mode after dark");
  check(shown.mode === "mixed", "selection should read mixed (legacy and the main component stay light)");
  console.log(`[mode] ${dark.result.summary}`);

  const light = await w.send({ type: "mode", to: "light", scope: "selection" });
  check(light.type === "mode-done", `to light: ${light.message}`);
  check(JSON.stringify(bindings(frame)) === JSON.stringify(original), `light → dark → light changed bindings:\n  ${original.join("\n  ")}\n  vs\n  ${bindings(frame).join("\n  ")}`);
  console.log(`[mode] ${light.result.summary}`);

  // Page scope, and a main component that is selected itself.
  const pageDark = await w.send({ type: "mode", to: "dark", scope: "page" });
  check(pageDark.result.skippedComponents === 1 && nameOf(main.fills[0].boundVariables.color.id) === "card" && lightIds.has(main.fills[0].boundVariables.color.id), "page scope switched a main component");
  page.selection = [main];
  const mainDark = await w.send({ type: "mode", to: "dark", scope: "selection" });
  check(darkIds.has(main.fills[0].boundVariables.color.id) && darkIds.has(mainKid.fills[0].boundVariables.color.id), `a selected main component wasn't switched: ${mainDark.result.summary}`);
  // Two-color text in a font this machine doesn't have: its fills can't change, its stroke still does.
  const odd = new w.Text("Odd font", [
    { start: 0, end: 3, fills: [solid(L.foreground)], font: { family: "Comic Neue", style: "Regular" } },
    { start: 3, end: 6, fills: [solid(L.primary)], font: { family: "Comic Neue", style: "Bold" } }]);
  odd.strokes = [solid(L.border)];
  page.appendChild(odd);
  page.selection = [odd];
  const oddDark = await w.send({ type: "mode", to: "dark", scope: "selection" });
  check(oddDark.type === "mode-done" && oddDark.result.failed === 2 && /Odd font/.test(oddDark.result.summary), `missing font: ${JSON.stringify(oddDark.result)}`);
  check(darkIds.has(odd.strokes[0].boundVariables.color.id), "a text layer with a missing font didn't switch its stroke");
  check(oddDark.result.paints === 1 && lightIds.has(odd._segs[0].fills[0].boundVariables.color.id), `missing font: ${oddDark.result.paints} paints counted, want only the stroke`);
  await w.send({ type: "mode", to: "dark", scope: "selection" });

  page.selection = [];
  const already = await w.send({ type: "mode", to: "dark", scope: "page" });
  check(already.result.paints === 0, `switching a dark page to dark rebound ${already.result.paints} paints`);
  check(w.counters.setValue === 0 && w.counters.createVariable === 0, "mode switching wrote variables");
}

// ---------------------------------------------------------------------------------------------
// 3. Export and Import.
{
  const w = simulate();
  const init = await w.waitFor((m) => m.type === "init", "init");
  // The panel gets its option lists from init; run settings.js on exactly those, as ui.html does.
  const data = { ...init.data, fonts: init.fonts };
  const S = vm.runInNewContext(settingsSrc + "; ({ sanitizeConfig, configToSearch, configToUrl, exportSettings, importSettings })", {});
  const configs = [create.defaultConfig, { base: "slate", theme: "rose", chart: "base", radius: "none", font: "jetbrains-mono" }];
  for (let i = 0; i < 200; i++) configs.push(create.shuffle());
  for (const c of configs) {
    const json = S.exportSettings(data, c);
    const back = S.importSettings(data, json);
    check(JSON.stringify(back.config) === JSON.stringify(c) && back.source === "json" && !back.ignored.length, `export → import: ${JSON.stringify(c)} came back ${JSON.stringify(back)}`);
    // The link Export makes is the one /create makes, and /create reads it back.
    const url = S.configToUrl(data, c);
    check(url === `https://ui.hyuskui.com/create${create.toSearch(c)}`, `link ${url} isn't /create's ${create.toSearch(c)}`);
    check(JSON.stringify(create.fromSearch(new URLSearchParams(url.split("?")[1] || ""))) === JSON.stringify(c), `/create doesn't read ${url} back`);
    check(JSON.stringify(S.importSettings(data, url).config) === JSON.stringify(c), `import of ${url}`);
    check(JSON.stringify(S.importSettings(data, JSON.parse(json).url).config) === JSON.stringify(c), "import of the exported url");
  }
  // A link copied from /create (with or without the site), and a bare query.
  check(S.importSettings(data, "ui.hyuskui.com/create?base=zinc&theme=violet#x").config.theme === "violet", "link without https");
  check(S.importSettings(data, "?radius=large").config.radius === "large", "bare query");
  // Values /create doesn't offer fall back to the default and are named.
  const odd = S.importSettings(data, '{"base":"pink","radius":"large","font":"comic-sans"}');
  check(odd.config.base === "neutral" && odd.config.radius === "large" && odd.ignored.join() === "base,font", `odd import ${JSON.stringify(odd)}`);
  for (const junk of ["", "hello", "{not json"]) {
    let threw = false;
    try { S.importSettings(data, junk); } catch (e) { threw = true; }
    check(threw, `import of ${JSON.stringify(junk)} should fail`);
  }
  // Imported settings apply to the same values as the original.
  const c = configs[1];
  const r = await w.send({ type: "apply", config: S.importSettings(data, S.exportSettings(data, c)).config });
  check(r.type === "applied", "apply of imported settings");
  checkTheme(w, c, "[imported]");
  console.log(`[settings] ${configs.length} configurations: export → import, and /create links both ways`);
}

// ---------------------------------------------------------------------------------------------
// 3b. The font on figma-sync's text layers, and /create's Default chart colors on a figma-sync file.
{
  // Figtree here has only Regular and Bold, so Medium and SemiBold map to the nearest weight.
  const fonts = FONTS_ALL.filter(([f, s]) => f !== "Figtree" || s === "Regular" || s === "Bold");
  const w = simulate({ fonts });
  await w.waitFor((m) => m.type === "init", "init");
  const chartBefore = JSON.stringify(["1", "2", "3", "4", "5"].flatMap((i) => ["Theme / Light", "Theme / Dark"].map((c) => varsOf(w, c)[`chart/${i}`].values)));
  const def = await w.send({ type: "apply", config: create.defaultConfig });
  check(def.type === "applied", "default apply");
  const chartAfter = JSON.stringify(["1", "2", "3", "4", "5"].flatMap((i) => ["Theme / Light", "Theme / Dark"].map((c) => varsOf(w, c)[`chart/${i}`].values)));
  check(chartAfter === chartBefore, `Default changed figma-sync's chart/1-5:\n  ${chartBefore}\n  ${chartAfter}`);
  check(def.report.themes["Theme / Light"].changed === 0 && def.report.themes["Theme / Dark"].changed === 0, `Default changed theme colours on a figma-sync file: ${def.report.summary}`);

  const seg = (start, end, family, style, styleId) => ({ start, end, fills: [], font: { family, style }, styleId });
  // On a page that isn't open, so it must be loaded first.
  const page = w.pages[1];
  const body = new w.Text("Body", [seg(0, 8, "Geist", "Medium")]);
  const mono = new w.Text("Code", [seg(0, 6, "Geist Mono", "Regular")]);
  const mixed = new w.Text("Mixed", [seg(0, 5, "Geist", "Regular"), seg(5, 9, "Geist", "SemiBold"), seg(9, 12, "Geist Mono", "Regular")]);
  const other = new w.Text("Brand", [seg(0, 4, "DM Sans", "Bold")]);
  const styled = new w.Text("Styled", [seg(0, 4, "Geist", "Regular", "S:text")]);
  const inst = new w.Node("INSTANCE", "Button");
  const label = new w.Text("Label", [seg(0, 6, "Geist", "Bold")]);
  inst.appendChild(label);
  for (const n of [body, mono, mixed, other, styled, inst]) page.appendChild(n);
  const fontsOf = (t) => t._segs.map((s) => `${s.font.family} ${s.font.style}`).join(" | ");
  const snap = () => [body, mono, mixed, other, styled, label].map(fontsOf).join(" / ");
  const original = snap();

  const r1 = await w.send({ type: "apply", config: { ...create.defaultConfig, font: "figtree" } });
  check(r1.type === "applied", `figtree apply: ${r1.message}`);
  check(fontsOf(body) === "Figtree Regular", `body text: ${fontsOf(body)}`);
  check(fontsOf(mixed) === "Figtree Regular | Figtree Bold | Geist Mono Regular", `mixed text: ${fontsOf(mixed)}`);
  check(fontsOf(label) === "Figtree Bold", `instance text: ${fontsOf(label)}`);
  check(fontsOf(mono) === "Geist Mono Regular" && fontsOf(other) === "DM Sans Bold" && fontsOf(styled) === "Geist Regular", `untouched text changed: ${snap()}`);
  check(/text layers: 3 → Figtree/.test(r1.report.summary), `summary: ${r1.report.summary}`);
  console.log(`[text layers] Figtree: ${r1.report.summary}`);

  for (const k of Object.keys(w.counters)) w.counters[k] = 0;
  const r2 = await w.send({ type: "apply", config: { ...create.defaultConfig, font: "figtree" } });
  check(w.counters.fontSets === 0 && r2.report.summary.startsWith("Nothing changed") && snap() !== original, `second Figtree apply: ${w.counters.fontSets} font sets / ${r2.report.summary}`);

  // Inter, then back to Geist: the exact Geist weights return (Medium, SemiBold), not the nearest.
  await w.send({ type: "apply", config: { ...create.defaultConfig, font: "inter" } });
  check(fontsOf(body) === "Inter Regular" && fontsOf(mixed).startsWith("Inter Regular | Inter Bold"), `Figtree → Inter: ${snap()}`);
  const back = await w.send({ type: "apply", config: create.defaultConfig });
  check(snap() === original, `back to Geist:\n  ${original}\n  ${snap()}`);
  check(styleNamed(w, "text").fontName.family === "Geist", "text style not back on Geist");
  console.log(`[text layers] back to Geist: ${back.report.summary}`);
  for (const k of Object.keys(w.counters)) w.counters[k] = 0;
  const again = await w.send({ type: "apply", config: create.defaultConfig });
  check(w.counters.fontSets === 0 && w.counters.textScans === 0 && again.report.summary.startsWith("Nothing changed"), `Geist again: ${again.report.summary} / ${JSON.stringify(w.counters)}`);

  // A mono body font goes onto body text and comes back off it; Geist Mono text never moves.
  await w.send({ type: "apply", config: { ...create.defaultConfig, font: "jetbrains-mono" } });
  check(fontsOf(body) === "JetBrains Mono Medium" || fontsOf(body) === "JetBrains Mono Regular", `mono body: ${fontsOf(body)}`);
  check(fontsOf(mono) === "Geist Mono Regular", `Geist Mono moved: ${fontsOf(mono)}`);
  await w.send({ type: "apply", config: create.defaultConfig });
  check(snap() === original, `JetBrains Mono → Geist:\n  ${original}\n  ${snap()}`);
}

// ---------------------------------------------------------------------------------------------
// 4. A file that isn't a hyuskui file (and has no Geist).
{
  const w = simulate({ hyuskui: false, fonts: FONTS_NO_GEIST });
  const init = await w.waitFor((m) => m.type === "init", "init");
  check(!init.status.hyuskui && init.status.missing.join() === "Palette,Theme / Light,Theme / Dark,Radius", `status ${JSON.stringify(init.status)}`);
  check(init.status.styles.join() === "text,mono", `missing styles ${init.status.styles}`);
  const before = snapshotVars(w);
  const r = await w.send({ type: "apply", config: create.defaultConfig });
  check(r.type === "error" && r.needsSetup && /isn't a hyuskui design file/.test(r.message), `apply on another file: ${JSON.stringify(r).slice(0, 200)}`);
  check(snapshotVars(w) === before && w.counters.createCollection === 0 && w.counters.setValue === 0, "apply changed a file that isn't a hyuskui file");

  const config = { base: "olive", theme: "amber", chart: "base", radius: "small", font: "geist" };
  const s = await w.send({ type: "setup", config });
  check(s.type === "setup-done", `setup: ${s.message}`);
  check(s.created.join() === 'Palette,Theme / Light,Theme / Dark,Radius,text style "text",text style "mono"', `setup created ${s.created}`);
  check(s.status.hyuskui && !s.status.missing.length, `status after setup ${JSON.stringify(s.status)}`);
  check(colNamed(w, "Palette").variableIds.length === Object.keys(paletteHex).length, "Palette size");
  checkTheme(w, config, "[set up]");
  checkRadius(w, config, "[set up]");
  // No Geist here: "text" is Inter, "mono" Roboto Mono, and the summary says so.
  check(styleNamed(w, "text").fontName.family === "Inter" && /Geist isn't available/.test(s.report.summary), `text style without Geist: ${JSON.stringify(styleNamed(w, "text").fontName)} / ${s.report.summary}`);
  check(styleNamed(w, "Body").fontName.family === "Inter" && valueOf(w, varsOf(w, "Brand")["brand/primary"]).r === 1, "the file's own style or variable changed");
  const counts = w.collections.map((c) => `${c.name}:${c.variableIds.length}`).join("|");
  for (const k of Object.keys(w.counters)) w.counters[k] = 0;
  const s2 = await w.send({ type: "setup", config });
  check(!s2.created.length && w.counters.createVariable === 0 && w.counters.setValue === 0 && s2.report.summary.startsWith("Nothing changed"), `second setup: ${s2.created} / ${s2.report.summary} / ${JSON.stringify(w.counters)}`);
  check(w.collections.map((c) => `${c.name}:${c.variableIds.length}`).join("|") === counts, "second setup changed variable counts");
  console.log(`[other file] setup: ${s.created.join(", ")}; ${s.report.summary}`);
}

if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n` + problems.slice(0, 40).join("\n"));
  process.exit(1);
}
console.log("ok");
