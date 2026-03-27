/**
 * Общая конфигурация и хелперы для capture_mesh_lesson.mjs и probe_mesh_videos.mjs
 */

import fs from "fs";
import path from "path";

export function loadDotEnv(root) {
  const p = path.join(root, ".env");
  if (!fs.existsSync(p)) return;
  const text = fs.readFileSync(p, "utf8");
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq === -1) continue;
    const key = t.slice(0, eq).trim();
    let val = t.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
}

export function pad2(n) {
  return String(n).padStart(2, "0");
}

export function createMeshConfig() {
  const slideRoot = process.env.MESH_SLIDE_ROOT || "div#slide";
  return {
    LESSON_URL:
      process.env.MESH_LESSON_URL ||
      "https://uchebnik.mos.ru/composer3/lesson/3004823/management?teacher_id=1002843933&group_id=",
    LEFT_PANEL: process.env.MESH_LEFT_PANEL || "div.styles_leftPanel__U4m7x",
    SLIDE_ITEM: process.env.MESH_SLIDE_ITEM || "div.styles_slideItem__HVYbr",
    STAGE_NEXT: process.env.MESH_STAGE_NEXT || "#stage-arrow-right",
    MAIN_STAGE: process.env.MESH_MAIN_STAGE || "div.styles_content__XXQ89",
    SLIDE_ROOT: slideRoot,
    CAROUSEL_DOTS:
      process.env.MESH_CAROUSEL_DOTS ||
      `${slideRoot} ul.styles_dots__MHVR8 li`,
    CAROUSEL_NEXT: process.env.MESH_CAROUSEL_NEXT || "#next-arrow",
    CAROUSEL_FIRST_DOT:
      process.env.MESH_CAROUSEL_FIRST_DOT ||
      `${slideRoot} ul.styles_dots__MHVR8 li:first-child button`,
    CAROUSEL_ENABLED: process.env.MESH_CAROUSEL !== "0",
    CAROUSEL_STEP_MS: Number(process.env.MESH_CAROUSEL_STEP_MS || 500),
    VIDEO_IN_SLIDE: process.env.MESH_VIDEO_IN_SLIDE || "video",
    VIDEO_ENABLED: process.env.MESH_VIDEO !== "0",
    VIDEO_DOWNLOAD_TIMEOUT_MS: Number(
      process.env.MESH_VIDEO_DOWNLOAD_TIMEOUT_MS || 600000
    ),
    /** Подкаталог внутри OUT_DIR для роликов: videos/slide_08/… */
    VIDEO_SUBDIR: process.env.MESH_VIDEO_SUBDIR || "videos",
    /** 1 — старый плоский вид: slide_XX_video.mp4 в OUT_DIR */
    VIDEO_LEGACY_FLAT: process.env.MESH_VIDEO_LEGACY_FLAT === "1",
    AUTH_MANUAL_TIMEOUT_MS: Number(
      process.env.MESH_AUTH_MANUAL_TIMEOUT_MS || 900000
    ),
    PROBE_TIMEOUT_MS: Number(
      process.env.MESH_PROBE_TIMEOUT_MS ||
        process.env.MESH_VIDEO_DOWNLOAD_TIMEOUT_MS ||
        120000
    ),
  };
}

export function absoluteUrl(page, raw) {
  if (!raw || typeof raw !== "string") return null;
  const t = raw.trim();
  if (!t || t.startsWith("blob:") || t.startsWith("data:")) return null;
  try {
    return new URL(t, page.url()).href;
  } catch {
    return null;
  }
}

export async function lessonUiReady(page, cfg) {
  try {
    await page.waitForSelector(cfg.LEFT_PANEL, {
      state: "visible",
      timeout: 2500,
    });
    const items = await page.$$(`${cfg.LEFT_PANEL} ${cfg.SLIDE_ITEM}`);
    return items.length >= 1;
  } catch {
    return false;
  }
}

export function isMosLoginUrl(url) {
  return /login\.mos\.ru|passport\.mos\.ru/i.test(url || "");
}

export async function maybePickMoscowRegion(page) {
  try {
    const m = page.getByRole("listitem", { name: /^Москва$/ });
    if (await m.isVisible({ timeout: 2500 })) {
      await m.click();
      await page.waitForTimeout(600);
      console.log("Выбран регион: Москва");
    }
  } catch {
    /* ignore */
  }
}

export async function tryMosPasswordLogin(page, email, password) {
  console.log("Пробую автоматический вход (MESH_EMAIL / MESH_PASSWORD)…");
  await page.waitForTimeout(800);

  let filled = false;
  try {
    const loginBox = page.getByRole("textbox", {
      name: /Телефон|почта|СНИЛС|электронн/i,
    });
    await loginBox.waitFor({ state: "visible", timeout: 12000 });
    await loginBox.fill(email);
    filled = true;
  } catch {
    const alt = page.locator(
      'input[type="email"], input[type="text"][name*="login" i], form input[type="text"]:not([type="hidden"])'
    );
    const first = alt.first();
    if (await first.isVisible({ timeout: 3000 }).catch(() => false)) {
      await first.fill(email);
      filled = true;
    }
  }
  if (!filled) throw new Error("Поле логина не найдено");

  try {
    await page.getByRole("textbox", { name: /Пароль/i }).fill(password);
  } catch {
    await page.locator('input[type="password"]').first().fill(password);
  }

  const submit = page.getByRole("button", { name: /^Войти$/ });
  if (await submit.isVisible({ timeout: 3000 }).catch(() => false)) {
    await submit.click();
  } else {
    await page.locator('button:has-text("Войти")').first().click();
  }

  await page.waitForTimeout(4000);
}

export async function openLessonAndAuthenticate(page, cfg) {
  console.log("Открываю материал:", cfg.LESSON_URL);
  await page.goto(cfg.LESSON_URL, {
    waitUntil: "domcontentloaded",
    timeout: 120000,
  });
  await page.waitForTimeout(1500);
  await maybePickMoscowRegion(page);

  if (await lessonUiReady(page, cfg)) {
    console.log("Материал доступен (сессия уже есть).");
    return;
  }

  const email = process.env.MESH_EMAIL || process.env.MESH_LOGIN;
  const password = process.env.MESH_PASSWORD || process.env.MESH_PASS;

  if (email && password && isMosLoginUrl(page.url())) {
    try {
      await tryMosPasswordLogin(page, email, password);
    } catch (e) {
      console.warn("Автовход не удался:", e.message || e);
    }
    await page.goto(cfg.LESSON_URL, {
      waitUntil: "domcontentloaded",
      timeout: 120000,
    }).catch(() => {});
    await page.waitForTimeout(2000);
    await maybePickMoscowRegion(page);
  }

  if (await lessonUiReady(page, cfg)) {
    console.log("Материал открыт после входа.");
    return;
  }

  if (!isMosLoginUrl(page.url()) && email && password) {
    const loginLink = page.getByRole("button", { name: /Войти/i }).first();
    if (await loginLink.isVisible({ timeout: 4000 }).catch(() => false)) {
      await loginLink.click();
      await page.waitForTimeout(2000);
      await maybePickMoscowRegion(page);
      if (isMosLoginUrl(page.url())) {
        try {
          await tryMosPasswordLogin(page, email, password);
        } catch (e) {
          console.warn("Автовход (через «Войти») не удался:", e.message || e);
        }
        await page.goto(cfg.LESSON_URL, {
          waitUntil: "domcontentloaded",
          timeout: 120000,
        }).catch(() => {});
        await page.waitForTimeout(2000);
      }
    }
  }

  if (await lessonUiReady(page, cfg)) {
    console.log("Материал открыт.");
    return;
  }

  const minutes = Math.round(cfg.AUTH_MANUAL_TIMEOUT_MS / 60000);
  console.warn(
    `\n[!] Требуется авторизация.\n` +
      `    Задайте в окружении MESH_EMAIL и MESH_PASSWORD для автоматического входа на login.mos.ru,\n` +
      `    или войдите вручную в открытом окне. Ожидание до ~${minutes} мин…\n`
  );

  await page.waitForSelector(cfg.LEFT_PANEL, {
    timeout: cfg.AUTH_MANUAL_TIMEOUT_MS,
  });

  await page.goto(cfg.LESSON_URL, {
    waitUntil: "networkidle",
    timeout: 120000,
  }).catch(() => {});

  await page.waitForSelector(cfg.LEFT_PANEL, { timeout: 120000 });
}

export async function countCarouselSteps(page, cfg) {
  if (!cfg.CAROUSEL_ENABLED) return 1;
  try {
    const n = await page.$$eval(cfg.CAROUSEL_DOTS, (lis) => lis.length);
    return typeof n === "number" && n > 0 ? n : 1;
  } catch {
    return 1;
  }
}

export async function carouselGoFirst(page, cfg) {
  const first = await page.$(cfg.CAROUSEL_FIRST_DOT);
  if (first) {
    await first.click({ timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(cfg.CAROUSEL_STEP_MS);
  }
}

export async function carouselClickNext(page, cfg) {
  const next = await page.$(cfg.CAROUSEL_NEXT);
  if (!next) return false;
  const ok = await next.evaluate((el) => {
    const arrow = el.closest(".slick-arrow") || el;
    if (arrow && arrow.classList.contains("slick-disabled")) return false;
    const op = parseFloat(window.getComputedStyle(el).opacity || "1");
    return op > 0.05;
  });
  if (!ok) return false;
  await next.click({ timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(cfg.CAROUSEL_STEP_MS);
  return true;
}

/** Как в capture: «лучший» набор для загрузки одного ролика. */
export async function getSlideVideoInfo(page, cfg) {
  if (!cfg.VIDEO_ENABLED) return null;
  try {
    /** Один аргумент: Playwright evaluate(fn, arg) — не два отдельных, иначе videoTag = undefined. */
    return await page.evaluate(
      ([slideRoot, mainStage, videoTag]) => {
        const rootSelectors = [slideRoot, mainStage];
        function sourceList(vid) {
          return [...vid.querySelectorAll("source")].map((s) => {
            const fromAttr = (s.getAttribute("src") || "").trim();
            const fromProp = (s.src || "").trim();
            const src = fromAttr || fromProp;
            return {
              src,
              type: (s.getAttribute("type") || "").trim(),
            };
          }).filter((x) => x.src);
        }
        function score(entry) {
          let sc = 0;
          for (const s of entry.sources) {
            const u = s.src;
            if (/\.mp4(\?|$)/i.test(u)) sc += 12;
            else if (/\.webm/i.test(u)) sc += 10;
            else if (/\/transcoded\//i.test(u)) sc += 8;
            else if (u.startsWith("/") || u.startsWith("http")) sc += 4;
          }
          if (entry.poster) sc += 1;
          const vs = entry.src || "";
          if (vs && !vs.startsWith("blob:")) sc += 3;
          return sc;
        }
        function packVideo(vid) {
          return {
            src: (vid.currentSrc || vid.src || "").trim(),
            sources: sourceList(vid),
            poster: (vid.getAttribute("poster") || "").trim(),
          };
        }

        let best = null;
        let bestScore = -1;

        for (const sel of rootSelectors) {
          const root = document.querySelector(sel);
          if (!root) continue;

          for (const vid of root.querySelectorAll(videoTag)) {
            const p = packVideo(vid);
            if (!p.sources.length && !p.src && !p.poster) continue;
            const sc = score(p);
            if (sc > bestScore) {
              bestScore = sc;
              best = p;
            }
          }

          for (const s of root.querySelectorAll("source[src]")) {
            const fromAttr = (s.getAttribute("src") || "").trim();
            const fromProp = (s.src || "").trim();
            const src = fromAttr || fromProp;
            if (!src) continue;
            const p = {
              src: "",
              sources: [{ src, type: (s.getAttribute("type") || "").trim() }],
              poster: "",
            };
            const sc = score(p);
            if (sc > bestScore) {
              bestScore = sc;
              best = p;
            }
          }
        }

        if (!best || (!best.sources.length && !best.src && !best.poster))
          return null;
        return best;
      },
      [cfg.SLIDE_ROOT, cfg.MAIN_STAGE, cfg.VIDEO_IN_SLIDE]
    );
  } catch {
    return null;
  }
}

/**
 * Все медиа-URL для отчёта probe (каждый source, videoSrc, poster; «осиротевшие» source).
 */
export async function collectAllVideoMediaEntries(page, cfg) {
  return page.evaluate(
    ([slideRoot, mainStage, videoTag]) => {
      const list = [];
      /** Один <video> может входить и в #slide, и в MAIN_STAGE — не дублируем. */
      const seenVideos = new Set();
      const seenOrphanSources = new Set();

      for (const sel of [slideRoot, mainStage]) {
        const root = document.querySelector(sel);
        if (!root) continue;
        let vi = 0;
        for (const vid of root.querySelectorAll(videoTag)) {
          if (seenVideos.has(vid)) continue;
          seenVideos.add(vid);
          vi++;
          for (const s of vid.querySelectorAll("source")) {
            const raw = (s.getAttribute("src") || s.src || "").trim();
            if (raw)
              list.push({
                rootSel: sel,
                videoIndex: vi,
                kind: "source",
                raw,
                type: (s.getAttribute("type") || "").trim(),
              });
          }
          const vs = (vid.currentSrc || vid.src || "").trim();
          if (vs)
            list.push({
              rootSel: sel,
              videoIndex: vi,
              kind: "videoSrc",
              raw: vs,
              type: "",
            });
          const poster = (vid.getAttribute("poster") || "").trim();
          if (poster)
            list.push({
              rootSel: sel,
              videoIndex: vi,
              kind: "poster",
              raw: poster,
              type: "",
            });
        }
        let oi = 0;
        for (const s of root.querySelectorAll("source[src]")) {
          if (seenOrphanSources.has(s)) continue;
          const raw = (s.getAttribute("src") || s.src || "").trim();
          if (!raw) continue;
          if (s.closest("video")) continue;
          seenOrphanSources.add(s);
          oi++;
          list.push({
            rootSel: sel,
            videoIndex: -1,
            kind: "orphanSource",
            orphanIndex: oi,
            raw,
            type: (s.getAttribute("type") || "").trim(),
          });
        }
      }
      return list;
    },
    [cfg.SLIDE_ROOT, cfg.MAIN_STAGE, cfg.VIDEO_IN_SLIDE]
  );
}
