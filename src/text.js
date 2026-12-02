// The font on the text figma-sync drew. Its layers set fontName directly rather than using the
// "text" style, so Apply also moves every text layer in the previous body font (Geist, or the font
// applied last) to the new one, page by page. It keeps each range's weight, or the nearest one the
// new family has. Mono text (Geist Mono, or anything not in a body font) and text that uses a text
// style are left alone. Switching back to Geist puts back the exact weights the layer had.

const BODY_KEY = "bodyFont"; // figma.root plugin data: the body family Apply last put on text layers
const ORIGIN_KEY = "hyuskui-create:font"; // a layer's plugin data: its Geist weights, per range
const BASE_FAMILY = "Geist";

// Style names to CSS weights. Figma spells them "SemiBold", "Semi Bold", "Semibold"…
const WEIGHTS = { thin: 100, hairline: 100, extralight: 200, ultralight: 200, light: 300, regular: 400, normal: 400, book: 400,
  medium: 500, semibold: 600, demibold: 600, bold: 700, extrabold: 800, ultrabold: 800, black: 900, heavy: 900 };
function parseStyle(style) {
  const s = style.toLowerCase().replace(/[\s_-]/g, "");
  const italic = s.includes("italic") || s.includes("oblique");
  const w = s.replace(/italic|oblique/g, "");
  return { weight: WEIGHTS[w] ?? (w === "" ? 400 : null), italic };
}

/** The style of `family` closest to `style`: same name, else the nearest weight (italic kept if it can be). */
function nearestStyle(style, styles) {
  if (styles.includes(style)) return style;
  const want = parseStyle(style);
  const target = want.weight ?? 400;
  let best = null, bestScore = Infinity;
  for (const s of styles) {
    const p = parseStyle(s);
    if (p.weight == null) continue;
    // Off by 100 is 100; the wrong slant costs more than any weight. On a tie, lighter below 500
    // and heavier above, as CSS font matching does.
    const d = Math.abs(p.weight - target);
    const tie = (target <= 500 ? p.weight > target : p.weight < target) ? 0.5 : 0;
    const score = d + tie + (p.italic !== want.italic ? 1000 : 0);
    if (score < bestScore) { best = s; bestScore = score; }
  }
  return best || styles[0];
}

/**
 * Moves text layers from the previous body font to `to`. Returns { layers, ranges, failed, styled }.
 * `monoFamilies` are never touched.
 */
async function retypeText(to, list, monoFamilies, onPage) {
  const previous = figma.root.getPluginData(BODY_KEY) || BASE_FAMILY;
  // A mono body font (JetBrains Mono) is only on layers because Apply put it there, so it may go
  // back; Geist Mono and the mono style's family never move.
  const from = new Set([BASE_FAMILY, previous].filter((f) => f !== to && !monoFamilies.has(f)));
  const out = { layers: 0, ranges: 0, failed: 0, styled: 0, firstError: null, from: [...from], to };
  if (!from.size || !list[to]) return out;

  const pages = figma.root.children.filter((p) => p.type === "PAGE");
  for (const [i, page] of pages.entries()) {
    if (onPage) await onPage(i, pages.length);
    await page.loadAsync();
    const jobs = [];
    for (const node of page.findAllWithCriteria({ types: ["TEXT"] })) {
      // A layer in one font that isn't a body font: skip without reading its ranges.
      const whole = node.fontName;
      if (whole !== figma.mixed && !from.has(whole.family)) continue;
      const segs = node.getStyledTextSegments(["fontName", "textStyleId"]);
      const ranges = segs.filter((s) => from.has(s.fontName.family) && !s.textStyleId);
      out.styled += segs.filter((s) => from.has(s.fontName.family) && s.textStyleId).length;
      if (ranges.length) jobs.push({ node, segs, ranges });
    }
    if (!jobs.length) continue;

    // Work out every target font first, then load all of them (and the current ones) at once.
    const need = new Map();
    for (const job of jobs) {
      const origin = readOrigin(job.node);
      job.targets = job.ranges.map((r) => {
        const kept = to === BASE_FAMILY && origin ? originStyle(origin, r.start) : null;
        const style = kept && list[to].includes(kept) ? kept : nearestStyle(r.fontName.style, list[to]);
        const font = { family: to, style };
        need.set(`${to}/${style}`, font);
        need.set(`${r.fontName.family}/${r.fontName.style}`, r.fontName);
        return font;
      });
      job.origin = origin;
    }
    const loaded = new Set();
    await Promise.all([...need].map(([key, font]) => figma.loadFontAsync(font).then(() => loaded.add(key), () => {})));

    for (const job of jobs) {
      const { node, segs, ranges, targets } = job;
      try {
        if (ranges.some((r) => !loaded.has(`${r.fontName.family}/${r.fontName.style}`))) throw new Error("its font isn't installed");
        // Remember the Geist weights the first time a layer leaves Geist; forget them on return.
        if (!job.origin && ranges.some((r) => r.fontName.family === BASE_FAMILY)) saveOrigin(node, segs);
        if (ranges.length === segs.length && targets.every((t) => t.style === targets[0].style)) node.fontName = targets[0];
        else ranges.forEach((r, k) => node.setRangeFontName(r.start, r.end, targets[k]));
        if (to === BASE_FAMILY && job.origin) clearOrigin(node);
        out.layers++;
        out.ranges += ranges.length;
      } catch (e) {
        out.failed++;
        if (!out.firstError) out.firstError = `${node.name}: ${e.message}`;
      }
    }
  }
  figma.root.setPluginData(BODY_KEY, to);
  return out;
}

function readOrigin(node) {
  try {
    const o = JSON.parse(node.getPluginData(ORIGIN_KEY) || "null");
    return o && o.length === node.characters.length ? o : null;
  } catch (e) { return null; }
}
function originStyle(origin, start) {
  const seg = origin.segs.find(([s, e]) => start >= s && start < e);
  return seg ? seg[2] : null;
}
function saveOrigin(node, segs) {
  const record = { length: node.characters.length, segs: segs.filter((s) => s.fontName.family === BASE_FAMILY).map((s) => [s.start, s.end, s.fontName.style]) };
  try { node.setPluginData(ORIGIN_KEY, JSON.stringify(record)); } catch (e) { /* nearest weight on the way back */ }
}
function clearOrigin(node) {
  try { node.setPluginData(ORIGIN_KEY, ""); } catch (e) { /* nothing was saved */ }
}
