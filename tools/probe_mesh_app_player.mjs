#!/usr/bin/env node
/**
 * Сбор артефактов встроенного приложения МЭШ (iframe /app_player/…).
 * Логика дампа — в ./mesh_app_player_deep.mjs; здесь только CLI и обход урока.
 *
 *   npm run probe:app-player
 *
 * MESH_APP_PROBE_DIR — корень (по умолчанию analysis/mesh_app_player)
 * MESH_APP_PROBE_NO_RUN_SUBDIR=1 — писать прямо в MESH_APP_PROBE_DIR
 * MESH_APP_PROBE_ONLY_FRAGMENTS=9 — только перечисленные фрагменты через запятую
 * MESH_APP_PROBE_APP_TRANSITION_MS — пауза после клика «Далее» во вложенном плеере (мс)
 * MESH_APP_PROBE_APP_SLIDES_MAX — лимит подслайдов (защита от цикла)
 * MESH_TOTAL, MESH_WAIT_MS, MESH_CHANNEL, MESH_HEADLESS — как у capture
 * MESH_CDP_ENDPOINT — http://127.0.0.1:9222: подключение к уже запущенному Chrome (ваша сессия)
 * MESH_CHROME_USER_DATA_DIR — каталог user-data вместо ./mesh-chrome-profile (только для launch, не для CDP)
 */

import { chromium } from "playwright";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  loadDotEnv,
  createMeshConfig,
  openLessonAndAuthenticate,
} from "./mesh_shared.mjs";
import {
  resolveAppPlayerDeepConfig,
  walkCarouselForFragment,
} from "./mesh_app_player_deep.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");

const TOTAL_FRAGMENTS = Number(process.env.MESH_TOTAL || 72);
const WAIT_MS = Number(process.env.MESH_WAIT_MS || 1200);

const PROBE_BASE_DIR =
  process.env.MESH_APP_PROBE_DIR ||
  path.join(ROOT, "analysis", "mesh_app_player");
const NO_RUN_SUBDIR = process.env.MESH_APP_PROBE_NO_RUN_SUBDIR === "1";

const ONLY_FRAGMENTS = process.env.MESH_APP_PROBE_ONLY_FRAGMENTS
  ? new Set(
      process.env.MESH_APP_PROBE_ONLY_FRAGMENTS.split(/[\s,]+/).map((s) =>
        Number(s.trim())
      ).filter((n) => n > 0)
    )
  : null;

function runOutputDir() {
  if (NO_RUN_SUBDIR) return PROBE_BASE_DIR;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  return path.join(PROBE_BASE_DIR, `run_${stamp}`);
}

const CDP_HINT = `
CDP: порт 9222 не слушается. Частая причина — строка «Opening in existing browser session»:
Chrome не открыл НОВЫЙ процесс с отладкой, а передал ссылку уже запущенному окну (без 9222).

Сделайте одно из:
  1) Закройте все окна Chrome, затем снова:
     google-chrome --remote-debugging-port=9222 --user-data-dir=/tmp/chrome-mesh-cdp
     (отдельный каталог — обязателен, если основной Chrome уже запущен; войдите в МЭШ в этом окне)
  2) Или не используйте CDP: без MESH_CDP_ENDPOINT скрипт сам поднимет Chromium с mesh-chrome-profile
     (сессия как у npm run capture:knime после входа там).
Проверка: curl -s http://127.0.0.1:9222/json/version | head
`;

/**
 * Обычный запуск: отдельный persistent-профиль mesh-chrome-profile (как capture).
 */
async function createProbeContext() {
  const cdpRaw =
    process.env.MESH_CDP_ENDPOINT || process.env.MESH_BROWSER_WS_ENDPOINT || "";
  const cdp = cdpRaw.trim();

  if (cdp) {
    console.log(`[probe] CDP: подключение к уже запущенному браузеру — ${cdp}`);
    let browser;
    try {
      browser = await chromium.connectOverCDP(cdp);
    } catch (e) {
      const msg = String(e.message || e);
      if (/ECONNREFUSED|connect/i.test(msg)) {
        console.error(CDP_HINT.trim());
      }
      throw e;
    }
    const ctx =
      browser.contexts()[0] ||
      (await browser.newContext({ locale: "ru-RU" }));
    const existing = ctx.pages();
    const page =
      existing.find((p) => {
        try {
          return /uchebnik\.mos\.ru/i.test(p.url());
        } catch {
          return false;
        }
      }) ||
      existing[0] ||
      (await ctx.newPage());
    return {
      context: ctx,
      page,
      close: async () => {
        await browser.close();
      },
    };
  }

  const profileDir =
    process.env.MESH_CHROME_USER_DATA_DIR ||
    path.join(ROOT, "mesh-chrome-profile");
  fs.mkdirSync(profileDir, { recursive: true });

  const channel = process.env.MESH_CHANNEL || "chromium";
  const headless = process.env.MESH_HEADLESS === "1";
  if (headless) {
    console.warn(
      "[probe] MESH_HEADLESS=1 — окно не показывается. Для видимого окна: MESH_HEADLESS=0 или уберите переменную из .env"
    );
  }

  const launchOpts = {
    headless,
    viewport: { width: 1440, height: 900 },
    locale: "ru-RU",
  };
  const context =
    channel === "chrome"
      ? await chromium.launchPersistentContext(profileDir, {
          ...launchOpts,
          channel: "chrome",
        })
      : await chromium.launchPersistentContext(profileDir, launchOpts);

  const page = context.pages()[0] || (await context.newPage());
  console.log(`[probe] профиль: ${profileDir}`);
  return {
    context,
    page,
    close: async () => {
      await context.close();
    },
  };
}

async function main() {
  loadDotEnv(ROOT);
  const cfg = createMeshConfig();
  const deepConfig = resolveAppPlayerDeepConfig();

  const runDir = runOutputDir();
  fs.mkdirSync(runDir, { recursive: true });

  fs.writeFileSync(
    path.join(runDir, "README.txt"),
    [
      "Дамп app_player для анализа (не учебные материалы).",
      "Файлы: meta.json на кадр, main_stage.png, slide_root.png, iframe_* (скрин, inner_text, links, scripts, dom_outer, fetched.html),",
      "  при наличии навигации во вложенном iframe — iframe_*_nest_0_step_NN_* (текст, DOM, скрин подслайда).",
      `Запуск: ${new Date().toISOString()}`,
      `Урок: ${cfg.LESSON_URL}`,
      "",
    ].join("\n"),
    "utf8"
  );

  const { context, page, close: closeProbe } = await createProbeContext();
  await openLessonAndAuthenticate(page, cfg);
  console.log("probe app_player —", await page.title());
  console.log("Вывод:", runDir);

  await page
    .waitForSelector(cfg.SLIDE_ITEM, { timeout: 60000 })
    .catch(() => console.warn("Превью слайдов: таймаут 60 с"));

  const runIndex = {
    version: 1,
    generatedAt: new Date().toISOString(),
    lessonUrl: cfg.LESSON_URL,
    outputDir: runDir,
    slides: [],
  };

  for (let i = 1; i <= TOTAL_FRAGMENTS; i++) {
    console.log(`Фрагмент ${i} / ${TOTAL_FRAGMENTS}`);
    await page.waitForTimeout(WAIT_MS);

    const doCapture = !ONLY_FRAGMENTS || ONLY_FRAGMENTS.has(i);

    if (doCapture) {
      const items = await page.$$(`${cfg.LEFT_PANEL} ${cfg.SLIDE_ITEM}`);
      if (items.length < 2) {
        const batch = await walkCarouselForFragment(
          context,
          page,
          cfg,
          runDir,
          i,
          "fallback",
          deepConfig
        );
        for (const b of batch) {
          if (!b.skipped) runIndex.slides.push({ fragment: i, ...b });
        }
      } else {
        await items[0].click({ timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(WAIT_MS);
        const batch = await walkCarouselForFragment(
          context,
          page,
          cfg,
          runDir,
          i,
          "student",
          deepConfig
        );
        for (const b of batch) {
          if (!b.skipped) runIndex.slides.push({ fragment: i, ...b });
        }
      }
    }

    if (i < TOTAL_FRAGMENTS) {
      const next = await page.$(cfg.STAGE_NEXT);
      if (!next) break;
      const disabled = await next.evaluate((el) =>
        el.classList.contains("styles_changeStageBtnDisabled__4A-hM")
      );
      if (disabled) break;
      await next.click();
    }
  }

  fs.writeFileSync(
    path.join(runDir, "run_index.json"),
    JSON.stringify(runIndex, null, 2),
    "utf8"
  );

  console.log(
    `\nГотово. Кадров с app_player: ${runIndex.slides.length}. Индекс: run_index.json`
  );
  await closeProbe();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
