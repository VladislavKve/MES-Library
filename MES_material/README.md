# Материалы МЭШ — ДУП.05 «Визуальное программирование»

Общий обзор проекта, установка и безопасность: **[README.md в корне репозитория](../README.md)**. Ниже — детали иерархии каталогов и расширенный список переменных окружения.

## Иерархия

`Визуальное_программирование/Урок_<название>/`

По умолчанию **`npm run capture:knime`** пишет снимок урока в подкаталог **`session_<дата-время>/`** внутри `MESH_OUT_DIR` (или пути по умолчанию выше), чтобы одна папка содержала скрины, текст, видео, лёгкий и глубокий `app_player` и **`lesson_manifest.json`**. Отключить подкаталог сессии и писать прямо в корень урока: **`MESH_SESSION_UNIFIED=0`**.

Внутри `session_*` (или плоского корня при `MESH_SESSION_UNIFIED=0`):

- `lesson_manifest.json` — хронологический список кадров: `fileBase`, роль (студент/преподаватель), пути к PNG, TXT, каталогу видео, лёгкому и глубокому `app_player`.
- `app_player/<fileBase>/` — глубокий дамп iframe (текст, DOM, подслайды «Далее», см. [`tools/mesh_app_player_deep.mjs`](../tools/mesh_app_player_deep.mjs)).
- `slide_XX.png` — слайд для **студентов** (первое превью в левой панели, класс `styles_slideItem__HVYbr` + активный ряд).
- `scenario_XX.png` — материал для **преподавателя** (второе превью в той же колонке).
- `slide_XX.txt` — текст из области `styles_content__XXQ89` **для каждого фрагмента** (при карусели — блоки `--- подшаг N ---`). Если в DOM нет текста — заглушка со ссылкой на PNG.
- `MESH_TEXT_MAX=3` — сохранять `.txt` только для фрагментов 1…3 (быстрый прогон).

## Автоматический сбор

Из корня проекта:

```bash
npm install
npx playwright install chromium
npm run capture:knime
```

Переменные единого захвата (дополнительно к списку ниже):

| Переменная | Назначение |
|------------|------------|
| `MESH_SESSION_UNIFIED=0` | Не создавать `session_<время>/`, писать файлы прямо в `MESH_OUT_DIR` (как раньше) |
| `MESH_APP_PLAYER_DEEP=0` | Не делать глубокий дамп `app_player` на каждом кадре (быстрее; лёгкий GET+meta по-прежнему в фоне, если не отключён `MESH_APP_PLAYER`) |
| `MESH_APP_PLAYER_DEEP_ROLES` | `student` (по умолчанию) — deep только для `slide_*`; `all` — также для `scenario_*` |

### Пробник видео (без скриншотов)

Сухой прогон: те же фрагменты и подшаги карусели, сбор всех URL из `<video>` / `<source>` / `poster` и проверка `GET` через `context.request`. В консоль — краткие строки; полный отчёт — в JSON.

```bash
npm run probe:videos
```

- По умолчанию отчёт: `MES_material/video_probe_report.json` (переопределение: **`MESH_PROBE_REPORT`**).
- Только студент; второе превью (преподаватель): **`MESH_PROBE_SCENARIO=1`**.
- Сохранять успешные ответы с `video/*` в файлы: **`MESH_PROBE_SAVE_DIR=/путь/к/каталогу`**.
- Таймаут одного запроса: **`MESH_PROBE_TIMEOUT_MS`** (иначе как у видео: `MESH_VIDEO_DOWNLOAD_TIMEOUT_MS`).

### Пробник встроенного приложения (`iframe` / `app_player`)

**Основной путь:** глубокий дамп встроен в **`npm run capture:knime`** (каталог `app_player/<fileBase>/` внутри `session_*`, см. выше). Общая логика — в [`tools/mesh_app_player_deep.mjs`](../tools/mesh_app_player_deep.mjs).

**Отдельный диагностический прогон** (только `app_player`, без полного урока): вывод в **`analysis/mesh_app_player/run_*/`**, см. [`analysis/mesh_app_player/README.md`](../analysis/mesh_app_player/README.md).

```bash
npm run probe:app-player
# только фрагмент 9:
MESH_APP_PROBE_ONLY_FRAGMENTS=9 npm run probe:app-player
```

Откроется окно браузера с профилем в `mesh-chrome-profile/` (сессия сохраняется между запусками).

### Авторизация

1. **Авто-вход** (страница `login.mos.ru`): задайте переменные **`MESH_EMAIL`** и **`MESH_PASSWORD`** (или `MESH_LOGIN` / `MESH_PASS`). Пароль **не храните в репозитории** — только в окружении или в локальном `.env` (файл `.env` в `.gitignore`).

   ```bash
   export MESH_EMAIL="ваш@email.ru"
   export MESH_PASSWORD="***"
   npm run capture:knime
   ```

   Образец без секретов: [`.env.example`](../.env.example). Файл [`.env`](../.env) в корне подхватывается скриптом автоматически (если переменные ещё не заданы в shell).

2. Если автоматический вход не сработал (капча, 2FA, смена формы) — скрипт **ждёт ручной вход** в том же окне, пока не появится интерфейс урока (левая панель с превью). Время ожидания: **`MESH_AUTH_MANUAL_TIMEOUT_MS`** (по умолчанию 15 минут).

Системный Google Chrome (если нужен именно он):

```bash
MESH_CHANNEL=chrome npm run capture:knime
```

Переменные окружения (опционально):

- `MESH_LESSON_URL` — ссылка на урок (`.../management?...`).
- `MESH_OUT_DIR` — каталог сохранения.
- `MESH_TOTAL` — число фрагментов (по умолчанию 72).
- `MESH_CHANNEL` — `chromium` (по умолчанию) или `chrome`.
- `MESH_HEADLESS=1` — без окна (только если уже авторизованы в профиле).
- `MESH_WAIT_MS` — пауза после клика, мс (по умолчанию 1200).
- `MESH_TEXT_MAX` — если задано число, сохранять `slide_XX.txt` только для фрагментов с 1 по N (по умолчанию — **все** 72).
- `MESH_EMAIL` / `MESH_PASSWORD` — автоматический вход на `login.mos.ru` (альтернативные имена: `MESH_LOGIN` / `MESH_PASS`).
- `MESH_AUTH_MANUAL_TIMEOUT_MS` — сколько ждать ручной авторизации, мс (по умолчанию 900000).

## Навигация по уроку (интерфейс МЭШ)

Скрипт переключает фрагменты так же, как панель урока:

- Следующий фрагмент: `#stage-arrow-right`
- Предыдущий: `#stage-arrow-left`

## Соответствие превью в левой колонке

- **Первое** `div.styles_slideItem__HVYbr` в `div.styles_leftPanel__U4m7x` — слайд для **студентов** → `slide_XX.png`.
- **Второе** — для **преподавателя** → `scenario_XX.png`.

Основная область для скрина и извлечения текста: `div.styles_content__XXQ89`.

## Интерактивные слайды (карусель внутри фрагмента)

Часть фрагментов — не один экран, а **несколько подшагов** (Slick-слайдер внутри `div#slide`):

| Элемент | Назначение |
|--------|------------|
| `div#slide` | Корень области презентации |
| `div.styles_article__h7lEU.styles_isDemonstrationMode__i2xmh` | Статья / демонстрационный режим |
| `#next-arrow`, `#prev-arrow` | Вперёд / назад по подшагам |
| `ul.styles_dots__MHVR8` | Точки-индикаторы (число точек = число подшагов) |

Скрипт [`tools/capture_mesh_lesson.mjs`](../tools/capture_mesh_lesson.mjs):

- Если в `div#slide` **больше одной** точки в `ul.styles_dots__MHVR8`, сохраняются файлы вида `slide_05_01.png`, `slide_05_02.png`, … и то же для `scenario_XX_YY.png`.
- Если подшаг один — по-прежнему `slide_05.png` / `scenario_05.png`.
- Текст в `slide_XX.txt` собирается **со всех подшагов** карусели (блоки `--- подшаг N ---`).

Переменные окружения (опционально):

- `MESH_CAROUSEL=0` — не разворачивать карусель, один скрин как раньше.
- `MESH_SLIDE_ROOT` — по умолчанию `div#slide`.
- `MESH_CAROUSEL_DOTS` — селектор элементов-точек (по умолчанию `div#slide ul.styles_dots__MHVR8 li`).
- `MESH_CAROUSEL_NEXT` / `MESH_CAROUSEL_PREV` / `MESH_CAROUSEL_FIRST_DOT` — стрелки и первая точка.
- `MESH_CAROUSEL_STEP_MS` — пауза после клика по карусели (мс).

## Видео внутри слайда (`div#slide video`)

Если внутри `div#slide` есть `<video>` (в т.ч. блок с `videoViewArea`, постер с preview):

- Сразу после скриншота снимаются **метаданные** (`src`, `<source>`, `poster`) и ставится **фоновая загрузка** по HTTP(S) через `context.request` (с куками сессии). Основной цикл **не ждёт** окончания скачивания и переходит к следующим фрагментам.
- В **конце** прогона скрипт **ждёт** завершения всех фоновых задач, затем закрывает браузер.

Структура по умолчанию (префикс = имя скрина без `.png`, например `slide_12` или `slide_12_01`):

Каталог **`MESH_VIDEO_SUBDIR`** внутри `MESH_OUT_DIR` (по умолчанию имя каталога `videos`):

- `videos/slide_12/source.mp4` — ролик (расширение по URL / `Content-Type`);
- `videos/slide_12/poster.png` (или `.jpg` / …) — постер;
- `videos/slide_12/meta.json` — метаданные скачивания, `lessonUrl`, `capturedAt`, поле **`transcript`**: `{ "status": "pending", "segments": [] }` (заготовка под ASR);
- `videos/slide_12/transcript.placeholder.json` — тот же контракт сегментов для отдельного пайплайна; после распознавания сюда или в производный файл пишутся элементы вида **`{ "start": 0.0, "end": 2.5, "text": "…" }`** (время в секундах) — удобно для ссылок на фрагменты видео на будущем сайте;
- `videos/index.json` — список клипов с относительными путями (`id`, `dir`, `video`, `poster`, `transcript`, `meta`).

Плоский **старый** вариант (всё рядом со скринами в корне `MESH_OUT_DIR`): задайте **`MESH_VIDEO_LEGACY_FLAT=1`** — тогда `slide_12_video.mp4`, `slide_12_poster.png`, `slide_12_video.meta.json` (без подпапок и без `index.json` от видео).

Ограничения:

- **`blob:`** — из Node не скачиваем; остаются скрин и постер, в meta пометка.
- **HLS (.m3u8)** — не собирается в один файл без `ffmpeg`; URL пишется в meta.

Ролики МЭШ часто задаются как **`<video><source src="/system/atomic_objects/.../file.mp4">`** — относительный путь скрипт превращает в полный URL (`https://uchebnik.mos.ru/system/...`) и качает с теми же куками, что и урок.

Если в конце прогона **«Фоновых задач не было»** — на кадре не найден ни один `<video>` / `<source src>` в `#slide` или в `styles_content__XXQ89`, либо отключено `MESH_VIDEO=0`. Раньше брался только **первый** `<video>` на слайде; сейчас перебираются **все** и выбирается вариант с лучшим `source` (mp4, `/transcoded/` и т.д.).

Переменные:

- `MESH_VIDEO=0` — не детектировать и не качать видео.
- `MESH_VIDEO_IN_SLIDE` — селектор относительно корня слайда и области контента (по умолчанию `video`).
- `MESH_VIDEO_DOWNLOAD_TIMEOUT_MS` — таймаут одного запроса (по умолчанию 600000).
- `MESH_VIDEO_SUBDIR` — имя каталога для вложенных роликов (по умолчанию `videos`).
- `MESH_VIDEO_LEGACY_FLAT=1` — сохранять видео плоско в корне вывода, как раньше.

Транскрибация голоса **не встроена**: после скачивания можно отдельно прогнать ffmpeg + Whisper (или другой ASR) и заполнить `segments` в `transcript.placeholder.json` или заменить файл на `transcript.json` и обновить ссылки в своём фронтенде.

## Встроенное приложение в слайде (`iframe` → `/app_player/…`)

Интерактивные блоки (тесты, проигрыватели заданий) часто встроены как:

`iframe[src="/app_player/661886"]` внутри `div#slide` (обёртки `styles_availableMaterialWrapper__RkNqD`, `styles_appAtomic__dKoEi`).

Скрипт после каждого скрина кадра:

1. Ищет в `div#slide` iframe, у которого `src` содержит **`app_player`** (строка настраивается).
2. Ставит в **фон**:  
   - HTTP GET полного URL приложения → `*_app_player.html` (как правило оболочка SPA);  
   - опционально открывает **новую вкладку** с тем же URL (куки как у урока) и сохраняет **`*_app_standalone.png`** после короткой паузы (чтобы подгрузился интерфейс).
3. Пишет **`*_app.meta.json`**: абсолютный URL, `title` iframe, числовой id из пути, подсказки по атрибутам предков.

Переменные:

- `MESH_APP_PLAYER=0` — не обрабатывать.
- `MESH_APP_PLAYER_MATCH` — подстрока в `src` (по умолчанию `app_player`).
- `MESH_APP_PLAYER_REQ_TIMEOUT_MS` — таймаут GET HTML (по умолчанию 120000).
- `MESH_APP_PLAYER_PAGE_TIMEOUT_MS` — таймаут `goto` отдельной вкладки (по умолчанию 120000).
- `MESH_APP_PLAYER_SCREENSHOT=0` — не открывать вкладку и не делать `*_app_standalone.png` (только HTML + meta).
- `MESH_APP_PLAYER_SCREEN_FULL=1` — полностраничный скриншот вкладки приложения.
