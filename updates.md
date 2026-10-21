# Журнал изменений

## 2026-10-21: Разделение JS-представлений и CSS

### Что изменено

Монолитный `css/styles.css` разделён на общие таблицы стилей и стили отдельных экранов. Каждый экран теперь хранит JS и CSS рядом, в собственной папке внутри `js/views/`.

```text
css/
  app.css          # главный CSS-агрегатор
  base.css         # reset, темы, базовые настройки и scrollbar
  layout.css       # оболочка приложения, навигация и статусбар
  shared.css       # общие кнопки, формы, карточки и раскладка view
  overlays.css     # модальные окна, уведомления, палитра, режим фокуса
  responsive.css   # адаптивные правила и reduced motion
js/views/
  editor/
    editor.js
    editor.css
  structure/
    structure.js
    structure.css
  characters/
    characters.js
    characters.css
  notes/
    notes.js
    notes.css
  reader/
    reader.js
    reader.css
  dashboard/
    dashboard.js
    dashboard.css
  versions/
    versions.js
    versions.css
```

### Подключение стилей

В `index.html` вместо монолита подключён `css/app.css`. Это агрегатор: он импортирует общие файлы, CSS экранов и адаптивные правила. Например:

```css
@import "./base.css";
@import "../js/views/editor/editor.css";
@import "./responsive.css";
```

Общие стили загружаются раньше экранных, а `responsive.css` — последним, чтобы адаптивные переопределения сохраняли приоритет.

### Пути JS-модулей

Импорт экрана в `js/main.js` обновлён вместе с его перемещением:

```js
// Было
import * as Editor from './views/editor.js';

// Стало
import * as Editor from './views/editor/editor.js';
```

Так как файл экрана переместился на уровень глубже, его импорты общих модулей теперь идут через `../../`:

```js
// Было в js/views/editor.js
import { store } from '../store.js';

// Стало в js/views/editor/editor.js
import { store } from '../../store.js';
```

### Как добавлять стили экрана

1. Размещайте экранные правила в одноимённом CSS рядом с JS. Например, стили нового редакторского элемента добавляются в `js/views/editor/editor.css`.
2. Проверьте, что CSS-файл экрана импортирован в `css/app.css`.
3. Общие правила, используемые несколькими экранами, добавляйте в `css/shared.css`; адаптивные переопределения — в `css/responsive.css`.

Пример добавления компонента аналитики: `.metric-chart` используется только на дашборде — правило относится в `js/views/dashboard/dashboard.css`. Если правило нужно нескольким экранам, его место — `css/shared.css`.
