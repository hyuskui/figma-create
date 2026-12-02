// Custom colors: the panel's color picker sets Base color, Theme or Chart color to any "#rrggbb".
// /create offers only its presets, so a custom color is turned into what a preset would give:
// an 11-shade scale built in OKLCH (Tailwind's lightness steps), mapped onto the theme tokens the
// way create.ts maps Gray and Slate (legacyTokens). A custom Theme color is used as `primary` as is.

const CUSTOM_HEX = /^#[0-9a-f]{6}$/;
const isCustom = (v) => typeof v === "string" && CUSTOM_HEX.test(v);
const SHADES = ["50", "100", "200", "300", "400", "500", "600", "700", "800", "900", "950"];

const srgbToLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const linearToSrgb = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((x) => x / 255);
}

function rgbToOklch([r, g, b]) {
  const [lr, lg, lb] = [r, g, b].map(srgbToLinear);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(a, bb), (Math.atan2(bb, a) * 180) / Math.PI];
}

function oklchToLinear(L, C, h) {
  const a = C * Math.cos((h * Math.PI) / 180), b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/** OKLCH to sRGB (0..1), lowering chroma until it fits the gamut, as browsers map oklch(). */
function oklchToRgb(L, C, h) {
  let c = C;
  for (let i = 0; i < 40; i++) {
    const lin = oklchToLinear(L, c, h);
    if (lin.every((x) => x >= -1e-4 && x <= 1 + 1e-4)) return lin.map((x) => Math.min(1, Math.max(0, linearToSrgb(Math.min(1, Math.max(0, x))))));
    c *= 0.9;
  }
  return oklchToLinear(L, 0, h).map((x) => linearToSrgb(Math.min(1, Math.max(0, x))));
}

// Tailwind v4's lightness steps: neutral's for a base, an average accent's for a theme or chart.
const L_BASE = [0.985, 0.97, 0.922, 0.87, 0.708, 0.556, 0.439, 0.371, 0.269, 0.205, 0.145];
const C_BASE = [0.1, 0.2, 0.35, 0.5, 0.75, 1, 1, 0.95, 0.9, 0.85, 0.8];
const L_ACCENT = [0.97, 0.936, 0.885, 0.808, 0.711, 0.637, 0.546, 0.48, 0.424, 0.379, 0.282];
const C_ACCENT = [0.08, 0.17, 0.31, 0.55, 0.82, 1, 1, 0.9, 0.75, 0.6, 0.45];

/** A base color's shades from any color: its hue, at most a gray's chroma, neutral's lightness. */
function baseScale(hex) {
  const [, C, h] = rgbToOklch(hexToRgb(hex));
  const c = Math.min(C, 0.05);
  return Object.fromEntries(SHADES.map((s, i) => [s, oklchToRgb(L_BASE[i], c * C_BASE[i], h)]));
}

/** An accent's shades from any color, with the picked color's lightness at 500. */
function accentScale(hex) {
  const [L, C, h] = rgbToOklch(hexToRgb(hex));
  const dL = L - L_ACCENT[5];
  return Object.fromEntries(SHADES.map((s, i) => {
    const l = Math.min(0.985, Math.max(0.12, L_ACCENT[i] + dL * (1 - Math.abs(i - 5) / 6)));
    return [s, oklchToRgb(l, C * C_ACCENT[i], h)];
  }));
}

/** A preset palette ("stone") from DATA.palette, as sRGB 0..1 per shade. */
function presetScale(name) {
  return Object.fromEntries(SHADES.map((s) => [s, hexToRgb("#" + DATA.palette[`${name}/${s}`].toString(16).padStart(6, "0"))]));
}

const raw = (rgb, a = 1) => [rgb[0], rgb[1], rgb[2], a];
const luminance = (rgb) => rgb.map(srgbToLinear).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
/** WCAG contrast ratio between two sRGB colors. */
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
/** A token spec as sRGB: a Palette name ("stone/950") or [r, g, b, a]. */
const specRgb = (spec) => typeof spec === "string" ? hexToRgb("#" + DATA.palette[spec].toString(16).padStart(6, "0")) : spec.slice(0, 3);

/**
 * A custom theme color as primary: exact in light mode. In dark mode it stays exact while it stands
 * out from the dark cards (3:1, WCAG's bar for buttons), else the first lighter shade that does,
 * as /create's presets move to a lighter shade in dark mode.
 */
function customPrimary(hex, surface, dark) {
  const pick = hexToRgb(hex);
  if (!dark || contrast(pick, surface) >= 3) return pick;
  const shades = accentScale(hex);
  for (const s of ["400", "300", "200", "100", "50"]) if (contrast(shades[s], surface) >= 3) return shades[s];
  return [1, 1, 1];
}
/** Text on a primary: dark text on light colors, white on dark ones. */
const onPrimary = (rgb, darkText) => raw(luminance(rgb) > 0.45 ? darkText : [1, 1, 1]);

/** create.ts's legacyTokens: the token specs for a base scale `b` and accent scale `x` (or null). */
function legacySpecs(b, x, dark) {
  const red = presetScale("red");
  const W = [1, 1, 1];
  if (!dark) {
    return {
      background: raw(W), foreground: raw(b["950"]), card: raw(W), card_foreground: raw(b["950"]),
      muted: raw(b["100"]), muted_foreground: raw(b["500"]),
      primary: raw(x ? x["600"] : b["900"]), primary_foreground: raw(x ? x["50"] : b["50"]),
      secondary: raw(b["100"]), secondary_foreground: raw(b["900"]), accent: raw(b["100"]), accent_foreground: raw(b["900"]),
      destructive: raw(red["600"]), destructive_foreground: raw(red["50"]),
      border: raw(b["200"]), input: raw(b["200"]), ring: raw(x ? x["400"] : b["400"]),
    };
  }
  return {
    background: raw(b["950"]), foreground: raw(b["50"]), card: raw(b["900"]), card_foreground: raw(b["50"]),
    muted: raw(b["800"]), muted_foreground: raw(b["400"]),
    primary: raw(x ? x["500"] : b["200"]), primary_foreground: raw(x ? x["50"] : b["900"]),
    secondary: raw(b["800"]), secondary_foreground: raw(b["50"]), accent: raw(b["800"]), accent_foreground: raw(b["50"]),
    destructive: raw(red["500"]), destructive_foreground: raw(b["50"]),
    border: raw(b["50"], 0.1), input: raw(b["50"], 0.15), ring: raw(x ? x["500"] : b["500"]),
  };
}

/**
 * The 17 token specs and 5 chart specs for `config` in `mode`. Presets come from DATA (create.ts
 * itself); a custom base, theme or chart color is built here.
 */
function themeSpecs(config, mode) {
  const dark = mode === "dark";
  let specs;
  if (!isCustom(config.base) && !isCustom(config.theme)) {
    specs = DATA.tokens[config.base][config.theme][mode];
  } else if (!isCustom(config.base)) {
    // A preset base with a custom theme color: the base's own tokens, with the picked color as primary.
    specs = { ...DATA.tokens[config.base].base[mode] };
    const b = presetScale(config.base);
    const pick = customPrimary(config.theme, specRgb(specs.card), dark);
    specs.primary = raw(pick);
    specs.primary_foreground = onPrimary(pick, b["950"]);
    specs.ring = raw(dark ? pick : accentScale(config.theme)["400"]);
  } else {
    const b = baseScale(config.base);
    const accent = config.theme === "base" ? null : isCustom(config.theme) ? accentScale(config.theme) : presetScale(config.theme);
    specs = legacySpecs(b, accent, dark);
    if (isCustom(config.theme)) {
      const pick = customPrimary(config.theme, specRgb(specs.card), dark);
      specs.primary = raw(pick);
      specs.primary_foreground = onPrimary(pick, b["950"]);
      if (dark) specs.ring = raw(pick);
    }
  }

  let chart;
  const chartFrom = config.chart === "base" ? config.base : config.chart;
  if (isCustom(chartFrom)) {
    const scale = config.chart === "base" ? baseScale(chartFrom) : accentScale(chartFrom);
    chart = ["300", "500", "600", "700", "800"].map((s) => raw(scale[s]));
  } else {
    chart = DATA.charts[chartFrom][mode];
  }
  return { specs, chart };
}
