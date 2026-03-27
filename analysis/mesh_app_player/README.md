# Дампы `app_player` (не учебные материалы)

Сюда скрипт **`npm run probe:app-player`** пишет отдельный прогон в подкаталог `run_YYYY-MM-DDTHH-MM-SS/`.

Общая реализация дампа (вложенные iframe, навигация «Далее» по подслайдам) вынесена в **[`tools/mesh_app_player_deep.mjs`](../../tools/mesh_app_player_deep.mjs)**. Основной **`npm run capture:knime`** при единой сессии пишет те же артефакты в **`MESH_OUT_DIR/session_*/app_player/<fileBase>/`** рядом со скринами и видео; этот каталог `analysis/mesh_app_player/` — для изолированной диагностики без полного прохода урока.

## Зачем

В уроке встречаются iframe вроде `/app_player/661886`: контент внутри **не виден** родительскому DOM. Этот пробник сохраняет скриншоты, текст и ссылки из **frame** (если тот же origin), сырой HTML по GET, оболочку слайда — для разбора интерактивов (пазлы, кнопки «Далее» и т.д.).

## Запуск

```bash
npm run probe:app-player
```

Быстрый тест только фрагмента 9:

```bash
MESH_APP_PROBE_ONLY_FRAGMENTS=9 npm run probe:app-player
```

## Переменные

| Переменная | Назначение |
|------------|------------|
| `MESH_APP_PROBE_DIR` | Корень (по умолчанию этот каталог) |
| `MESH_APP_PROBE_NO_RUN_SUBDIR=1` | Писать прямо в `MESH_APP_PROBE_DIR`, без `run_*` |
| `MESH_APP_PROBE_ONLY_FRAGMENTS` | Например `9` или `8,9,10` — снимать только эти фрагменты (навигация по уроку всё равно полная) |
| `MESH_APP_PROBE_MAX_HTML` | Лимит байт для `iframe_*_dom_outer.html` (по умолчанию 2000000) |
| `MESH_APP_PROBE_IFRAME_WAIT_MS` | Пауза перед съёмом iframe (мс, по умолчанию 2500) |
| `MESH_APP_PROBE_NEST_DEPTH` | Глубина обхода вложенных `iframe` внутри app_player (по умолчанию 5) |
| `MESH_APP_PROBE_APP_TRANSITION_MS` | Пауза после клика «Далее» во вложенном `app_player` (мс, по умолчанию 800) |
| `MESH_APP_PROBE_APP_SLIDES_MAX` | Верхний лимит числа подслайдов во вложенном плеере (по умолчанию 50) |
| `MESH_APP_PLAYER_MATCH` | Подстрока в `src` (по умолчанию `app_player`) |

**Почему мало текста в первом прогоне:** `/app_player/ID` отдаёт оболочку с **вторым** iframe (`/system_2/.../sandbox/...`). Скрипт теперь рекурсивно обходит `frame.childFrames()` и пишет файлы `iframe_0_nest_0_*`. Прямой GET по URL `/app_player/...` без контекста урока часто даёт страницу «Доступ запрещён» — это нормально; полезны снимок элемента и дамп из живого frame.

Профиль браузера тот же: `mesh-chrome-profile/`.

## Структура прогона

- `run_index.json` — список папок, где реально был найден `app_player`
- `slide_XX/` или `slide_XX_YY/` (подшаг карусели):
  - `meta.json` — контекст, список iframe, результаты дампа
  - `main_stage.png`, `slide_root.png`
  - `iframe_N_element.png` — скрин элемента iframe
  - `iframe_N_inner_text.txt`, `iframe_N_links.json`, `iframe_N_scripts.json`
  - `iframe_N_dom_outer.html` — обрезка по лимиту
  - `iframe_N_fetched.html` — ответ GET по абсолютному URL приложения
  - `iframe_N_nest_0_step_01_*` ... `iframe_N_nest_0_step_KK_*` — дампы каждого подслайда внутри вложенного sandbox iframe:
    `inner_text.txt`, `links.json`, `scripts.json`, `dom_outer.html`, `screenshot.png`
  - `iframe_N_nest_0_step_KK_quiz_fragment.html` — отдельный HTML-фрагмент интерактива/квиза, если он обнаружен

В `meta.json` для такого iframe пишется `appPlayerSlideNavigation` и дублируется `innerTree.children[0].steps`:
- `step`
- `pageLabel`
- `innerTextChars`
- `domBytesWritten`
- `screenshot`
- `quizLike`
- `quizFragmentFile`

Ручные скрины с экрана можно класть рядом в ту же папку `run_*` с префиксом `manual_` — скрипт их не трогает.
