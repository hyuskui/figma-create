// Entry point: opens the panel and answers its messages. Every request ends with exactly one
// reply ("applied", "setup-done", "mode-done" or "error") carrying the request's id.

figma.showUI(__html__, { width: 320, height: 720, themeColors: true });

async function panelState() {
  const file = await readFile();
  const list = await fontList();
  return {
    status: fileStatus(file),
    fonts: DATA.fonts.map((f) => ({ ...f, available: !!list[f.family] })),
    fallbacks: { geist: !!list.Geist, inter: !!list.Inter, geistMono: !!list["Geist Mono"] },
  };
}

async function init() {
  const state = await panelState();
  post({
    type: "init",
    data: {
      baseColors: DATA.baseColors, accentColors: DATA.accentColors, chartColors: DATA.chartColors,
      radii: DATA.radii, defaultConfig: DATA.defaultConfig, swatches: DATA.swatches,
    },
    saved: savedConfig(),
    ...state,
  });
  post({ type: "selection", ...(await detectMode()) });
}

figma.ui.onmessage = async (msg) => {
  if (msg.type === "scope") {
    SCOPE = msg.scope === "page" ? "page" : "selection";
    post({ type: "selection", ...(await detectMode()) });
    return;
  }
  const reply = (m) => post({ ...m, id: msg.id });
  try {
    if (msg.type === "apply") {
      const r = await applyTheme(msg.config);
      if (r.needsSetup) reply({ type: "error", needsSetup: true, status: r.status, message: notHyuskui(r.status) });
      else {
        const shown = await showPreview();
        reply({ type: "applied", report: r });
        figma.notify(shown ? "hyuskui create: theme applied. Showing the Create page, /create's preview." : "hyuskui create: theme applied");
      }
    } else if (msg.type === "setup") {
      const r = await setupFile(msg.config);
      reply({ type: "setup-done", created: r.created, report: r.report, ...(await panelState()) });
    } else if (msg.type === "mode") {
      const r = await switchMode(msg.to, msg.scope);
      if (r.error) reply({ type: "error", message: r.error });
      else reply({ type: "mode-done", result: r });
      post({ type: "selection", ...(await detectMode()) });
    } else if (msg.type === "refresh") {
      reply({ type: "state", ...(await panelState()) });
    } else if (msg.type === "notify") {
      figma.notify(String(msg.text).slice(0, 200));
    } else if (msg.type === "close") {
      figma.closePlugin();
    }
  } catch (e) {
    reply({ type: "error", message: e && e.message ? e.message : String(e) });
  }
};

/**
 * Opens the "Create" page that figma-sync draws (/create's preview, registry/examples/create/
 * dashboard.rs) and zooms to it, so Apply shows its result the way /create does: the base color
 * is on that page's muted surfaces. Returns false in a file without it.
 */
async function showPreview() {
  const page = figma.root.children.find((p) => p.type === "PAGE" && p.name === "Create");
  if (!page) return false;
  await page.loadAsync();
  const frame = page.children.find((n) => n.name === "Create / Dashboard");
  if (!frame) return false;
  if (figma.currentPage !== page) await figma.setCurrentPageAsync(page);
  if (figma.viewport) figma.viewport.scrollAndZoomIntoView([frame]);
  return true;
}

function notHyuskui(status) {
  return `This file has no ${status.missing.filter((n) => n.startsWith("Theme")).join(" or ")} collection, so it isn't a hyuskui design file.` +
    " hyuskui create re-themes the variables in that file. You can add hyuskui's collections here and apply the theme to them.";
}

figma.on("selectionchange", () => { detectMode().then((r) => post({ type: "selection", ...r })).catch(() => {}); });
figma.on("currentpagechange", () => { detectMode().then((r) => post({ type: "selection", ...r })).catch(() => {}); });

init().catch((e) => post({ type: "error", message: e && e.message ? e.message : String(e) }));
