#!/usr/bin/env node
/**
 * Сбор скриншотов урока МЭШ (composer3 management):
 * - slide_XX.png — слайд для студентов (первый .styles_slideItem__HVYbr в левой панели)
 * - scenario_XX.png — слайд/комментарий для преподавателя (второй .styles_slideItem__HVYbr)
 * - slide_XX.txt — текст основной области для каждого фрагмента (карусель — блоки «подшаг»)
 * - MESH_TEXT_MAX=N — ограничить текст только первыми N фрагментами (ускорение)
 *
 * Интерактивные фрагменты (карусель внутри одного фрагмента):
 * - div#slide, .styles_article__h7lEU, slick: #next-arrow, #prev-arrow, ul.styles_dots__MHVR8
 * - Если точек > 1: slide_05_01.png … slide_05_03.png (и аналогично scenario_XX_YY.png)
 * - Отключить: MESH_CAROUSEL=0
 *
 * Видео в слайде (div#slide video):
 * - При обнаружении — фоновая загрузка по HTTP(S) (не блокирует переход к следующим фрагментам).
 * - По умолчанию: OUT_DIR/VIDEO_SUBDIR/slide_XX/source.mp4, poster.*, meta.json, transcript.placeholder.json; индекс VIDEO_SUBDIR/index.json
 * - Плоский старый вид: MESH_VIDEO_LEGACY_FLAT=1 → slide_XX_video.mp4 в OUT_DIR
 * - Перед закрытием браузера ожидаются все фоновые задачи.
 * - blob:/HLS — в meta сохраняются URL; постер (poster) качается, если возможно.
 * - Отключить: MESH_VIDEO=0
 *
 * Встроенное приложение (iframe /app_player/ID — тесты, интерактив):
 * - Метаданные снимаются до смены слайда; фоном: GET HTML + опционально отдельная вкладка со скриншотом SPA.
 * - Отключить: MESH_APP_PLAYER=0
 *
 * Профиль Chrome: mesh-chrome-profile/
 * Авторизация: задайте MESH_EMAIL и MESH_PASSWORD — скрипт попробует вход на login.mos.ru;
 *   при неудаче ждёт ручной вход (MESH_AUTH_MANUAL_TIMEOUT_MS, по умолчанию 15 мин).
 *
 * Единая сессия (по умолчанию): MESH_SESSION_UNIFIED=1 — вывод в MESH_OUT_DIR/session_<время>/,
 *   lesson_manifest.json, app_player/<fileBase>/… (глубокий дамп iframe).
 *   Отключить подкаталог сессии: MESH_SESSION_UNIFIED=0
 * Глубокий app_player: MESH_APP_PLAYER_DEEP=1 (по умолчанию), 0 — отключить.
 * Роли для deep: MESH_APP_PLAYER_DEEP_ROLES=student | all (student — только slide_*, all — и scenario_*).
 *
 * Запуск: npm install && npx playwright install chromium
 *         npm run capture:knime
 */

import { chromium } from "playwright";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  loadDotEnv,
  createMeshConfig,
  pad2,
  absoluteUrl,
  openLessonAndAuthenticate,
  countCarouselSteps,
  carouselGoFirst,
  carouselClickNext,
  getSlideVideoInfo,
} from "./mesh_shared.mjs";
import {
  resolveAppPlayerDeepConfig,
  tryDumpAppPlayerSlide,
} from "./mesh_app_player_deep.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");

const BASE_OUT_DIR =
  process.env.MESH_OUT_DIR ||
  path.join(
    ROOT,
    "MES_material",
    "Визуальное_программирование",
    "Урок_Введение_в_KNIME"
  );

const SESSION_UNIFIED = process.env.MESH_SESSION_UNIFIED !== "0";
const sessionStamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const OUT_DIR = SESSION_UNIFIED
  ? path.join(BASE_OUT_DIR, `session_${sessionStamp}`)
  : BASE_OUT_DIR;
const sessionId = SESSION_UNIFIED ? `session_${sessionStamp}` : "flat";

const TOTAL_FRAGMENTS = Number(process.env.MESH_TOTAL || 72);
const WAIT_MS = Number(process.env.MESH_WAIT_MS || 1200);

/** Сохранять slide_XX.txt только для фрагментов 1..N; без переменной — для всех. */
const TEXT_FRAGMENTS_MAX = process.env.MESH_TEXT_MAX
  ? Number(process.env.MESH_TEXT_MAX)
  : Infinity;

const APP_PLAYER_ENABLED = process.env.MESH_APP_PLAYER !== "0";
/** iframe с приложением МЭШ (относительный src /app_player/…). */
const APP_PLAYER_IFRAME_MATCH =
  process.env.MESH_APP_PLAYER_MATCH || "app_player";
const APP_PLAYER_REQ_TIMEOUT_MS = Number(
  process.env.MESH_APP_PLAYER_REQ_TIMEOUT_MS || 120000
);
const APP_PLAYER_PAGE_TIMEOUT_MS = Number(
  process.env.MESH_APP_PLAYER_PAGE_TIMEOUT_MS || 120000
);
/** Открыть URL приложения в новой вкладке и сделать скриншот (0 — только HTML). */
const APP_PLAYER_SCREENSHOT =
  process.env.MESH_APP_PLAYER_SCREENSHOT !== "0";
const APP_PLAYER_SCREEN_FULL =
  process.env.MESH_APP_PLAYER_SCREEN_FULL === "1";

/** Фоновые загрузки видео/постеров (дожидаемся перед context.close). */
const backgroundTasks = [];

/** Записи для videos/index.json (сбрасывается в main). */
const videoLessonIndexEntries = [];

/** Кадры для lesson_manifest.json (сбрасывается в main). */
const lessonManifestFrames = [];

async function extractMainText(page, cfg) {
  try {
    const handle = await page.$(cfg.MAIN_STAGE);
    if (!handle) return null;
    const text = await handle.evaluate((el) => (el.innerText || "").trim());
    return text.length ? text : null;
  } catch {
    return null;
  }
}

/**
 * Скриншоты области MAIN_STAGE: либо одно имя base_fr.png, либо base_fr_01.png … при карусели.
 * context — для фоновой загрузки видео (куки).
 */
async function screenshotMainStageCarousel(
  page,
  context,
  outDir,
  base,
  fragmentNum,
  cfg,
  deepConfig
) {
  const fr = pad2(fragmentNum);
  const main = await page.$(cfg.MAIN_STAGE);
  if (!main) {
    const fileBase = `${base}_${fr}`;
    await page.screenshot({
      path: path.join(outDir, `${fileBase}.png`),
      fullPage: false,
    });
    await queueSlideMediaArtifacts(context, page, outDir, fileBase, cfg);
    await appendManifestAndMaybeDeepAppPlayer(
      context,
      page,
      outDir,
      {
        fileBase,
        base,
        fragmentNum,
        carouselStep: 1,
        cfg,
      },
      deepConfig
    );
    return;
  }

  const steps = await countCarouselSteps(page, cfg);
  if (!cfg.CAROUSEL_ENABLED || steps <= 1) {
    const fileBase = `${base}_${fr}`;
    await main.screenshot({ path: path.join(outDir, `${fileBase}.png`) });
    await queueSlideMediaArtifacts(context, page, outDir, fileBase, cfg);
    await appendManifestAndMaybeDeepAppPlayer(
      context,
      page,
      outDir,
      {
        fileBase,
        base,
        fragmentNum,
        carouselStep: 1,
        cfg,
      },
      deepConfig
    );
    return;
  }

  await carouselGoFirst(page, cfg);
  const mainAfter = await page.$(cfg.MAIN_STAGE);
  const target = mainAfter || main;

  for (let s = 1; s <= steps; s++) {
    const m = (await page.$(cfg.MAIN_STAGE)) || target;
    const suffix = `${fr}_${pad2(s)}`;
    const fileBase = `${base}_${suffix}`;
    await m.screenshot({ path: path.join(outDir, `${fileBase}.png`) });
    await queueSlideMediaArtifacts(context, page, outDir, fileBase, cfg);
    await appendManifestAndMaybeDeepAppPlayer(
      context,
      page,
      outDir,
      {
        fileBase,
        base,
        fragmentNum,
        carouselStep: s,
        cfg,
      },
      deepConfig
    );
    if (s < steps) {
      const moved = await carouselClickNext(page, cfg);
      if (!moved) {
        console.warn(`  Карусель: шаг ${s + 1}/${steps} — стрелка недоступна, прерываю подшаги`);
        break;
      }
    }
  }

  await carouselGoFirst(page, cfg);
}

/** Текст по всем подшагам карусели (для slide_XX.txt). */
async function extractMainTextAllCarouselSteps(page, cfg) {
  const steps = await countCarouselSteps(page, cfg);
  if (steps <= 1) return extractMainText(page, cfg);

  await carouselGoFirst(page, cfg);
  const parts = [];
  for (let s = 1; s <= steps; s++) {
    const t = await extractMainText(page, cfg);
    if (t) parts.push(`--- подшаг ${s} ---\n${t}`);
    if (s < steps) await carouselClickNext(page, cfg);
  }
  await carouselGoFirst(page, cfg);
  return parts.length ? parts.join("\n\n") : null;
}

function extFromContentType(ct) {
  if (!ct) return "bin";
  const c = ct.toLowerCase();
  if (c.includes("mp4")) return "mp4";
  if (c.includes("webm")) return "webm";
  if (c.includes("mpeg") || c.includes("mpg")) return "mpg";
  if (c.includes("ogg")) return "ogv";
  return "bin";
}

function extFromUrl(url) {
  try {
    const p = new URL(url).pathname;
    const m = p.match(/\.([a-z0-9]+)$/i);
    if (!m) return null;
    const e = m[1].toLowerCase();
    if (["mp4", "webm", "mpg", "mpeg", "ogv", "mov"].includes(e)) return e;
  } catch {
    /* ignore */
  }
  return null;
}

async function writeStudentFragmentText(page, outDir, fragmentIndex, cfg) {
  if (fragmentIndex > TEXT_FRAGMENTS_MAX) return;
  const num = pad2(fragmentIndex);
  const txt = await extractMainTextAllCarouselSteps(page, cfg);
  const txtPath = path.join(outDir, `slide_${num}.txt`);
  if (txt && txt.length > 0) {
    fs.writeFileSync(txtPath, txt, "utf8");
    console.log(`  Текст: slide_${num}.txt (${txt.length} симв.)`);
  } else {
    fs.writeFileSync(
      txtPath,
      `[Текст не извлечён из DOM (canvas/пусто). См. slide_${num}*.png]\n`,
      "utf8"
    );
    console.log(`  Текст: slide_${num}.txt (заглушка)`);
  }
}

/**
 * Скачать URL в файл через APIRequestContext (куки сессии МЭШ).
 */
async function downloadToFile(request, url, filePath, cfg) {
  const res = await request.get(url, {
    timeout: cfg.VIDEO_DOWNLOAD_TIMEOUT_MS,
    failOnStatusCode: false,
  });
  if (!res.ok()) {
    throw new Error(`HTTP ${res.status()} для ${url.slice(0, 80)}…`);
  }
  const buf = await res.body();
  fs.writeFileSync(filePath, buf);
  const ct = res.headers()["content-type"] || "";
  return ct;
}

function posixRel(fromDir, absolutePath) {
  return path.relative(fromDir, absolutePath).split(path.sep).join("/");
}

/**
 * Запись кадра в lesson_manifest и опционально глубокий дамп app_player (тот же page state).
 */
async function appendManifestAndMaybeDeepAppPlayer(
  context,
  page,
  outDir,
  {
    fileBase,
    base,
    fragmentNum,
    carouselStep,
    cfg,
  },
  deepConfig
) {
  const videoSub = cfg.VIDEO_SUBDIR || "videos";
  const frame = {
    fileBase,
    fragment: fragmentNum,
    role: base === "slide" ? "student" : "teacher",
    carouselStep,
    pngRelative: `${fileBase}.png`,
    txtRelative:
      base === "slide" ? `slide_${pad2(fragmentNum)}.txt` : null,
    videoDirRelative: cfg.VIDEO_LEGACY_FLAT
      ? null
      : posixRel(outDir, path.join(outDir, videoSub, fileBase)),
    appPlayerLight: {
      metaJson: `${fileBase}_app.meta.json`,
      html: `${fileBase}_app_player.html`,
    },
    appPlayerDeep: null,
  };
  lessonManifestFrames.push(frame);

  const deepRoles = (
    process.env.MESH_APP_PLAYER_DEEP_ROLES || "student"
  ).toLowerCase();
  const allowDeepRole =
    base === "slide" || ["all", "both", "every"].includes(deepRoles);
  if (process.env.MESH_APP_PLAYER_DEEP === "0" || !allowDeepRole) {
    return;
  }

  const deepRoot = path.join(outDir, "app_player");
  fs.mkdirSync(deepRoot, { recursive: true });
  try {
    const r = await tryDumpAppPlayerSlide(
      context,
      page,
      cfg,
      deepRoot,
      fileBase,
      {
        fragment: fragmentNum,
        role: base === "slide" ? "student" : "teacher",
        carouselStep,
        fileBase,
      },
      deepConfig
    );
    if (r.skipped) {
      frame.appPlayerDeep = { skipped: true, reason: r.reason };
    } else {
      frame.appPlayerDeep = {
        dir: posixRel(outDir, r.slideDir),
        metaRelative: posixRel(
          outDir,
          path.join(r.slideDir, "meta.json")
        ),
      };
    }
  } catch (e) {
    frame.appPlayerDeep = { error: String(e.message || e) };
  }
}

/**
 * Фоновая выгрузка по уже снятым метаданным (без обращения к page — нет гонки со сменой слайда).
 * Вложенный режим: OUT_DIR/VIDEO_SUBDIR/fileBase/source.ext, poster.ext, meta.json, transcript.placeholder.json
 */
async function runVideoDownloadJob(context, basePageUrl, outDir, fileBase, info, cfg) {
  const request = context.request;
  const legacy = cfg.VIDEO_LEGACY_FLAT;
  const subdir = cfg.VIDEO_SUBDIR || "videos";
  const capturedAt = new Date().toISOString();

  let videoDir = null;
  if (!legacy) {
    videoDir = path.join(outDir, subdir, fileBase);
    fs.mkdirSync(videoDir, { recursive: true });
  }

  const meta = {
    version: 1,
    fragmentId: fileBase,
    fileBase,
    lessonUrl: cfg.LESSON_URL,
    capturedAt,
    layout: legacy ? "flat" : "nested",
    pageUrl: basePageUrl,
    videoSrc: info.src || null,
    sources: info.sources || [],
    poster: info.poster || null,
    downloadedVideo: null,
    downloadedPoster: null,
    note: null,
  };

  if (!legacy) {
    meta.transcript = { status: "pending", segments: [] };
    meta.paths = {
      video: null,
      poster: null,
      transcriptPlaceholder: posixRel(
        outDir,
        path.join(videoDir, "transcript.placeholder.json")
      ),
    };
  }

  const pageRef = { url: () => basePageUrl };
  const abs = (raw) => absoluteUrl(pageRef, raw);

  const tryUrls = [];
  for (const s of info.sources || []) {
    const u = abs(s.src);
    if (u) tryUrls.push(u);
  }
  const cur = abs(info.src);
  if (cur) tryUrls.push(cur);
  const unique = [...new Set(tryUrls)];

  let videoSaved = false;
  for (const u of unique) {
    if (/\.m3u8(\?|$)/i.test(u) || u.includes("m3u8")) {
      meta.note =
        "Похоже на HLS (m3u8) — нужен отдельный загрузчик (ffmpeg). URL в meta.";
      break;
    }
    const extFromU = extFromUrl(u);
    const initialExt = extFromU || "mp4";
    const tmpPath = legacy
      ? path.join(outDir, `${fileBase}_video.${initialExt}`)
      : path.join(videoDir, `source.${initialExt}`);
    try {
      const ct = await downloadToFile(request, u, tmpPath, cfg);
      const ctExt = extFromContentType(ct);
      const finalExt =
        extFromU && extFromU !== "bin"
          ? extFromU
          : ctExt !== "bin"
            ? ctExt
            : initialExt;
      const finalPath = legacy
        ? path.join(outDir, `${fileBase}_video.${finalExt}`)
        : path.join(videoDir, `source.${finalExt}`);
      if (finalPath !== tmpPath && fs.existsSync(tmpPath)) {
        fs.renameSync(tmpPath, finalPath);
      }
      const written = finalPath !== tmpPath ? finalPath : tmpPath;
      meta.downloadedVideo = path.basename(written);
      meta.videoContentType = ct;
      if (!legacy) {
        meta.paths.video = posixRel(outDir, written);
      }
      videoSaved = true;
      break;
    } catch (e) {
      meta.lastVideoError = String(e.message || e);
      if (fs.existsSync(tmpPath)) {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          /* ignore */
        }
      }
    }
  }

  if (!videoSaved && (info.src || "").startsWith("blob:")) {
    meta.note =
      (meta.note ? meta.note + " " : "") +
      "Источник blob: — прямое скачивание из Node недоступно; остаются скрин и постер.";
  }

  const posterAbs = abs(info.poster);
  if (posterAbs) {
    try {
      let safeExt = "png";
      if (posterAbs.includes(".jpg") || posterAbs.includes(".jpeg"))
        safeExt = "jpg";
      else if (posterAbs.includes(".webp")) safeExt = "webp";
      else if (posterAbs.includes(".gif")) safeExt = "gif";
      const posterPath = legacy
        ? path.join(outDir, `${fileBase}_poster.${safeExt}`)
        : path.join(videoDir, `poster.${safeExt}`);
      await downloadToFile(request, posterAbs, posterPath, cfg);
      meta.downloadedPoster = path.basename(posterPath);
      if (!legacy) {
        meta.paths.poster = posixRel(outDir, posterPath);
      }
    } catch (e) {
      meta.posterError = String(e.message || e);
    }
  }

  const transcriptPlaceholder = {
    _comment:
      "Заполняется скриптом транскрибации (Whisper и т.п.): segments — массив { start, end, text }, время в секундах.",
    version: 1,
    status: "pending",
    fragmentId: fileBase,
    segments: [],
  };

  if (legacy) {
    fs.writeFileSync(
      path.join(outDir, `${fileBase}_video.meta.json`),
      JSON.stringify(meta, null, 2),
      "utf8"
    );
  } else {
    fs.writeFileSync(
      path.join(videoDir, "transcript.placeholder.json"),
      JSON.stringify(transcriptPlaceholder, null, 2),
      "utf8"
    );
    fs.writeFileSync(
      path.join(videoDir, "meta.json"),
      JSON.stringify(meta, null, 2),
      "utf8"
    );
    videoLessonIndexEntries.push({
      id: fileBase,
      dir: posixRel(outDir, videoDir),
      video: meta.paths.video,
      poster: meta.paths.poster,
      transcript: posixRel(
        outDir,
        path.join(videoDir, "transcript.placeholder.json")
      ),
      meta: posixRel(outDir, path.join(videoDir, "meta.json")),
    });
  }
}

function writeVideosIndexJson(outDir, cfg) {
  if (cfg.VIDEO_LEGACY_FLAT || videoLessonIndexEntries.length === 0) return;
  const root = path.join(outDir, cfg.VIDEO_SUBDIR || "videos");
  fs.mkdirSync(root, { recursive: true });
  const clips = [...videoLessonIndexEntries].sort((a, b) =>
    a.id.localeCompare(b.id, undefined, { numeric: true })
  );
  const payload = {
    version: 1,
    generatedAt: new Date().toISOString(),
    lessonUrl: cfg.LESSON_URL,
    videoSubdir: cfg.VIDEO_SUBDIR || "videos",
    clips,
  };
  fs.writeFileSync(
    path.join(root, "index.json"),
    JSON.stringify(payload, null, 2),
    "utf8"
  );
  console.log(`  [видео] индекс: ${posixRel(outDir, path.join(root, "index.json"))}`);
}

/**
 * Снять метаданные видео сейчас и поставить загрузку в фон (не блокирует цикл фрагментов).
 */
function queueSlideVideoDownload(context, page, outDir, fileBase, info, cfg) {
  if (!cfg.VIDEO_ENABLED || !info) return;
  const hasSignal =
    (info.src && String(info.src).length > 0) ||
    (info.sources && info.sources.some((s) => s.src)) ||
    (info.poster && String(info.poster).length > 0);
  if (!hasSignal) return;

  const baseUrl = page.url();
  console.log(`  [видео] фоновая загрузка: ${fileBase}`);
  backgroundTasks.push(
    runVideoDownloadJob(context, baseUrl, outDir, fileBase, info, cfg).catch(
      (e) => console.warn(`  [видео] ${fileBase}:`, e.message || e)
    )
  );
}

/**
 * iframe /app_player/… внутри слайда (интерактивные тесты/приложения).
 */
async function getAppPlayerInfo(page, cfg) {
  if (!APP_PLAYER_ENABLED) return null;
  const needle = APP_PLAYER_IFRAME_MATCH;
  try {
    return await page.evaluate(
      (slideSel, matchNeedle) => {
        const root = document.querySelector(slideSel);
        if (!root) return null;
        const frames = [...root.querySelectorAll("iframe[src]")];
        const app = frames.find((f) =>
          (f.getAttribute("src") || "").includes(matchNeedle)
        );
        if (!app) return null;
        const src = app.getAttribute("src") || "";
        const title = app.getAttribute("title") || "";
        const m = src.match(/app_player\/(\d+)/i);
        const playerNumericId = m ? m[1] : null;
        const attrs = {};
        let el = app;
        for (let d = 0; d < 8 && el; d++) {
          for (const a of el.attributes || []) {
            const n = a.name.toLowerCase();
            if (
              n.includes("document") ||
              n.includes("object") ||
              n === "data-object_uid"
            ) {
              attrs[a.name] = a.value;
            }
          }
          el = el.parentElement;
        }
        return { src, title, playerNumericId, ancestorHints: attrs };
      },
      cfg.SLIDE_ROOT,
      needle
    );
  } catch {
    return null;
  }
}

async function runAppPlayerJob(context, basePageUrl, outDir, fileBase, info) {
  const request = context.request;
  const absolute = absoluteUrl({ url: () => basePageUrl }, info.src);
  if (!absolute) {
    fs.writeFileSync(
      path.join(outDir, `${fileBase}_app.meta.json`),
      JSON.stringify(
        {
          fileBase,
          pageUrl: basePageUrl,
          error: "Не удалось разрешить URL iframe",
          info,
        },
        null,
        2
      ),
      "utf8"
    );
    return;
  }

  const meta = {
    fileBase,
    pageUrl: basePageUrl,
    appPlayerUrl: absolute,
    iframeTitle: info.title || null,
    playerNumericId: info.playerNumericId || null,
    ancestorHints: info.ancestorHints || {},
    downloadedIndex: null,
    screenshotStandalone: null,
    errors: [],
  };

  try {
    const res = await request.get(absolute, {
      timeout: APP_PLAYER_REQ_TIMEOUT_MS,
      failOnStatusCode: false,
    });
    const htmlPath = path.join(outDir, `${fileBase}_app_player.html`);
    const body = await res.text();
    fs.writeFileSync(htmlPath, body, "utf8");
    meta.downloadedIndex = path.basename(htmlPath);
    meta.indexStatus = res.status();
    meta.indexContentType = res.headers()["content-type"] || "";
  } catch (e) {
    meta.errors.push(`GET index: ${e.message || e}`);
  }

  if (APP_PLAYER_SCREENSHOT) {
    let appPage;
    try {
      appPage = await context.newPage();
      await appPage.goto(absolute, {
        waitUntil: "domcontentloaded",
        timeout: APP_PLAYER_PAGE_TIMEOUT_MS,
      });
      await appPage.waitForTimeout(2500);
      const shotPath = path.join(outDir, `${fileBase}_app_standalone.png`);
      await appPage.screenshot({
        path: shotPath,
        fullPage: APP_PLAYER_SCREEN_FULL,
      });
      meta.screenshotStandalone = path.basename(shotPath);
    } catch (e) {
      meta.errors.push(`standalone tab: ${e.message || e}`);
    } finally {
      if (appPage) await appPage.close().catch(() => {});
    }
  }

  fs.writeFileSync(
    path.join(outDir, `${fileBase}_app.meta.json`),
    JSON.stringify(meta, null, 2),
    "utf8"
  );
}

function queueAppPlayerDownload(context, page, outDir, fileBase, info) {
  if (!APP_PLAYER_ENABLED || !info || !info.src) return;
  const baseUrl = page.url();
  console.log(`  [app_player] фоновая выгрузка: ${fileBase}`);
  backgroundTasks.push(
    runAppPlayerJob(context, baseUrl, outDir, fileBase, info).catch((e) =>
      console.warn(`  [app_player] ${fileBase}:`, e.message || e)
    )
  );
}

/** Видео + встроенное приложение app_player для одного кадра (метаданные снимаются сразу). */
async function queueSlideMediaArtifacts(context, page, outDir, fileBase, cfg) {
  queueSlideVideoDownload(
    context,
    page,
    outDir,
    fileBase,
    await getSlideVideoInfo(page, cfg),
    cfg
  );
  queueAppPlayerDownload(
    context,
    page,
    outDir,
    fileBase,
    await getAppPlayerInfo(page, cfg)
  );
}

async function main() {
  loadDotEnv(ROOT);
  const cfg = createMeshConfig();
  const deepConfig = resolveAppPlayerDeepConfig();
  const captureSessionStartAt = new Date().toISOString();
  lessonManifestFrames.length = 0;

  fs.mkdirSync(OUT_DIR, { recursive: true });
  if (SESSION_UNIFIED) {
    console.log(`Единая сессия: ${sessionId}`);
    console.log(`База урока: ${BASE_OUT_DIR}`);
  }

  const profileDir = path.join(ROOT, "mesh-chrome-profile");
  fs.mkdirSync(profileDir, { recursive: true });

  /** `chrome` — системный Google Chrome; `chromium` — браузер из npx playwright install chromium */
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
  backgroundTasks.length = 0;
  videoLessonIndexEntries.length = 0;
  await openLessonAndAuthenticate(page, cfg);
  console.log("Заголовок:", await page.title());

  await page
    .waitForSelector(cfg.SLIDE_ITEM, { timeout: 60000 })
    .catch(() =>
      console.warn(
        "Превью слайдов в левой колонке не появились за 60 с — продолжаю (возможен сбой на части фрагментов)."
      )
    );

  // С первого фрагмента
  for (let i = 1; i <= TOTAL_FRAGMENTS; i++) {
    const num = pad2(i);
    console.log(`Фрагмент ${i} / ${TOTAL_FRAGMENTS}`);

    await page.waitForTimeout(WAIT_MS);

    const items = await page.$$(`${cfg.LEFT_PANEL} ${cfg.SLIDE_ITEM}`);
    if (items.length < 2) {
      console.warn(`  Мало превью слайдов (${items.length}), делаю скрин основной области (+ карусель если есть)`);
      await screenshotMainStageCarousel(
        page,
        context,
        OUT_DIR,
        "slide",
        i,
        cfg,
        deepConfig
      );
      await writeStudentFragmentText(page, OUT_DIR, i, cfg);
    } else {
      // Студент — первый превью в левой колонке
      await items[0].click({ timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(WAIT_MS);

      const subSteps = await countCarouselSteps(page, cfg);
      if (cfg.CAROUSEL_ENABLED && subSteps > 1) {
        console.log(`  Карусель в фрагменте: ${subSteps} подшагов (студент)`);
      }
      await screenshotMainStageCarousel(
        page,
        context,
        OUT_DIR,
        "slide",
        i,
        cfg,
        deepConfig
      );
      await writeStudentFragmentText(page, OUT_DIR, i, cfg);

      // Преподаватель — второй превью
      const items2 = await page.$$(`${cfg.LEFT_PANEL} ${cfg.SLIDE_ITEM}`);
      if (items2[1]) {
        await items2[1].click({ timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(WAIT_MS);
        const subSc = await countCarouselSteps(page, cfg);
        if (cfg.CAROUSEL_ENABLED && subSc > 1) {
          console.log(`  Карусель в фрагменте: ${subSc} подшагов (преподаватель)`);
        }
        await screenshotMainStageCarousel(
          page,
          context,
          OUT_DIR,
          "scenario",
          i,
          cfg,
          deepConfig
        );
      }
    }

    if (i < TOTAL_FRAGMENTS) {
      const next = await page.$(cfg.STAGE_NEXT);
      if (!next) {
        console.error("Не найден", cfg.STAGE_NEXT);
        break;
      }
      const disabled = await next.evaluate((el) =>
        el.classList.contains("styles_changeStageBtnDisabled__4A-hM")
      );
      if (disabled) {
        console.warn("Кнопка «вперёд» отключена — конец.");
        break;
      }
      await next.click();
    }
  }

  if (backgroundTasks.length > 0) {
    console.log(
      `Ожидание фоновых задач: видео, app_player и т.д. (${backgroundTasks.length})…`
    );
    await Promise.allSettled(backgroundTasks);
  } else {
    console.log(
      "Фоновых задач не было: на кадрах не найдены video/app_player или отключено (MESH_VIDEO / MESH_APP_PLAYER)."
    );
  }

  writeVideosIndexJson(OUT_DIR, cfg);

  const manifestPayload = {
    version: 1,
    sessionId,
    sessionUnified: SESSION_UNIFIED,
    baseOutDir: BASE_OUT_DIR,
    sessionRoot: OUT_DIR,
    lessonUrl: cfg.LESSON_URL,
    capturedAt: captureSessionStartAt,
    generatedAt: new Date().toISOString(),
    frames: lessonManifestFrames,
  };
  fs.writeFileSync(
    path.join(OUT_DIR, "lesson_manifest.json"),
    JSON.stringify(manifestPayload, null, 2),
    "utf8"
  );
  console.log(
    `  [урок] манифест: ${posixRel(OUT_DIR, path.join(OUT_DIR, "lesson_manifest.json"))}`
  );

  await context.close();
  console.log("Готово. Файлы в:", OUT_DIR);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
