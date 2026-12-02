// Entry point: opens the panel and answers its messages. Every request ends with exactly one
// reply ("applied", "setup-done", "mode-done" or "error") carrying the request's id.

// The panel is /create's sidebar: 224px wide, widening while a picker's list or Get Code is open.
figma.showUI(__html__, { width: 224, height: 600 });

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
  // /create opens on its preview; the panel opens on the Create page, in whichever mode it is in.
  let dark = false;
  if (await showPreview()) {
    SCOPE = "page";
    dark = (await detectMode()).mode === "dark";
  }
  const state = await panelState();
  post({
    type: "init",
    data: {
      baseColors: DATA.baseColors, accentColors: DATA.accentColors, chartColors: DATA.chartColors,
      radii: DATA.radii, defaultConfig: DATA.defaultConfig, swatches: DATA.swatches,
    },
    saved: savedConfig(),
    dark,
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
  if (msg.type === "resize") {
    figma.ui.resize(Math.max(160, Math.round(msg.width)), Math.max(200, Math.round(msg.height)));
    return;
  }
  const reply = (m) => post({ ...m, id: msg.id });
  try {
    if (msg.type === "apply") {
      const r = await applyTheme(msg.config);
      if (r.needsSetup) reply({ type: "error", needsSetup: true, status: r.status, message: notHyuskui(r.status) });
      else {
        // Every pick applies, as /create re-themes on every pick, so no notification each time.
        await showPreview();
        reply({ type: "applied", report: r });
      }
    } else if (msg.type === "setup") {
      const r = await setupFile(msg.config);
      reply({ type: "setup-done", created: r.created, report: r.report, ...(await panelState()) });
    } else if (msg.type === "mode") {
      if (msg.scope) SCOPE = msg.scope === "page" ? "page" : "selection";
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
 * dashboard.rs) and zooms to it, so a pick shows the way it does on /create: the base color is on
 * that page's muted surfaces. Zooms only when it switches pages, so picking doesn't move the view.
 * Returns false in a file without it.
 */
async function showPreview() {
  const page = figma.root.children.find((p) => p.type === "PAGE" && p.name === "Create");
  if (!page) return false;
  await page.loadAsync();
  const frame = page.children.find((n) => n.name === "Create / Dashboard");
  if (!frame) return false;
  if (figma.currentPage !== page) {
    await figma.setCurrentPageAsync(page);
    if (figma.viewport) figma.viewport.scrollAndZoomIntoView([frame]);
  }
  return true;
}

function notHyuskui(status) {
  return `This file has no ${status.missing.filter((n) => n.startsWith("Theme")).join(" or ")} collection, so it isn't a hyuskui design file.` +
    " hyuskui create re-themes the variables in that file. You can add hyuskui's collections here and apply the theme to them.";
}

figma.on("selectionchange", () => { detectMode().then((r) => post({ type: "selection", ...r })).catch(() => {}); });
figma.on("currentpagechange", () => { detectMode().then((r) => post({ type: "selection", ...r })).catch(() => {}); });

init().catch((e) => post({ type: "error", message: e && e.message ? e.message : String(e) }));
