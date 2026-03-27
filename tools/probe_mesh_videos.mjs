#!/usr/bin/env node
/**
 * Пробник видео МЭШ: обход фрагментов и подшагов карусели, GET по всем URL из <video>/<source>/poster.
 * Отчёт: консоль + JSON (MESH_PROBE_REPORT).
 *
 *   npm run probe:videos
 *
 * Опции: MESH_PROBE_SCENARIO=1 — также превью преподавателя;
 *        MESH_PROBE_SAVE_DIR=... — сохранять успешные video/* в файлы;
 *        MESH_TOTAL, MESH_WAIT_MS — как у capture.
 */

import { chromium } from "playwright";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  loadDotEnv,
  createMeshConfig,
  openLessonAndAuthenticate,
  countCarouselSteps,
  carouselGoFirst,
  carouselClickNext,
  collectAllVideoMediaEntries,
  absoluteUrl,
} from "./mesh_shared.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");

const TOTAL_FRAGMENTS = Number(process.env.MESH_TOTAL || 72);
const WAIT_MS = Number(process.env.MESH_WAIT_MS || 1200);
const PROBE_SCENARIO = process.env.MESH_PROBE_SCENARIO === "1";
const PROBE_REPORT =
  process.env.MESH_PROBE_REPORT ||
  path.join(
    ROOT,
    "MES_material",
    "video_probe_report.json"
  );
const PROBE_SAVE_DIR = process.env.MESH_PROBE_SAVE_DIR || "";

async function probeEntriesOnPage(context, page, cfg, meta) {
  const baseUrl = page.url();
  const entries = await collectAllVideoMediaEntries(page, cfg);
  const rows = [];

  for (const e of entries) {
    const abs = absoluteUrl(page, e.raw);
    const row = {
      ...meta,
      rootSel: e.rootSel,
      videoIndex: e.videoIndex,
      kind: e.kind,
      typeAttr: e.type || "",
      rawSrc: e.raw,
      absoluteUrl: abs,
      skipped: false,
      skipReason: null,
      ok: false,
      status: null,
      contentType: null,
      bytes: null,
      error: null,
      savedPath: null,
    };

    if (!abs) {
      row.skipped = true;
      row.skipReason = e.raw.startsWith("blob:")
        ? "blob"
        : e.raw.startsWith("data:")
          ? "data"
          : "unresolved";
      rows.push(row);
      continue;
    }

    try {
      const res = await context.request.get(abs, {
        timeout: cfg.PROBE_TIMEOUT_MS,
        failOnStatusCode: false,
      });
      row.status = res.status();
      row.contentType = res.headers()["content-type"] || "";
      const buf = await res.body();
      row.bytes = buf.length;
      row.ok = res.ok();

      if (
        PROBE_SAVE_DIR &&
        res.ok() &&
        row.contentType.toLowerCase().includes("video")
      ) {
        fs.mkdirSync(PROBE_SAVE_DIR, { recursive: true });
        const safe = `${meta.fragment}_${meta.role}_${meta.carouselStep}_${rows.length}.mp4`.replace(
          /[^a-zA-Z0-9._-]/g,
          "_"
        );
        const fp = path.join(PROBE_SAVE_DIR, safe);
        fs.writeFileSync(fp, buf);
        row.savedPath = fp;
      }
    } catch (err) {
      row.error = String(err.message || err);
    }

    rows.push(row);
  }

  return rows;
}

async function probeCarouselViews(context, page, cfg, fragment, role) {
  const all = [];
  const steps = await countCarouselSteps(page, cfg);

  if (!cfg.CAROUSEL_ENABLED || steps <= 1) {
    const rows = await probeEntriesOnPage(context, page, cfg, {
      fragment,
      role,
      carouselStep: 1,
    });
    for (const r of rows) {
      const st = r.skipped
        ? "SKIP"
        : r.ok
          ? "OK"
          : "FAIL";
      console.log(
        `  [${st}] фр.${fragment} ${role} шаг1 | ${r.kind} | ${(r.absoluteUrl || r.rawSrc).slice(0, 90)}… | ${r.status ?? "-"} | ${r.bytes ?? "-"} b`
      );
    }
    return rows;
  }

  await carouselGoFirst(page, cfg);
  for (let s = 1; s <= steps; s++) {
    const rows = await probeEntriesOnPage(context, page, cfg, {
      fragment,
      role,
      carouselStep: s,
    });
    for (const r of rows) {
      const st = r.skipped ? "SKIP" : r.ok ? "OK" : "FAIL";
      console.log(
        `  [${st}] фр.${fragment} ${role} шаг${s} | ${r.kind} | ${(r.absoluteUrl || r.rawSrc).slice(0, 90)}… | ${r.status ?? "-"} | ${r.bytes ?? "-"} b`
      );
    }
    all.push(...rows);
    if (s < steps) {
      const moved = await carouselClickNext(page, cfg);
      if (!moved) break;
    }
  }
  await carouselGoFirst(page, cfg);
  return all;
}

async function main() {
  loadDotEnv(ROOT);
  const cfg = createMeshConfig();
  cfg.VIDEO_ENABLED = true;

  const profileDir = path.join(ROOT, "mesh-chrome-profile");
  fs.mkdirSync(profileDir, { recursive: true });

  const channel = process.env.MESH_CHANNEL || "chromium";
  const launchOpts = {
    headless: process.env.MESH_HEADLESS === "1",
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
  await openLessonAndAuthenticate(page, cfg);
  console.log("Пробник видео — заголовок:", await page.title());

  await page
    .waitForSelector(cfg.SLIDE_ITEM, { timeout: 60000 })
    .catch(() =>
      console.warn("Превью слайдов не появились за 60 с — продолжаю.")
    );

  const report = [];
  let okCount = 0;
  let failCount = 0;
  let skipCount = 0;

  for (let i = 1; i <= TOTAL_FRAGMENTS; i++) {
    console.log(`Фрагмент ${i} / ${TOTAL_FRAGMENTS}`);
    await page.waitForTimeout(WAIT_MS);

    const items = await page.$$(`${cfg.LEFT_PANEL} ${cfg.SLIDE_ITEM}`);
    if (items.length < 2) {
      console.warn(`  Мало превью (${items.length}) — один проход MAIN_STAGE`);
      const rows = await probeEntriesOnPage(context, page, cfg, {
        fragment: i,
        role: "fallback",
        carouselStep: 1,
      });
      report.push(...rows);
      for (const r of rows) {
        if (r.skipped) skipCount++;
        else if (r.ok) okCount++;
        else failCount++;
      }
    } else {
      await items[0].click({ timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(WAIT_MS);
      const rowsS = await probeCarouselViews(context, page, cfg, i, "student");
      report.push(...rowsS);
      for (const r of rowsS) {
        if (r.skipped) skipCount++;
        else if (r.ok) okCount++;
        else failCount++;
      }

      if (PROBE_SCENARIO) {
        const items2 = await page.$$(`${cfg.LEFT_PANEL} ${cfg.SLIDE_ITEM}`);
        if (items2[1]) {
          await items2[1].click({ timeout: 5000 }).catch(() => {});
          await page.waitForTimeout(WAIT_MS);
          const rowsT = await probeCarouselViews(
            context,
            page,
            cfg,
            i,
            "scenario"
          );
          report.push(...rowsT);
          for (const r of rowsT) {
            if (r.skipped) skipCount++;
            else if (r.ok) okCount++;
            else failCount++;
          }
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

  const summary = {
    generatedAt: new Date().toISOString(),
    lessonUrl: cfg.LESSON_URL,
    totalRows: report.length,
    okHttp: okCount,
    failHttp: failCount,
    skipped: skipCount,
    probeScenario: PROBE_SCENARIO,
    rows: report,
  };

  fs.mkdirSync(path.dirname(PROBE_REPORT), { recursive: true });
  fs.writeFileSync(PROBE_REPORT, JSON.stringify(summary, null, 2), "utf8");

  console.log("\n--- Итог ---");
  console.log("Строк отчёта:", report.length);
  console.log("GET OK:", okCount, "| FAIL:", failCount, "| SKIP:", skipCount);
  console.log("Файл:", PROBE_REPORT);
  if (PROBE_SAVE_DIR) console.log("Сохранение video в:", PROBE_SAVE_DIR);

  await context.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
