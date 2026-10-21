// Редактор: textarea + вставки + сайдбар сцен/персонажей/заметок + find/replace.
import { store } from '../../store.js';
import { $, el, toast, debounce, promptDialog, confirmDialog, fmtNum, todayKey } from '../../ui.js';
import { parseScript, countWords } from '../../parser.js';
import { fixRussianTypography, pomodoro } from '../../features.js';

let ta = null;
let sidebar = null;
let sidebarToggleBtn = null;
let typeIndicator = null;
let typewriterToggleBtn = null;
let typewriterMode = false;
let currentSideTab = 'scenes';
let _unsubs = [];

/* ============================================================
   ПРОФЕССИОНАЛЬНОЕ ФОРМАТИРОВАНИЕ (Final Draft style)
   - Без ремарки и перехода: пользователь определяет их сам,
     печатая в строке действия как обычный текст.
   ============================================================ */

const LINE_INDENT = {
    scene: 0,
    action: 0,
    character: 20,
    parenthetical: 14,
    dialogue: 10,
    transition: 0
};

const TYPE_CYCLE = ['action', 'scene', 'character', 'dialogue', 'parenthetical', 'transition'];
const TYPE_LABEL = {
    action: 'Действие',
    character: 'Персонаж',
    dialogue: 'Диалог',
    scene: 'Сцена',
    parenthetical: 'Ремарка',
    transition: 'Переход',
    empty: '—'
};

function lineBounds(value, pos) {
    const lineStart = value.lastIndexOf('\n', Math.max(0, pos - 1)) + 1;
    let lineEnd = value.indexOf('\n', pos);
    if (lineEnd === -1) lineEnd = value.length;
    return { lineStart, lineEnd, line: value.slice(lineStart, lineEnd) };
}

function isSceneLine(trimmed) {
    return /^(НАР|ИНТ|ЭКСТ)[\.\s]/i.test(trimmed);
}

function isTransitionLine(trimmed) {
    return /^(ЗАТЕМНЕНИЕ|ПЕРЕХОД\s*:|НАПЛЫВ|СМАЗКА|CUT TO:|FADE|SMASH CUT|DISSOLVE|ТИТР|TITLES?)/i.test(trimmed);
}

function looksLikeCharacter(trimmed) {
    if (!trimmed || trimmed.length > 40) return false;
    if (/[.!?…,;:]/.test(trimmed)) return false;
    if (trimmed.startsWith('(')) return false;
    // всё капсом
    if (/^[А-ЯЁA-Z0-9\s\.\-]+$/.test(trimmed) && /[А-ЯЁA-Z]/.test(trimmed)) return true;
    const words = trimmed.split(/\s+/);
    // одно слово
    if (words.length === 1 && /^[А-ЯЁа-яёA-Za-z\-]+$/.test(trimmed)) return true;
    // 2–3 слова, каждое с большой буквы (Иван Петров, Мария Ивановна)
    if (words.length >= 2 && words.length <= 3 && words.every(w => /^[А-ЯЁA-Z]/.test(w))) return true;
    return false;
}

function prevNonEmptyType(value, lineStart) {
    let previousType = null;
    const previousLines = value.slice(0, lineStart).split('\n');
    for (const line of previousLines) {
        const type = detectLineType(line, previousType);
        if (type !== 'empty') previousType = type;
    }
    return previousType;
}

/* Тип текущей строки — по отступу, с фолбэком на контент */
function detectLineType(rawLine, prevType) {
    const trimmed = rawLine.trim();
    if (!trimmed) return 'empty';
    if (isSceneLine(trimmed)) return 'scene';
    if (isTransitionLine(trimmed)) return 'transition';
    if (trimmed.startsWith('(')) return 'parenthetical';
    const indent = rawLine.length - rawLine.trimStart().length;
    if (indent >= 31) return 'character';
    if (indent >= LINE_INDENT.character - 3 &&
        (prevType === 'scene' || prevType === 'action' || !prevType || prevType === 'empty' || prevType === 'transition')) {
        return 'character';
    }
    if (indent >= LINE_INDENT.dialogue - 3) return 'dialogue';
    // без отступа — смотрим на контент и контекст
    if (looksLikeCharacter(trimmed) &&
        (prevType === 'scene' || prevType === 'action' || !prevType || prevType === 'empty')) {
        return 'character';
    }
    if (prevType === 'character' || prevType === 'dialogue') return 'dialogue';
    return 'action';
}

function currentLineType() {
    if (!ta) return 'action';
    const { lineStart, line } = lineBounds(ta.value, ta.selectionEnd);
    const prevType = prevNonEmptyType(ta.value, lineStart);
    const t = detectLineType(line, prevType);
    return t === 'empty' ? 'action' : t;
}

function formatLineText(trimmed, type) {
    const pad = ' '.repeat(LINE_INDENT[type] || 0);
    if (type === 'scene' || type === 'character' || type === 'transition') return pad + trimmed.toUpperCase();
    return pad + trimmed;
}

/* ✅ Применить тип к текущей строке. Если строка пустая — просто ставим
   отступ нужного типа и курсор в конец отступа (= позиция элемента). */
function applyLineType(newType) {
    if (!ta) return;
    const value = ta.value;
    const pos = ta.selectionEnd;
    const { lineStart, lineEnd, line } = lineBounds(value, pos);
    const trimmed = line.trim();
    const oldIndent = line.length - line.trimStart().length;

    if (!trimmed) {
        const pad = ' '.repeat(LINE_INDENT[newType] || 0);
        ta.value = value.slice(0, lineStart) + pad + value.slice(lineEnd);
        const newPos = lineStart + pad.length;
        ta.setSelectionRange(newPos, newPos);
        store.setContent(ta.value);
        updateSidebar(); updateStats(); updateTypeIndicator();
        return;
    }

    const offsetInTrimmed = Math.max(0, Math.min(pos - lineStart - oldIndent, trimmed.length));
    let content = trimmed;
    if (newType === 'scene' || newType === 'character') content = content.toUpperCase();
    const pad = ' '.repeat(LINE_INDENT[newType] || 0);
    const formatted = pad + content;

    ta.value = value.slice(0, lineStart) + formatted + value.slice(lineEnd);
    const newPos = lineStart + pad.length + offsetInTrimmed;
    ta.setSelectionRange(newPos, newPos);
    store.setContent(ta.value);
    updateSidebar(); updateStats(); updateTypeIndicator();
}

function cycleLineType(reverse = false) {
    const currentType = currentLineType();
    let idx = TYPE_CYCLE.indexOf(currentType);
    if (idx === -1) idx = 0;
    idx = (idx + (reverse ? -1 : 1) + TYPE_CYCLE.length) % TYPE_CYCLE.length;
    applyLineType(TYPE_CYCLE[idx]);
}

function completeCharacterName() {
    if (!ta || ta.selectionStart !== ta.selectionEnd) return false;
    const pos = ta.selectionEnd;
    const { lineStart, lineEnd, line } = lineBounds(ta.value, pos);
    const cursorOffset = pos - lineStart;
    const typedName = line.slice(0, cursorOffset).trim();
    if (!typedName || line.slice(cursorOffset).trim()) return false;

    const prevType = prevNonEmptyType(ta.value, lineStart);
    if (detectLineType(line, prevType) !== 'character') return false;

    const prefix = typedName.toUpperCase();
    const names = parseScript(ta.value).characters.map(character => character.name);
    if (names.includes(prefix)) return false;
    const matches = names.filter(name => name.startsWith(prefix));
    if (matches.length !== 1) return false;

    const completed = ' '.repeat(LINE_INDENT.character) + matches[0] +
        '\n' + ' '.repeat(LINE_INDENT.dialogue);
    ta.value = ta.value.slice(0, lineStart) + completed + ta.value.slice(lineEnd);
    const nextPos = lineStart + completed.length;
    ta.setSelectionRange(nextPos, nextPos);
    store.setContent(ta.value);
    updateSidebar(); updateStats(); updateTypeIndicator();
    centerCaret();
    return true;
}

function toggleTypewriterMode() {
    typewriterMode = !typewriterMode;
    if (typewriterToggleBtn) typewriterToggleBtn.classList.toggle('is-active', typewriterMode);
    centerCaret();
}

function centerCaret() {
    if (!typewriterMode || !ta) return;
    const style = getComputedStyle(ta);
    const lineHeight = parseFloat(style.lineHeight) || 24;
    const paddingTop = parseFloat(style.paddingTop) || 0;
    const paddingBottom = parseFloat(style.paddingBottom) || 0;
    const lineIndex = ta.value.slice(0, ta.selectionStart).split('\n').length - 1;
    const caretTop = paddingTop + lineIndex * lineHeight;
    const centerOffset = (ta.clientHeight - paddingTop - paddingBottom - lineHeight) / 2;
    const maxScroll = Math.max(0, ta.scrollHeight - ta.clientHeight);
    ta.scrollTop = Math.min(maxScroll, Math.max(0, caretTop - centerOffset));
}

function handleSmartEnter(e) {
    const value = ta.value;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    if (start !== end) return;

    const { lineStart, lineEnd, line } = lineBounds(value, start);
    const trimmed = line.trim();
    const oldIndent = line.length - line.trimStart().length;
    const trimmedEndAbs = lineStart + oldIndent + trimmed.length;
    const atEnd = start >= trimmedEndAbs;

    if (trimmed && !atEnd) return; // Enter в середине — пусть браузер

    e.preventDefault();

    let currentValue = value;
    let cutPos = start;
    let insert;

    if (!trimmed) {
        // Пустая (возможно, с отступом) строка → выходим в действие
        currentValue = value.slice(0, lineStart) + value.slice(lineEnd);
        cutPos = lineStart;
        insert = '\n';
    } else {
        const prevType = prevNonEmptyType(value, lineStart);
        let curType = detectLineType(line, prevType);
        if (curType === 'empty') curType = 'action';

        // Форматируем текущую строку по её типу
        const formatted = formatLineText(trimmed, curType);
        if (formatted !== line) {
            currentValue = value.slice(0, lineStart) + formatted + value.slice(lineEnd);
            cutPos = lineStart + formatted.length;
        }

        // Что вставлять на следующей строке
        if (curType === 'scene') {
            insert = '\n\n'; // пустая + действие
        } else if (curType === 'character' || curType === 'dialogue') {
            insert = '\n' + ' '.repeat(LINE_INDENT.dialogue);
        } else if (curType === 'parenthetical') {
            insert = '\n' + ' '.repeat(LINE_INDENT.dialogue);
        } else {
            insert = '\n';
        }
    }

    ta.value = currentValue.slice(0, cutPos) + insert + currentValue.slice(cutPos);
    const newPos = cutPos + insert.length;
    ta.setSelectionRange(newPos, newPos);
    store.setContent(ta.value);
    updateSidebar(); updateStats(); updateTypeIndicator();
}

function updateTypeIndicator() {
    if (!typeIndicator || !ta) return;
    const type = currentLineType();
    typeIndicator.textContent = TYPE_LABEL[type] || '—';
    typeIndicator.dataset.type = type;
}

function formatWholeDocument() {
    if (!ta) return;
    const lines = ta.value.split('\n');
    const result = [];
    let prevType = null;
    for (const rawLine of lines) {
        const trimmed = rawLine.trim();
        if (!trimmed) { result.push(''); continue; }
        const type = detectLineType(rawLine, prevType);
        result.push(formatLineText(trimmed, type === 'empty' ? 'action' : type));
        prevType = type === 'empty' ? prevType : type;
    }
    ta.value = result.join('\n');
    store.setContent(ta.value);
    updateSidebar(); updateStats(); updateTypeIndicator();
    toast('Текст отформатирован', 'ok');
}

/* ============================================================ */

export function mount(host) {
    host.innerHTML = '';
    const { ui, project } = store.state;

    const view = el('div', { class: 'view editor-shell' });
    const main = el('div', { class: 'editor-main' });

    /* ---- Toolbar ---- */
    const toolbar = el('div', { class: 'editor-toolbar' });
    const insertsGroup = el('div', { class: 'group' }, [
        el('span', { class: 'group-label', text: 'Вставка' }),
        mkInsert('НАР'), mkInsert('ИНТ'), mkInsert('ЭКСТ'),
        mkInsert('ПЕРС'), mkInsert('ДИАЛ'), mkInsert('ТИТР')
    ]);
    const actionsGroup = el('div', { class: 'group' }, [
        el('button', { class: 'tbtn', title: 'Исправить типографику', text: '✨ Типографика', onclick: () => {
            const fixed = fixRussianTypography(ta.value);
            if (fixed !== ta.value) {
                ta.value = fixed; store.setContent(fixed);
                toast('Типографика исправлена', 'ok');
            } else toast('Нечего исправлять');
        }}),
        typewriterToggleBtn = el('button', {
            class: 'tbtn' + (typewriterMode ? ' is-active' : ''),
            title: 'Держать строку с курсором по центру редактора',
            text: '◎ Центр',
            onclick: toggleTypewriterMode
        }),
        el('button', { class: 'tbtn', title: 'Автоформатировать весь текст', text: '📐 Формат', onclick: formatWholeDocument }),
        el('button', { class: 'tbtn', title: 'Сохранить ревизию', text: '💾 Снимок', onclick: () => {
            store.addVersion('Снимок ' + new Date().toLocaleString('ru-RU'));
            if (store.state.saveStatus === 'saved') toast('Снимок сохранён', 'ok');
            else toast('Не удалось сохранить ревизию. Экспортируйте резервную копию.', 'err');
        }})
    ]);
    const spacer = el('div', { class: 'spacer' });

    typeIndicator = el('button', {
        class: 'type-indicator',
        title: 'Текущий элемент · клик — сменить · Tab / Shift+Tab',
        text: 'Действие',
        onclick: () => cycleLineType(false)
    });

    sidebarToggleBtn = el('button', {
        class: 'tbtn' + (ui.sidebarOpen ? ' is-active' : ''),
        title: 'Панель навигации',
        text: '📋', onclick: toggleSidebar
    });

    toolbar.append(insertsGroup, actionsGroup, spacer, typeIndicator, sidebarToggleBtn);
    main.appendChild(toolbar);

    /* ---- Textarea ---- */
    ta = el('textarea', {
        id: 'scriptInput', class: 'script-area',
        spellcheck: 'true',
        placeholder: 'Начните писать сценарий…\nНАР. КВАРТИРА — ДЕНЬ\n\nДействие…'
    });
    ta.value = project.content || '';
    main.appendChild(ta);

    /* ---- Sidebar ---- */
    sidebar = buildSidebar();
    if (!ui.sidebarOpen) sidebar.classList.add('closed');

    view.append(main, sidebar);
    host.appendChild(view);

    /* ---- Wire up ---- */
    const onInput = debounce(() => {
        store.setContent(ta.value);
        updateSidebar(); updateStats(); updateTypeIndicator();
    }, 250);
    ta.addEventListener('input', onInput);

    ta.addEventListener('blur', () => {
        if (store.state.project.content !== ta.value) store.setContent(ta.value);
        store.saveProject();
    });

    /* Профессиональное поведение Enter / Tab */
    ta.addEventListener('keydown', e => {
        if (e.key === 'Tab') {
            e.preventDefault();
            if (!e.shiftKey && completeCharacterName()) return;
            cycleLineType(e.shiftKey);
        } else if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
            handleSmartEnter(e);
        } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            // Ctrl/Cmd+Enter — принудительный разрыв без форматирования
            e.preventDefault();
            const s = ta.selectionStart;
            ta.value = ta.value.slice(0, s) + '\n' + ta.value.slice(ta.selectionEnd);
            ta.setSelectionRange(s + 1, s + 1);
            store.setContent(ta.value);
            updateTypeIndicator();
        }
    });

    ['click', 'keyup', 'select', 'input'].forEach(ev => ta.addEventListener(ev, () => {
        updateTypeIndicator();
        centerCaret();
    }));

    _unsubs.push(store.on('project:changed', () => {
        ta.value = store.state.project.content || '';
        updateSidebar(); updateStats(); updateTypeIndicator();
    }));
    _unsubs.push(store.on('content:changed', () => {
        if (document.activeElement !== ta) ta.value = store.state.project.content || '';
    }));
    _unsubs.push(store.on('ui:changed', p => {
        if (p.focus !== undefined) {
            document.body.classList.toggle('focus-mode', p.focus);
            ensureExitFocusBtn();
        }
        if (p.sidebarOpen !== undefined && sidebarToggleBtn && sidebar) {
            sidebar.classList.toggle('closed', !p.sidebarOpen);
            sidebarToggleBtn.classList.toggle('is-active', p.sidebarOpen);
        }
    }));

    document.body.classList.toggle('focus-mode', !!ui.focus);
    ensureExitFocusBtn();

    updateSidebar(); updateStats(); updateTypeIndicator();

    function mkInsert(type) {
        return el('button', { class: 'tbtn', text: type, onclick: () => insertElement(type) });
    }
}

export function unmount() {
    _unsubs.forEach(u => u && u());
    _unsubs = [];
    document.body.classList.remove('focus-mode');
    const exitBtn = document.getElementById('exitFocusBtn');
    if (exitBtn) exitBtn.remove();
    ta = null; sidebar = null; sidebarToggleBtn = null; typeIndicator = null; typewriterToggleBtn = null;
}

function ensureExitFocusBtn() {
    let btn = document.getElementById('exitFocusBtn');
    if (!btn) {
        btn = el('button', {
            class: 'exit-focus-btn', id: 'exitFocusBtn',
            html: '✕ Выйти из фокуса <span style="font-size:11px;opacity:0.7">Ctrl+F</span>',
            onclick: () => store.setUI({ focus: false })
        });
        document.body.appendChild(btn);
    }
    btn.classList.toggle('visible', !!store.state.ui.focus);
}

/* ============ Вставка ============ */
/* ✅ Плейсхолдеры убраны. Для персонажа/диалога курсор встаёт в правильную
   позицию (визуальный центр / отступ диалога), без слов-заглушек. */
function insertElement(type) {
    if (!ta) return;
    const value = ta.value;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const { lineStart, lineEnd, line } = lineBounds(value, start);
    const lineEmpty = !line.trim();

    let text = '';
    let replaceFrom = lineEmpty ? lineStart : start;
    let replaceTo   = lineEmpty ? lineEnd   : end;

    switch (type) {
        case 'НАР':  text = 'НАР. ';  break;
        case 'ИНТ':  text = 'ИНТ. ';  break;
        case 'ЭКСТ': text = 'ЭКСТ. '; break;
        case 'ПЕРС': text = ' '.repeat(LINE_INDENT.character); break;
        case 'ДИАЛ': text = ' '.repeat(LINE_INDENT.dialogue);  break;
        case 'ТИТР': text = 'ТИТР: '; break;
        default: return;
    }

    if (!lineEmpty) text = '\n' + text; // новая строка перед вставкой

    ta.value = value.slice(0, replaceFrom) + text + value.slice(replaceTo);
    ta.focus();
    const newPos = replaceFrom + text.length;
    ta.setSelectionRange(newPos, newPos);
    store.setContent(ta.value);
    updateSidebar(); updateStats(); updateTypeIndicator();
}

/* ============ Сайдбар ============ */
function buildSidebar() {
    const side = el('aside', { class: 'editor-side', id: 'sidebar' });
    const tabs = el('div', { class: 'side-tabs' });
    const tabsList = [['scenes', 'Сцены'], ['characters', 'Персонажи'], ['notes', 'Заметки']];
    for (const [id, label] of tabsList) {
        const b = el('button', {
            class: currentSideTab === id ? 'active' : '',
            text: label,
            onclick: () => {
                currentSideTab = id;
                tabs.querySelectorAll('button').forEach(x => x.classList.remove('active'));
                b.classList.add('active');
                updateSidebar();
            }
        });
        tabs.appendChild(b);
    }
    const body = el('div', { class: 'side-body', id: 'sideBody' });
    side.append(tabs, body);
    return side;
}

function toggleSidebar() {
    const open = !store.state.ui.sidebarOpen;
    store.setUI({ sidebarOpen: open });
    sidebar.classList.toggle('closed', !open);
    if (sidebarToggleBtn) sidebarToggleBtn.classList.toggle('is-active', open);
}

function updateSidebar() {
    if (!sidebar) return;
    const body = sidebar.querySelector('#sideBody');
    if (!body) return;
    const text = store.state.project.content || '';
    body.innerHTML = '';

    if (currentSideTab === 'scenes') {
        const { scenes } = parseScript(text);
        if (!scenes.length) { body.innerHTML = '<div class="side-empty">Сцен пока нет.<br>Добавьте заголовок «НАР.» или «ИНТ.»</div>'; return; }
        for (const s of scenes) {
            const item = el('div', { class: 'side-item' });
            item.innerHTML = `<span class="num">${s.num}</span>${esc(s.location || 'Сцена')}${s.tod ? ' — ' + esc(s.tod) : ''}
                <span class="desc">${s.characters.size} перс. · ${s.words} сл.</span>`;
            item.addEventListener('click', () => jumpToLine(s.lineIndex));
            body.appendChild(item);
        }
    } else if (currentSideTab === 'characters') {
        const { characters } = parseScript(text);
        if (!characters.length) { body.innerHTML = '<div class="side-empty">Персонажи не найдены.<br>Имя пишите ВЕРХНИМИ БУКВАМИ.</div>'; return; }
        for (const c of characters) {
            const item = el('div', { class: 'side-item' });
            item.innerHTML = `${esc(c.name)}<span class="desc">${c.lines} реплик · ${c.dialogueWords} слов · ${c.scenesCount} сцен</span>`;
            item.addEventListener('click', () => {
                const i = text.indexOf(c.name);
                if (i < 0) return;
                ta.focus();
                ta.setSelectionRange(i, i + c.name.length);
                ta.scrollTop = Math.max(0, (text.slice(0, i).split('\n').length - 1) * 24 - 80);
            });
            body.appendChild(item);
        }
    } else if (currentSideTab === 'notes') {
        const notes = store.state.project.notes || [];
        if (!notes.length) { body.innerHTML = '<div class="side-empty">Заметок нет.<br>Создайте во вкладке «Заметки».</div>'; return; }
        for (const n of notes.slice(0, 30)) {
            const item = el('div', { class: 'side-item' });
            item.innerHTML = `<b>${esc(n.text.slice(0, 40))}${n.text.length > 40 ? '…' : ''}</b>
                <span class="desc">${n.resolved ? '✓ ' : ''}${new Date(n.createdAt).toLocaleDateString('ru-RU')}</span>`;
            item.addEventListener('click', () => {
                if (!n.anchor) return toast('Заметка без привязки к тексту', 'warn');
                const max = ta.value.length;
                const s = Math.max(0, Math.min(n.anchor.start, max));
                const e = Math.max(s, Math.min(n.anchor.end, max));
                ta.focus();
                ta.setSelectionRange(s, e);
                const lh = parseFloat(getComputedStyle(ta).lineHeight) || 30;
                const lineIndex = ta.value.slice(0, s).split('\n').length - 1;
                ta.scrollTop = Math.max(0, lineIndex * lh - 100);
            });
            body.appendChild(item);
        }
    }
}

function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c])); }

function jumpToLine(lineIndex) {
    if (!ta) return;
    const lines = ta.value.split('\n');
    let pos = 0;
    for (let i = 0; i < lineIndex; i++) pos += lines[i].length + 1;
    ta.focus();
    ta.setSelectionRange(pos, pos);
    const lh = parseFloat(getComputedStyle(ta).lineHeight) || 30;
    ta.scrollTop = Math.max(0, lineIndex * lh - 120);
    centerCaret();
}

/* ============ Статистика ============ */
function updateStats() {
    const text = store.state.project.content || '';
    const words = countWords(text);
    const chars = text.length;
    const { scenes, characters } = parseScript(text);
    const pages = Math.max(1, Math.ceil(chars / 1000));
    const map = {
        'stat-chars': fmtNum(chars),
        'stat-words': fmtNum(words),
        'stat-scenes': scenes.length,
        'stat-characters': characters.length,
        'stat-pages': pages
    };
    for (const [id, val] of Object.entries(map)) {
        const node = document.getElementById(id);
        if (node) node.textContent = val;
    }
}
