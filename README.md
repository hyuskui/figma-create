# hyuskui create (Figma plugin)

Re-themes the hyuskui design file, as [ui.hyuskui.com/create](https://ui.hyuskui.com/create) themes
the code. Pick a base color, theme, chart color, radius and font, press **Apply**, and the file's
variables change, so every component bound to them follows. It's the hyuskui counterpart of the
"shadcn/ui create" plugin.

**It works on the hyuskui design file**, the one hyuskui/ui's `tools/figma-sync` draws. In another file it
offers to add hyuskui's collections first; see [Other files](#other-files).

## The panel

- **Preset**: Default (/create's default), or the settings last applied to this file. /create has
  no named presets, so these are the only two. Changing any control makes it "Custom". **Shuffle**
  picks a random theme, like /create's Shuffle.
- **Base color**: Neutral, Stone, Zinc, Mauve, Olive, Mist, Taupe, Gray or Slate.
- **Custom colors**: the rainbow swatch at the end of Base color, Theme and Chart color opens a color
  picker like Figma's (saturation and brightness, hue, Hex, an eyedropper where Figma allows it,
  and that row's presets). /create has only presets, so a custom color is built into what a preset
  would give: a custom **base** becomes an 11-shade gray scale with its hue (Tailwind's lightness
  steps in OKLCH) mapped onto the tokens the way /create maps Gray and Slate; a custom **theme** is
  used as `primary` as is, with readable text on it; a custom **chart** color becomes five shades.
  Custom colors are written raw (not Palette aliases), and a /create link can't carry them.
- **Theme**: the base color itself, or one of 17 accents for primary and secondary (/create's
  "Theme").
- **Chart color**: Default, the base color, or an accent, for `chart/1` to `chart/5`.
- **Radius**: None (0), Small (7.2px), Default (10px), Medium (14px) or Large (16px).
- **Font**: /create's fonts that Figma can load here (`figma.listAvailableFontsAsync`). If saved or
  imported settings name one it can't, it shows as "(not installed)", and Apply falls back (Geist,
  then Inter; Geist Mono for mono) and says so.
- **Apply**, with a progress bar and a result line saying what changed.
- **Mode**: Light or Dark for the selection or the current page; see [Light and dark](#light-and-dark).
- **Settings**: **Export** copies the settings as JSON, **Copy /create link** copies
  `https://ui.hyuskui.com/create?base=…`, and **Import** takes either one (or a link copied from
  /create, or just its `?base=…&theme=…` query). Values /create doesn't offer fall back to the
  default, as they do on /create, and the result line names them.

/create has no icon library choice: hyuskui uses Lucide only.

## What Apply writes

The theme comes from /create's own code. `build.mjs` imports `apps/www/src/lib/create.ts` and calls
its `tokens()` and `chart()` for every base color, theme and mode, so the plugin can't drift from
the site: rebuild after /create changes.

| Variables | Value |
| --- | --- |
| `Theme / Light` and `Theme / Dark`: theme.rs's 17 tokens (`background`, `card_foreground`, …) | `tokens(config, dark)`. An opaque color within one 8-bit step of a Tailwind color is an alias to that `Palette` variable, preferring the base's and the accent's own palette (Stone's border is `stone/200`); dark `border` and `input` are translucent and stay raw. A missing token is added. |
| `chart/1` to `chart/5` in both | `chart(config, dark)`, the same way. |
| `tint/<token>/<pct>` in both | The token's color (alias followed) with `pct`% as its alpha. A bound paint ignores its own opacity, so the alpha lives in the variable. |
| `Radius` | theme.rs's scale from the picked radius: `radius-sm` 0.6×, `radius-md` 0.8×, `radius` 1×, `radius-xl` and `radius-card` 1.4×, `radius-2xl` 1.8×, `radius-3xl` 2.2×, `radius-4xl` 2.6×. `radius-full` stays; other names are left alone and listed. |
| Text styles `text` and `mono` | `text` gets the font, keeping its weight. `mono` stays Geist Mono unless the font is a mono (Geist Mono, JetBrains Mono). |

`Palette`, `Spacing`, `Typography`, `market/*` and `send` aren't part of a /create theme and aren't
touched. Apply never deletes anything, never adds a variable twice, and a second Apply with the same
settings changes nothing ("Nothing changed: the file already has this theme"). The settings are kept
on the document, so the panel opens on them next time.

### Text layers

figma-sync sets the font on each text layer rather than using the `text` style, so Apply also
changes the font on those layers. Unless the font is Geist and was Geist, it goes through every
page (loading each), so text a later figma-sync run draws in Geist is caught too, and moves each text layer, or range of one, that is in the previous body font (Geist, or the font
applied last) to the new one:

- each range keeps its weight (Regular, Medium, SemiBold, Bold), or gets the nearest weight the new
  family has;
- Geist Mono, the mono style's font, other families, and ranges that use a text style are left as
  they are;
- the Geist weights are remembered on the layer, so going back to Geist restores them exactly;
- fonts are loaded once per page, and layers in other families are skipped without reading their
  ranges.

The result line gives the number of layers ("text layers: 812 → Inter"). "Create collections" in
a file that isn't a hyuskui file doesn't touch that file's text. A Geist Mono body font can't be told
apart from figma-sync's mono text, so it isn't moved back.

## Light and dark

Figma's Starter plan allows one mode per collection, so there is no mode to switch. Instead, **Dark**
binds every paint in the selection (or the current page) from its `Theme / Light` variable to the
`Theme / Dark` variable with the same name, and **Light** does the reverse. Name for name, so light
→ dark → light gives back the same bindings. It covers fills, strokes, gradient stops, shadows,
text with several colors (range by range, loading each range's font) and layers inside instances
(as overrides).

Main components are skipped on the page, since rebinding one would turn every instance dark; select
a component to switch it. A Light variable with no Dark twin is kept and named in the result. The
Mode label shows what the selection is bound to now (light, dark or mixed).

## Other files

If the file has no `Theme / Light` and `Theme / Dark` collections, Apply changes nothing and the
panel explains that the plugin is built for the hyuskui design file. **Create collections and
apply** adds whatever is missing (Palette with Tailwind's colors, both themes, Radius, and the `text`
and `mono` styles) and then applies the theme. It doesn't touch the file's own collections or
styles. A hyuskui file without `Palette` can add it the same way; until then Apply writes raw
colors and says so.

## Develop

The theme comes from [hyuskui/ui](https://github.com/hyuskui/ui): the build imports its
`apps/www/src/lib/create.ts` and reads `tools/figma-sync/src/palette.js`. By default `ui.mjs` keeps
a shallow clone of hyuskui/ui's main in `.ui/` (made on first use, updated on each build). Set
`HYUSKUI_UI=../ui` to build against a checkout you're editing, or `HYUSKUI_UI_OFFLINE=1` to skip
the update.

1. Build: `npm run build` (Node 22.18 or later: it imports /create's TypeScript directly). It
   writes `code.js` and `ui.html`; don't edit those, edit `src/`. Both are committed, so the
   plugin can be imported from a clone without building.
2. Test: `npm test`.
3. In the **Figma desktop app**, open the hyuskui design file and go to Plugins → Development →
   Import plugin from manifest…, and pick this repo's `manifest.json`. Run it from
   Plugins → Development → hyuskui create. After a rebuild, run it again; Figma reloads the files.

- `src/settings.js`: settings, Export and Import. In both `code.js` and `ui.html`.
- `src/theme.js`: Apply and "Create collections".
- `src/text.js`: the font on text layers.
- `src/mode.js`: Light and dark.
- `src/main.js`: the messages between the panel and the plugin.
- `src/ui.html`: the panel.
- `create-loader.mjs`: lets Node import `apps/www/src/lib/create.ts` (resolves its `@/` imports).
- `ui.mjs`: finds the hyuskui/ui checkout.

CI builds against hyuskui/ui's main on every push and every day. When /create's theme has changed,
the daily run commits the rebuilt `code.js` and `ui.html`; publish a new version after that.

The test runs `code.js` against a strict stand-in for the Plugin API. That stand-in throws on sync
variable and style getters, on a `.` in a variable name, on a font that isn't loaded or isn't
installed, on a changed frozen paint, and on any node created or anything removed. It checks:

- a preset's every theme color, chart color, tint, radius and text style against `create.ts` itself
  (not the table in `code.js`), then all 162 base × theme pairs;
- that a second Apply writes nothing;
- that /create's Default leaves a figma-sync file's theme and chart colors as they are;
- that body text (single, mixed and inside an instance) moves to a new font with the nearest
  weights while mono, other and styled text stay, that a second Apply sets no font, and that going
  back to Geist (from Figtree via Inter, and from JetBrains Mono) restores every layer;
- that a frame with fills, strokes, a gradient, shadows, two-color text, an instance and a main
  component goes light → dark → light and gets the same bindings back;
- that what Export writes imports to the same settings, and that its link is the one /create makes
  and /create reads back;
- a file that isn't a hyuskui file, without Geist: Apply changes nothing, setup adds the collections
  and styles and the theme, and a second setup adds nothing.

## Publish

Published as [hyuskui create](https://www.figma.com/community/plugin/1709817922198842328), id
`1709817922198842328` in `manifest.json`. Keep that id: new versions go out through the same
Publish button and update that listing. Publishing needs the desktop app.

1. Build and test (above), and import the manifest if you haven't.
2. Plugins → Development → Manage plugins in development, then **Publish** next to hyuskui create.
3. Fill in the form with the text below. Upload `assets/icon.png` (128 × 128) as the icon and
   `assets/cover.png` (1920 × 960) as the cover. Leave "Network access" as "none" (the manifest
   says the same) and set the support contact.
   Answer the data security questions: the plugin sends nothing anywhere and stores only its
   settings on the document.
4. Submit. Figma assigns the id. If `manifest.json` still says
   `hyuskui-create` afterwards, copy the id from the plugin's page (or Manage plugins in
   development) into it and commit, so later publishes update the same plugin.
5. Figma reviews the plugin before it is listed. Later versions go through the same Publish button.

Suggested listing:

- **Name**: hyuskui create
- **Tagline**: Re-theme the hyuskui design file: base color, theme, radius, font and light/dark.
- **Description**:
  > The Figma counterpart of ui.hyuskui.com/create. Pick a base color (Neutral, Stone, Zinc, Mauve,
  > Olive, Mist, Taupe, Gray, Slate), one of 17 theme accents, chart colors, a radius and a font,
  > then press Apply. The plugin rewrites the hyuskui design file's variables (aliasing Tailwind
  > palette colors where the theme uses them), so every component updates at once. The values are
  > the ones /create gives your code.
  >
  > Light / Dark rebinds a selection or page between the Theme / Light and Theme / Dark
  > collections, so it works on Figma's free plan, which allows one mode per collection.
  >
  > Export and Import settings as JSON or as a ui.hyuskui.com/create link. Built for the hyuskui
  > design file; in another file it offers to add hyuskui's variable collections first. No network
  > access.
- **Tags**: design system, theme, variables, tailwind, shadcn, ui kit, dark mode, colors

`assets/cover.html` and `assets/icon.html` are the images' sources; `node assets/render.mjs`
renders them with headless Chrome.
