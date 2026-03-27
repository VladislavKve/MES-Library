/**
 * Глубокий дамп iframe /app_player/… (вложенные frame, навигация «Далее» по подслайдам).
 * Используется из capture_mesh_lesson.mjs и probe_mesh_app_player.mjs.
 */
import fs from "fs";
import path from "path";
import {
  pad2,
  absoluteUrl,
  countCarouselSteps,
  carouselGoFirst,
  carouselClickNext,
} from "./mesh_shared.mjs";

/**
 * @param {Record<string, unknown>} [overrides]
 */
export function resolveAppPlayerDeepConfig(overrides = {}) {
  return {
    appMatch:
      overrides.appMatch ??
      process.env.MESH_APP_PLAYER_MATCH ??
      "app_player",
    reqTimeout: Number(
      overrides.reqTimeout ?? process.env.MESH_APP_PLAYER_REQ_TIMEOUT_MS ?? 120000
    ),
    maxHtmlBytes: Number(
      overrides.maxHtmlBytes ?? process.env.MESH_APP_PROBE_MAX_HTML ?? 2_000_000
    ),
    extraIframeWaitMs: Number(
      overrides.extraIframeWaitMs ??
        process.env.MESH_APP_PROBE_IFRAME_WAIT_MS ??
        2500
    ),
    nestDepthMax: Number(
      overrides.nestDepthMax ?? process.env.MESH_APP_PROBE_NEST_DEPTH ?? 5
    ),
    appTransitionMs: Number(
      overrides.appTransitionMs ??
        process.env.MESH_APP_PROBE_APP_TRANSITION_MS ??
        800
    ),
    appSlidesMax: Number(
      overrides.appSlidesMax ?? process.env.MESH_APP_PROBE_APP_SLIDES_MAX ?? 50
    ),
  };
}

const NAV_NEXT_BTN =
  "button.navigation-controls__button_next, button.uikit-primary-button_next";
const NAV_PREV_BTN =
  "button.navigation-controls__button_prev, button.uikit-secondary-button_prev";

/**
 * Список iframe app_player внутри #slide (метаданные из родительского DOM).
 */
export async function listAppPlayerIframesInSlide(page, cfg, config) {
  const needle = config.appMatch;
  return page.evaluate(
    ([slideSel, matchNeedle]) => {
      const root = document.querySelector(slideSel);
      if (!root) return [];
      const out = [];
      let idx = 0;
      for (const f of root.querySelectorAll("iframe[src]")) {
        const src = (f.getAttribute("src") || "").trim();
        if (!src.includes(matchNeedle)) continue;
        const r = f.getBoundingClientRect();
        out.push({
          index: idx++,
          src,
          title: (f.getAttribute("title") || "").trim(),
          widthAttr: f.getAttribute("width"),
          heightAttr: f.getAttribute("height"),
          box: {
            x: r.x,
            y: r.y,
            width: r.width,
            height: r.height,
          },
        });
      }
      return out;
    },
    [cfg.SLIDE_ROOT, needle]
  );
}

export async function dumpInnerFrame(frame, outDir, prefix, config) {
  const MAX_HTML_BYTES = config.maxHtmlBytes;
  const result = {
    innerAccessible: true,
    prefix,
    frameUrl: null,
    errors: [],
  };

  try {
    result.frameUrl = frame.url();
  } catch {
    /* ignore */
  }

  try {
    const innerText = await frame.evaluate(() => {
      const b = document.body;
      return b ? (b.innerText || "").trim() : "";
    });
    fs.writeFileSync(
      path.join(outDir, `${prefix}_inner_text.txt`),
      innerText || "[пусто]\n",
      "utf8"
    );
    result.innerTextChars = innerText.length;
  } catch (e) {
    result.errors.push(`innerText: ${e.message || e}`);
  }

  try {
    const links = await frame.evaluate(() =>
      [...document.querySelectorAll("a[href]")].map((a) => ({
        href: a.href,
        text: (a.innerText || "").trim().slice(0, 500),
      }))
    );
    fs.writeFileSync(
      path.join(outDir, `${prefix}_links.json`),
      JSON.stringify(links, null, 2),
      "utf8"
    );
    result.linkCount = links.length;
  } catch (e) {
    result.errors.push(`links: ${e.message || e}`);
  }

  try {
    const scripts = await frame.evaluate(() =>
      [...document.scripts].map((s, i) => ({
        index: i,
        src: s.src || null,
        inlineLength: s.src ? 0 : (s.textContent || "").length,
      }))
    );
    fs.writeFileSync(
      path.join(outDir, `${prefix}_scripts.json`),
      JSON.stringify(scripts, null, 2),
      "utf8"
    );
    result.scriptCount = scripts.length;
  } catch (e) {
    result.errors.push(`scripts: ${e.message || e}`);
  }

  try {
    const html = await frame.evaluate(
      () => document.documentElement?.outerHTML || ""
    );
    const buf = Buffer.from(html, "utf8");
    const clip = buf.slice(0, MAX_HTML_BYTES);
    fs.writeFileSync(
      path.join(outDir, `${prefix}_dom_outer.html`),
      clip.toString("utf8"),
      "utf8"
    );
    result.domBytesWritten = clip.length;
    result.domTruncated = buf.length > MAX_HTML_BYTES;
    result.domTotalBytes = buf.length;
  } catch (e) {
    result.errors.push(`outerHTML: ${e.message || e}`);
  }

  return result;
}

/**
 * Рекурсивно: app_player часто оборачивает второй iframe (sandbox/index.html?auth=…).
 */
export async function dumpFrameTree(frame, outDir, prefix, depth, config) {
  const REQ_TIMEOUT = config.reqTimeout;
  const NEST_DEPTH_MAX = config.nestDepthMax;

  try {
    await frame.waitForLoadState("domcontentloaded", {
      timeout: Math.min(REQ_TIMEOUT, 30000),
    });
  } catch {
    /* ignore */
  }
  try {
    await frame.waitForLoadState("networkidle", {
      timeout: Math.min(REQ_TIMEOUT, 15000),
    });
  } catch {
    /* SPA может не давать networkidle — не критично */
  }

  const leaf = await dumpInnerFrame(frame, outDir, prefix, config);

  let nestedIframeSrcs = [];
  try {
    nestedIframeSrcs = await frame.evaluate(() =>
      [...document.querySelectorAll("iframe[src]")].map((f) =>
        (f.getAttribute("src") || "").trim()
      )
    );
  } catch {
    /* ignore */
  }
  leaf.nestedIframeSrcs = nestedIframeSrcs;

  const tree = { prefix, depth, leaf };
  if (depth >= NEST_DEPTH_MAX) {
    tree.nestedTruncated = true;
    return tree;
  }

  const children = frame.childFrames();
  if (!children.length) return tree;

  tree.children = [];
  for (let c = 0; c < children.length; c++) {
    const childPrefix = `${prefix}_nest_${c}`;
    const sub = await dumpFrameTree(
      children[c],
      outDir,
      childPrefix,
      depth + 1,
      config
    );
    tree.children.push(sub);
  }
  return tree;
}

export function parsePageLabelFromText(text) {
  if (!text || typeof text !== "string") return null;
  const t = text.trim();
  let m = t.match(/(\d+)\s*из\s*(\d+)/i);
  if (m) return { current: Number(m[1]), total: Number(m[2]) };
  m = t.match(/(\d+)\s*\/\s*(\d+)/);
  if (m) return { current: Number(m[1]), total: Number(m[2]) };
  return null;
}

function fallbackPageLabel(step, totalSteps, rawLabel) {
  const parsed = parsePageLabelFromText(rawLabel);
  if (parsed?.current === step && parsed?.total === totalSteps) {
    return rawLabel;
  }
  return `${step} из ${totalSteps}`;
}

export async function findFrameWithNavigationControls(frame) {
  if (!frame) return null;
  try {
    const has = await frame.evaluate(() => {
      return !!(
        document.querySelector(".navigation-controls__label") ||
        document.querySelector(".navigation-controls") ||
        document.querySelector("button.navigation-controls__button_next") ||
        document.querySelector("button.uikit-primary-button_next")
      );
    });
    if (has) return frame;
  } catch {
    /* cross-origin / detached */
  }
  for (const child of frame.childFrames()) {
    const found = await findFrameWithNavigationControls(child);
    if (found) return found;
  }
  return null;
}

async function readNavigationLabel(frame) {
  try {
    return await frame.evaluate(() => {
      const el = document.querySelector(".navigation-controls__label");
      return el ? (el.textContent || "").trim() : "";
    });
  } catch {
    return "";
  }
}

async function dumpQuizFragmentIfPresent(frame, outDir, prefix, config) {
  try {
    const maxBytes = config.maxHtmlBytes;
    const html = await frame.evaluate((max) => {
      const q =
        document.querySelector("[class*='quizplayer']") ||
        document.querySelector("[id*='quiz']") ||
        document.querySelector(".playerView");
      return q ? q.outerHTML.slice(0, max) : "";
    }, maxBytes);
    if (!html || html.length < 20) return { quizLike: false };
    const p = path.join(outDir, `${prefix}_quiz_fragment.html`);
    fs.writeFileSync(p, html, "utf8");
    return { quizLike: true, quizFragmentFile: path.basename(p) };
  } catch (e) {
    return { quizLike: false, quizError: String(e.message || e) };
  }
}

async function rewindToFirstAppSlide(page, frame, config) {
  const APP_SLIDES_MAX = config.appSlidesMax;
  const APP_TRANSITION_MS = config.appTransitionMs;
  const max = Math.min(APP_SLIDES_MAX, 80);
  for (let i = 0; i < max; i++) {
    const labelText = await readNavigationLabel(frame);
    const parsed = parsePageLabelFromText(labelText);
    if (!parsed || parsed.current <= 1) break;
    try {
      await frame.locator(NAV_PREV_BTN).first().click({ timeout: 8000 });
    } catch {
      break;
    }
    await page.waitForTimeout(APP_TRANSITION_MS);
  }
}

export async function navigateAndDumpAppSlides(
  page,
  frame,
  outDir,
  nestPrefix,
  iframeLocator,
  config
) {
  const REQ_TIMEOUT = config.reqTimeout;
  const APP_SLIDES_MAX = config.appSlidesMax;
  const APP_TRANSITION_MS = config.appTransitionMs;

  const report = {
    skipped: true,
    reason: null,
    totalSteps: null,
    steps: [],
  };

  try {
    await frame.waitForSelector(".navigation-controls__label", {
      state: "visible",
      timeout: Math.min(REQ_TIMEOUT, 25000),
    });
  } catch {
    /* панель может появиться позже */
  }

  let totalSteps = null;
  try {
    const label0 = await readNavigationLabel(frame);
    const parsed0 = parsePageLabelFromText(label0);
    if (parsed0?.total) {
      totalSteps = Math.min(parsed0.total, APP_SLIDES_MAX);
    }
  } catch {
    /* ignore */
  }

  if (!totalSteps || totalSteps < 1) {
    try {
      totalSteps = await frame.evaluate(() => {
        const el = document.querySelector(".navigation-controls__label");
        if (!el) return null;
        const t = (el.textContent || "").trim();
        const m =
          t.match(/(\d+)\s*из\s*(\d+)/i) || t.match(/(\d+)\s*\/\s*(\d+)/);
        return m ? Math.min(Number(m[2]), APP_SLIDES_MAX) : null;
      });
    } catch {
      /* ignore */
    }
  }

  if (!totalSteps || totalSteps < 1) {
    report.reason = "no_page_label_or_total";
    return report;
  }

  report.skipped = false;
  report.totalSteps = totalSteps;

  await rewindToFirstAppSlide(page, frame, config);

  for (let step = 1; step <= totalSteps; step++) {
    const stepPrefix = `${nestPrefix}_step_${pad2(step)}`;
    const rawPageLabel = await readNavigationLabel(frame);
    const stepMeta = {
      step,
      pageLabel: fallbackPageLabel(step, totalSteps, rawPageLabel),
      innerTextChars: 0,
      domBytesWritten: 0,
      screenshot: null,
      screenshotError: null,
      quizLike: false,
      quizFragmentFile: null,
    };

    try {
      const inner = await dumpInnerFrame(frame, outDir, stepPrefix, config);
      stepMeta.innerTextChars = inner.innerTextChars ?? 0;
      stepMeta.domBytesWritten = inner.domBytesWritten ?? 0;
      stepMeta.dumpErrors = inner.errors;
    } catch (e) {
      stepMeta.dumpErrors = [String(e.message || e)];
    }

    const quiz = await dumpQuizFragmentIfPresent(frame, outDir, stepPrefix, config);
    stepMeta.quizLike = quiz.quizLike;
    if (quiz.quizFragmentFile) stepMeta.quizFragmentFile = quiz.quizFragmentFile;

    try {
      const shotName = `${stepPrefix}_screenshot.png`;
      await iframeLocator.screenshot({
        path: path.join(outDir, shotName),
      });
      stepMeta.screenshot = shotName;
    } catch (e) {
      stepMeta.screenshotError = String(e.message || e);
    }

    report.steps.push(stepMeta);

    if (step >= totalSteps) break;

    try {
      await frame.locator(NAV_NEXT_BTN).first().click({ timeout: 10000 });
    } catch (e) {
      stepMeta.nextClickError = String(e.message || e);
      break;
    }
    await page.waitForTimeout(APP_TRANSITION_MS);
  }

  return report;
}

export async function fetchAppHtml(context, pageUrl, rawSrc, outPath, config) {
  const abs = absoluteUrl({ url: () => pageUrl }, rawSrc);
  const REQ_TIMEOUT = config.reqTimeout;
  if (!abs) {
    fs.writeFileSync(
      outPath,
      "<!-- не удалось разрешить URL iframe -->\n",
      "utf8"
    );
    return { ok: false, error: "unresolved" };
  }
  try {
    const res = await context.request.get(abs, {
      timeout: REQ_TIMEOUT,
      failOnStatusCode: false,
    });
    const body = await res.text();
    fs.writeFileSync(outPath, body, "utf8");
    return {
      ok: res.ok(),
      status: res.status(),
      contentType: res.headers()["content-type"] || "",
      bytes: Buffer.byteLength(body, "utf8"),
      url: abs,
    };
  } catch (e) {
    fs.writeFileSync(
      outPath,
      `<!-- GET error: ${String(e.message || e)} -->\n`,
      "utf8"
    );
    return { ok: false, error: String(e.message || e) };
  }
}

/**
 * Снимок одного кадра (фрагмент + подшаг карусели): только если есть app_player.
 */
export async function tryDumpAppPlayerSlide(
  context,
  page,
  cfg,
  runDir,
  fileBase,
  metaCtx,
  config
) {
  const EXTRA_IFRAME_WAIT_MS = config.extraIframeWaitMs;
  const APP_MATCH = config.appMatch;

  await page.waitForTimeout(EXTRA_IFRAME_WAIT_MS);

  const iframeList = await listAppPlayerIframesInSlide(page, cfg, config);
  if (!iframeList.length) return { skipped: true, reason: "no_app_player" };

  const slideDir = path.join(runDir, fileBase);
  fs.mkdirSync(slideDir, { recursive: true });

  const pageUrl = page.url();
  const summary = {
    ...metaCtx,
    pageUrl,
    capturedAt: new Date().toISOString(),
    appPlayerMatch: APP_MATCH,
    iframes: iframeList,
    dumps: [],
  };

  const main = await page.$(cfg.MAIN_STAGE);
  if (main) {
    await main.screenshot({
      path: path.join(slideDir, "main_stage.png"),
    });
  } else {
    await page.screenshot({
      path: path.join(slideDir, "viewport.png"),
      fullPage: false,
    });
  }

  const slideRoot = await page.$(cfg.SLIDE_ROOT);
  if (slideRoot) {
    await slideRoot.screenshot({
      path: path.join(slideDir, "slide_root.png"),
    });
  }

  const loc = page.locator(`${cfg.SLIDE_ROOT} iframe[src*="${APP_MATCH}"]`);
  const n = await loc.count();

  for (let i = 0; i < n; i++) {
    const el = loc.nth(i);
    const entry = { iframeIndex: i };

    try {
      await el.screenshot({
        path: path.join(slideDir, `iframe_${i}_element.png`),
      });
      entry.elementScreenshot = `iframe_${i}_element.png`;
    } catch (e) {
      entry.elementScreenshotError = String(e.message || e);
    }

    let frame;
    try {
      const handle = await el.elementHandle();
      if (handle) {
        try {
          frame = await handle.contentFrame();
        } finally {
          await handle.dispose();
        }
      }
    } catch (e) {
      entry.contentFrameError = String(e.message || e);
    }

    if (frame) {
      entry.innerTree = await dumpFrameTree(frame, slideDir, `iframe_${i}`, 0, config);
      entry.inner = entry.innerTree.leaf;

      const navFrame = await findFrameWithNavigationControls(frame);
      if (navFrame) {
        const nestPrefix = `iframe_${i}_nest_0`;
        const stepReport = await navigateAndDumpAppSlides(
          page,
          navFrame,
          slideDir,
          nestPrefix,
          el,
          config
        );
        entry.appPlayerSlideNavigation = stepReport;
        if (entry.innerTree?.children?.[0]) {
          entry.innerTree.children[0].steps = stepReport.steps;
          entry.innerTree.children[0].slideNavigationMeta = {
            skipped: stepReport.skipped,
            reason: stepReport.reason,
            totalSteps: stepReport.totalSteps,
          };
        }
      }
    } else {
      entry.inner = {
        innerAccessible: false,
        note: "contentFrame() null — возможно cross-origin или ещё не загружено",
      };
    }

    const rawSrc = iframeList[i]?.src || "";
    const fetchPath = path.join(slideDir, `iframe_${i}_fetched.html`);
    entry.fetch = await fetchAppHtml(context, pageUrl, rawSrc, fetchPath, config);

    summary.dumps.push(entry);
  }

  fs.writeFileSync(
    path.join(slideDir, "meta.json"),
    JSON.stringify(summary, null, 2),
    "utf8"
  );

  console.log(
    `  [app_player deep] сохранено: ${fileBase} (${iframeList.length} iframe, ${slideDir})`
  );
  return { skipped: false, fileBase, slideDir };
}

export async function walkCarouselForFragment(
  context,
  page,
  cfg,
  runDir,
  fragment,
  role,
  config
) {
  const results = [];
  const steps = await countCarouselSteps(page, cfg);

  const one = async (carouselStep, fileBase) => {
    const r = await tryDumpAppPlayerSlide(
      context,
      page,
      cfg,
      runDir,
      fileBase,
      {
        fragment,
        role,
        carouselStep,
        fileBase,
      },
      config
    );
    results.push(r);
  };

  if (!cfg.CAROUSEL_ENABLED || steps <= 1) {
    await one(1, `slide_${pad2(fragment)}`);
    return results;
  }

  await carouselGoFirst(page, cfg);
  for (let s = 1; s <= steps; s++) {
    const fileBase = `slide_${pad2(fragment)}_${pad2(s)}`;
    await one(s, fileBase);
    if (s < steps) {
      const moved = await carouselClickNext(page, cfg);
      if (!moved) break;
    }
  }
  await carouselGoFirst(page, cfg);
  return results;
}
