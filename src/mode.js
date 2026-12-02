// Light / Dark. With one mode per collection there is no mode to switch, so a layer is made dark
// by binding each of its paints to the Theme / Dark variable with the same name as the Theme /
// Light one it uses, and light again the other way. Name for name, so light → dark → light gives
// the same bindings back. Covers fills, strokes, gradient stops, effects, text ranges and layers
// inside instances (as overrides). Main components are left alone unless they are selected,
// because rebinding one turns every instance of it dark.

const MISSING = { missing: true };

/** Both theme collections: id -> name for the source, name -> variable for the target. */
async function themeIndex(to) {
  const cols = await figma.variables.getLocalVariableCollectionsAsync();
  const load = async (name) => {
    const col = cols.find((c) => c.name === name);
    if (!col) return null;
    const vars = [];
    for (const id of col.variableIds) { const v = await figma.variables.getVariableByIdAsync(id); if (v) vars.push(v); }
    return vars;
  };
  const light = await load(LIGHT_COL), dark = await load(DARK_COL);
  if (!light || !dark) return null;
  const [from, target] = to === "dark" ? [light, dark] : [dark, light];
  return {
    fromName: Object.fromEntries(from.map((v) => [v.id, v.name])),
    targetByName: Object.fromEntries(target.map((v) => [v.name, v])),
    lightIds: new Set(light.map((v) => v.id)),
    darkIds: new Set(dark.map((v) => v.id)),
  };
}

function makeContext(index) {
  return {
    index, layers: 0, paints: 0, failed: 0, firstError: null, skippedComponents: 0, missing: new Set(), fonts: new Set(),
    /** The target variable for a bound id, MISSING, or null if the id isn't from the source collection. */
    target(id) {
      const name = index.fromName[id];
      if (name == null) return null;
      const t = index.targetByName[name];
      if (!t) { this.missing.add(name); return MISSING; }
      return t;
    },
  };
}

/** Returns a new paint list, or null if nothing in it was rebound. */
function mapPaints(paints, ctx) {
  let n = 0;
  const out = paints.map((p) => {
    const bound = p.boundVariables && p.boundVariables.color;
    if (p.type === "SOLID" && bound) {
      const t = ctx.target(bound.id);
      if (!t || t === MISSING) return p;
      n++;
      return figma.variables.setBoundVariableForPaint(p, "color", t);
    }
    if (Array.isArray(p.gradientStops) && p.gradientStops.some((s) => s.boundVariables && s.boundVariables.color)) {
      let changed = false;
      const stops = p.gradientStops.map((s) => {
        const b = s.boundVariables && s.boundVariables.color;
        const t = b && ctx.target(b.id);
        if (!t || t === MISSING) return s;
        changed = true; n++;
        return Object.assign({}, s, { boundVariables: Object.assign({}, s.boundVariables, { color: figma.variables.createVariableAlias(t) }) });
      });
      return changed ? Object.assign({}, p, { gradientStops: stops }) : p;
    }
    return p;
  });
  if (!n) return null;
  ctx.paints += n;
  return out;
}

async function loadRangeFonts(node, start, end, ctx) {
  for (const f of node.getRangeAllFontNames(start, end)) {
    const key = `${f.family}/${f.style}`;
    if (ctx.fonts.has(key)) continue;
    await figma.loadFontAsync(f);
    ctx.fonts.add(key);
  }
}

async function rebindNode(node, ctx) {
  let touched = false;
  for (const key of ["fills", "strokes"]) {
    if (!(key in node)) continue;
    const val = node[key];
    if (val === figma.mixed) {
      if (key !== "fills" || node.type !== "TEXT") continue;
      // Text with several fills: one range at a time. setRangeFills needs the range's fonts.
      for (const seg of node.getStyledTextSegments(["fills"])) {
        const mapped = mapPaints(seg.fills, ctx);
        if (!mapped) continue;
        // A font missing from this machine can't load; try the fills anyway, and only a failing
        // setRangeFills counts against the layer (its strokes and effects still switch).
        try { await loadRangeFonts(node, seg.start, seg.end, ctx); } catch (e) { /* setRangeFills decides */ }
        try { node.setRangeFills(seg.start, seg.end, mapped); }
        catch (e) {
          ctx.paints -= mapped.filter((p, i) => p !== seg.fills[i]).length;
          ctx.failed++;
          if (!ctx.firstError) ctx.firstError = `${node.name}: ${e.message}`;
          continue;
        }
        touched = true;
      }
      continue;
    }
    if (!Array.isArray(val) || !val.length) continue;
    const mapped = mapPaints(val, ctx);
    if (mapped) { node[key] = mapped; touched = true; }
  }
  if ("effects" in node && Array.isArray(node.effects) && node.effects.length) {
    let n = 0;
    const effects = node.effects.map((e) => {
      const b = e.boundVariables && e.boundVariables.color;
      const t = b && ctx.target(b.id);
      if (!t || t === MISSING) return e;
      n++;
      return figma.variables.setBoundVariableForEffect(e, "color", t);
    });
    if (n) { node.effects = effects; ctx.paints += n; touched = true; }
  }
  if (touched) ctx.layers++;
}

const isMain = (n) => n.type === "COMPONENT" || n.type === "COMPONENT_SET";

async function walk(node, allowMain, ctx) {
  if (isMain(node) && !allowMain) { ctx.skippedComponents++; return; }
  try { await rebindNode(node, ctx); }
  catch (e) { ctx.failed++; if (!ctx.firstError) ctx.firstError = `${node.name}: ${e.message}`; }
  if ("children" in node) for (const c of node.children) await walk(c, allowMain, ctx);
}

/** Rebinds the selection (or the current page, when nothing is selected or scope is "page") to `to`. */
async function switchMode(to, scope) {
  const index = await themeIndex(to);
  if (!index) return { error: `This file needs "${LIGHT_COL}" and "${DARK_COL}" collections to switch modes.` };
  await figma.currentPage.loadAsync();
  const sel = figma.currentPage.selection;
  const usePage = scope === "page" || !sel.length;
  const ctx = makeContext(index);
  if (usePage) for (const n of figma.currentPage.children) await walk(n, false, ctx);
  else for (const n of sel) await walk(n, isMain(n), ctx);
  const where = usePage ? `page "${figma.currentPage.name}"` : `${sel.length} selected layer${sel.length === 1 ? "" : "s"}`;
  const label = to === "dark" ? "Dark" : "Light";
  let summary = ctx.paints
    ? `${label}: rebound ${ctx.paints} paint${ctx.paints === 1 ? "" : "s"} on ${ctx.layers} layer${ctx.layers === 1 ? "" : "s"} in ${where}.`
    : `${label}: nothing to rebind in ${where}; it's already ${label.toLowerCase()} or unbound.`;
  if (ctx.missing.size) summary += ` No ${to === "dark" ? DARK_COL : LIGHT_COL} variable for ${[...ctx.missing].slice(0, 6).join(", ")}${ctx.missing.size > 6 ? "…" : ""}; kept those.`;
  if (ctx.skippedComponents) summary += ` Skipped ${ctx.skippedComponents} main component${ctx.skippedComponents === 1 ? "" : "s"} (select one to switch it).`;
  if (ctx.failed) summary += ` ${ctx.failed} layer${ctx.failed === 1 ? "" : "s"} failed: ${ctx.firstError}.`;
  return { to, paints: ctx.paints, layers: ctx.layers, missing: [...ctx.missing], skippedComponents: ctx.skippedComponents, failed: ctx.failed, summary };
}

/** Which theme the selection (or page) is bound to: "light", "dark", "mixed" or "none". */
// What the Mode label describes: the panel's Selection / Current page choice.
let SCOPE = "selection";

async function detectMode() {
  const index = await themeIndex("dark");
  if (!index) return { mode: "none", scope: "page" };
  const sel = SCOPE === "selection" ? figma.currentPage.selection : [];
  const roots = sel.length ? sel : figma.currentPage.children;
  let light = 0, dark = 0, seen = 0;
  const count = (id) => { if (index.lightIds.has(id)) light++; else if (index.darkIds.has(id)) dark++; };
  const visit = (n) => {
    if (++seen > 3000) return;
    for (const key of ["fills", "strokes"]) {
      const val = key in n ? n[key] : null;
      if (Array.isArray(val)) for (const p of val) {
        if (p.boundVariables && p.boundVariables.color) count(p.boundVariables.color.id);
        if (Array.isArray(p.gradientStops)) for (const s of p.gradientStops) if (s.boundVariables && s.boundVariables.color) count(s.boundVariables.color.id);
      }
    }
    if ("children" in n) for (const c of n.children) visit(c);
  };
  for (const r of roots) visit(r);
  const mode = light && dark ? "mixed" : light ? "light" : dark ? "dark" : "none";
  return { mode, scope: sel.length ? "selection" : "page", count: sel.length };
}
