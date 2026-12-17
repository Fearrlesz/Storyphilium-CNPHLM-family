// editor-view.js (Блочный редактор сценария с профессиональной вёрсткой)
import { store } from '../../store.js';
import { $, el, toast, debounce, fmtNum } from '../../ui.js';
import { parseScript, parseBlocks, blocksToText, countWords } from '../../parser.js';
import { fixRussianTypography } from '../../features.js';

let editorContainer = null;
let sidebar = null;
let sidebarToggleBtn = null;
let typeIndicator = null;
let typewriterToggleBtn = null;
let typewriterMode = false;
let currentSideTab = 'scenes';
let _unsubs = [];

let findBar = null;
let findEls = null;
let lastFindQuery = '';
let findMatchIndex = -1;

let lastSelection = null;
let lastFocusIndex = 0;

let history = [];
let historyIndex = -1;
let lastHistoryAt = 0;
let suppressStoreSync = false;

// Конфигурация визуальных классов и названий
const TYPE_CONFIG = {
    action:        { label: 'Действие', class: 'el-action',        placeholder: 'Начните печатать…',   next: 'action' },
    scene:         { label: 'Сцена',    class: 'el-scene',         placeholder: 'ИНТ. ЛОКАЦИЯ — ДЕНЬ', next: 'action' },
    character:     { label: 'Персонаж', class: 'el-character',     placeholder: 'ИМЯ ПЕРСОНАЖА',       next: 'dialogue' },
    dialogue:      { label: 'Диалог',   class: 'el-dialogue',      placeholder: 'Реплика…',            next: 'dialogue' },
    parenthetical: { label: 'Ремарка',  class: 'el-parenthetical', placeholder: '(ремарка)',           next: 'dialogue' },
    transition:    { label: 'Переход',  class: 'el-transition',    placeholder: 'ЗАТЕМНЕНИЕ',          next: 'action' }
};

const TYPE_CYCLE = ['action', 'scene', 'character', 'dialogue', 'parenthetical', 'transition'];

// Отступы для совместимости с классическим текстовым форматом (LINE_INDENT).
const LINE_INDENT = {
    scene: 0,
    action: 0,
    character: 20,
    parenthetical: 14,
    dialogue: 10,
    transition: 0
};

const PRESETS = {
    '1': { type: 'scene', text: 'НАР. ' },
    '2': { type: 'scene', text: 'ИНТ. ' },
    '3': { type: 'scene', text: 'ЭКСТ. ' },
    '4': { type: 'character', text: '' },
    '5': { type: 'dialogue', text: '' },
    '6': { type: 'parenthetical', text: '' },
    '7': { type: 'scene', text: null }
};

/* ============================================================
   ПАРСИНГ: Строка из Store -> Блоки в редакторе
   ============================================================ */
function parseTextToBlocks(text) {
    const blocks = parseBlocks(text);
    if (!blocks.length) return [{ type: 'action', text: '' }];
    return blocks;
}

/* ============================================================
   СБОРКА: Блоки в редакторе -> Строка для Store
   ============================================================ */
function getBlockText(node) {
    return (node.textContent || '')
        .replace(/[\r\n]+/g, ' ');
}

function serializeBlocksToText() {
    if (!editorContainer) return '';
    const blocks = getBlocks().map(node => {
        const type = node.dataset.type || 'action';
        let text = getBlockText(node).trim();
        if (type === 'scene' || type === 'character' || type === 'transition') text = text.toUpperCase();
        return { type, text };
    });
    return blocksToText(blocks);
}

function getBlocks() {
    if (!editorContainer) return [];
    return Array.from(editorContainer.querySelectorAll('.sp-block'));
}

/* ============================================================
   РЕНДЕР
   ============================================================ */
function renderEditor() {
    if (!editorContainer) return;
    const text = store.state.project.content || '';
    const blocks = parseTextToBlocks(text);

    editorContainer.innerHTML = '';

    blocks.forEach(b => {
        editorContainer.appendChild(createBlock(b.text, b.type));
    });

    if (editorContainer.children.length === 0) {
        editorContainer.appendChild(createBlock('', 'action'));
    }

    updateSidebar();
    updateStats();
    updateTypeIndicator(getBlocks()[0] || null);
}

function updatePlaceholder(block) {
    if (!block) return;
    const cfg = TYPE_CONFIG[block.dataset.type] || TYPE_CONFIG.action;
    block.setAttribute('data-placeholder', cfg.placeholder);
    block.setAttribute('aria-label', cfg.label);
}

function createBlock(text, type) {
    const safeType = TYPE_CONFIG[type] ? type : 'action';
    const div = document.createElement('div');
    div.className = `sp-block ${TYPE_CONFIG[safeType].class}`;
    div.dataset.type = safeType;
    div.setAttribute('contenteditable', 'true');
    div.setAttribute('spellcheck', 'true');
    div.setAttribute('role', 'textbox');
    div.textContent = text == null ? '' : String(text).replace(/[\r\n]+/g, ' ');
    updatePlaceholder(div);
    return div;
}

function setBlockText(block, text) {
    if (!block) return;
    block.textContent = text == null ? '' : String(text);
    updatePlaceholder(block);
}

function getActiveBlock() {
    const active = document.activeElement;
    if (active && active.classList && active.classList.contains('sp-block') && editorContainer?.contains(active)) return active;
    return null;
}

/* ============================================================
   РАБОТА С КУРСОРОМ
   ============================================================ */
function getCaretParts(block) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return { before: getBlockText(block), after: '' };
    const range = sel.getRangeAt(0);
    const preRange = range.cloneRange();
    preRange.selectNodeContents(block);
    try { preRange.setEnd(range.startContainer, range.startOffset); } catch { return { before: getBlockText(block), after: '' }; }
    const before = preRange.toString();

    const postRange = range.cloneRange();
    postRange.selectNodeContents(block);
    try { postRange.setStart(range.endContainer, range.endOffset); } catch { return { before, after: '' }; }
    const after = postRange.toString();
    return { before, after };
}

function placeCaret(block, position = 'start') {
    if (!block) return;
    block.focus({ preventScroll: true });
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    if (position === 'end') {
        range.selectNodeContents(block);
        range.collapse(false);
    } else {
        range.setStart(block, 0);
        range.collapse(true);
    }
    sel.removeAllRanges();
    sel.addRange(range);
}

function caretAtStart(block) {
    return getCaretParts(block).before.length === 0;
}

function caretAtEnd(block) {
    return getCaretParts(block).after.length === 0;
}

function moveCaretAcrossBlocks(block, dir) {
    const blocks = getBlocks();
    const idx = blocks.indexOf(block);
    const target = blocks[idx + dir];
    if (!target) return false;
    target.focus({ preventScroll: true });
    placeCaret(target, dir > 0 ? 'start' : 'end');
    target.scrollIntoView({ block: 'nearest' });
    updateTypeIndicator(target);
    return true;
}

/* ============================================================
   ЛОГИКА КЛАВИШ И ВВОДА
   ============================================================ */
function completeCharacterName() {
    const block = getActiveBlock();
    if (!block || block.dataset.type !== 'character') return false;
    const typedName = getBlockText(block).trim().toUpperCase();
    if (!typedName) return false;

    const names = parseScript(serializeBlocksToText()).characters.map(c => c.name);
    const matches = Array.from(new Set(names))
        .filter(name => name !== typedName && name.startsWith(typedName));

    if (matches.length !== 1) return false;

    setBlockText(block, matches[0]);
    placeCaret(block, 'end');
    toast('Персонаж автодополнен: ' + matches[0], 'ok');
    saveState();
    pushHistory();
    updateTypeIndicator(block);
    refreshSidePanels();
    return true;
}

function applyBlockType(block, type, { keepCaret = true } = {}) {
    if (!block) return;
    const safeType = TYPE_CONFIG[type] ? type : 'action';
    const hadFocus = document.activeElement === block;
    block.className = `sp-block ${TYPE_CONFIG[safeType].class}`;
    block.dataset.type = safeType;
    updatePlaceholder(block);

    if (safeType === 'scene' || safeType === 'character' || safeType === 'transition') {
        const current = getBlockText(block);
        const upper = current.toUpperCase();
        if (current !== upper) setBlockText(block, upper);
    }

    if (hadFocus && keepCaret) placeCaret(block, 'end');
    updateTypeIndicator(block);
}

function cycleLineType(reverse = false) {
    const block = getActiveBlock();
    if (!block) return;

    let idx = TYPE_CYCLE.indexOf(block.dataset.type);
    if (idx === -1) idx = 0;
    idx = (idx + (reverse ? -1 : 1) + TYPE_CYCLE.length) % TYPE_CYCLE.length;

    applyBlockType(block, TYPE_CYCLE[idx]);
    saveState();
    pushHistory();
    refreshSidePanels();
}

function splitBlockInMiddle(e, block, before, after) {
    e.preventDefault();
    setBlockText(block, before);
    const newBlock = createBlock(after, block.dataset.type || 'action');
    block.after(newBlock);
    placeCaret(newBlock, 'start');
    updateTypeIndicator(newBlock);
    saveState();
    pushHistory();
    refreshSidePanels();
    centerCaret(newBlock);
}

function handleSmartEnter(e) {
    const block = getActiveBlock();
    if (!block) return;

    const { before, after } = getCaretParts(block);
    const trimmed = before.trim();
    const atEnd = after.trim() === '';

    // Enter в середине строки — просто делим блок на два.
    if (trimmed && !atEnd) return splitBlockInMiddle(e, block, before, after);

    e.preventDefault();
    const curType = block.dataset.type || 'action';
    let insert;

    if (!trimmed) {
        // Пустая строка (в т.ч. пустой диалог) → выходим в действие.
        insert = '\n';
    } else if (curType === 'scene') {
        insert = '\n\n'; // после заголовка сцены — пустая строка и действие
    } else if (curType === 'character' || curType === 'dialogue') {
        insert = '\n' + ' '.repeat(LINE_INDENT.dialogue);
    } else if (curType === 'parenthetical') {
        insert = '\n' + ' '.repeat(LINE_INDENT.dialogue);
    } else {
        insert = '\n';
    }

    // В блочном редакторе отступы задаёт CSS, а insert определяет тип следующего блока
    // и сохраняет контракт классического «умного Enter».
    let nextType;
    if (!trimmed) nextType = 'action';
    else if (insert === '\n\n') nextType = 'action';
    else if (insert.endsWith(' '.repeat(LINE_INDENT.dialogue)) && curType === 'character') nextType = 'dialogue';
    else if (curType === 'parenthetical') nextType = 'dialogue';
    else if (curType === 'dialogue') nextType = 'dialogue';
    else nextType = TYPE_CONFIG[curType]?.next || 'action';

    setBlockText(block, before.replace(/\s+$/, ''));
    const newBlock = createBlock(after, nextType);
    block.after(newBlock);
    placeCaret(newBlock, 'start');
    updateTypeIndicator(newBlock);
    saveState();
    pushHistory();
    refreshSidePanels();
    centerCaret(newBlock);
}

function handleBackspace(e) {
    const block = getActiveBlock();
    if (!block) return;

    if (e.key === 'Backspace' && getBlockText(block).trim() === '') {
        if (editorContainer.children.length > 1 && block !== editorContainer.firstChild) {
            e.preventDefault();
            const prev = block.previousElementSibling;
            block.remove();
            if (prev) placeCaret(prev, 'end');
            updateTypeIndicator(prev);
            saveState();
            pushHistory();
            refreshSidePanels();
        }
    }
}

/* ============================================================
   ВСТАВКА БЛОКОВ И ПРЕСЕТЫ
   ============================================================ */
function insertBlock(type, initialText = '') {
    const safeType = TYPE_CONFIG[type] ? type : 'action';
    let target = getActiveBlock();
    let block;

    if (target && getBlockText(target).trim() === '') {
        block = target;
        applyBlockType(block, safeType, { keepCaret: false });
        if (initialText !== '') setBlockText(block, initialText);
    } else {
        block = createBlock(initialText, safeType);
        if (target) target.after(block);
        else editorContainer.appendChild(block);
    }

    block.focus({ preventScroll: true });
    placeCaret(block, 'end');
    updateTypeIndicator(block);
    block.scrollIntoView({ block: 'nearest' });
    saveState();
    pushHistory();
    refreshSidePanels();
    return block;
}

function insertPreset(key) {
    const preset = PRESETS[key];
    if (!preset) return;
    let text = preset.text;
    if (key === '7') {
        const { scenes } = parseScript(serializeBlocksToText());
        text = `ИНТ. СЦЕНА ${scenes.length + 1} — ДЕНЬ`;
    }
    insertBlock(preset.type, text || '');
}

/* ============================================================
   ВСТАВКА ТЕКСТА (paste)
   ============================================================ */
function insertTextAtCaret(text) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    range.deleteContents();
    const node = document.createTextNode(text);
    range.insertNode(node);
    range.setStartAfter(node);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
}

function handlePaste(e) {
    const block = e.target.closest?.('.sp-block');
    if (!block) return;
    const text = (e.clipboardData || window.clipboardData)?.getData('text/plain') || '';
    if (!text) return;
    e.preventDefault();

    const normalized = text.replace(/\r\n?/g, '\n');
    if (!normalized.includes('\n')) {
        insertTextAtCaret(normalized.replace(/\u00A0/g, ' '));
        updatePlaceholder(block);
        saveState();
        pushHistory();
        refreshSidePanels();
        return;
    }

    // Многострочная вставка в пустой блок: разбираем как фрагмент сценария.
    if (getBlockText(block).trim() === '') {
        const parsed = parseBlocks(normalized);
        if (!parsed.length) return;
        let anchor = block;
        let last = block;
        setBlockText(block, parsed[0].text);
        applyBlockType(block, parsed[0].type, { keepCaret: false });
        for (let i = 1; i < parsed.length; i++) {
            const next = createBlock(parsed[i].text, parsed[i].type);
            anchor.after(next);
            anchor = next;
            last = next;
        }
        placeCaret(last, 'end');
        updateTypeIndicator(last);
        last.scrollIntoView({ block: 'nearest' });
    } else {
        // Вставка нескольких абзацев в заполненный блок: сохраняем тип блока.
        const type = block.dataset.type || 'action';
        const { before, after } = getCaretParts(block);
        const lines = normalized.split('\n').filter((l, i, arr) => l.trim() !== '' || i < arr.length - 1);
        setBlockText(block, before + (lines[0] || '').replace(/\u00A0/g, ' '));
        let anchor = block;
        for (let i = 1; i < lines.length; i++) {
            const next = createBlock(lines[i].replace(/\u00A0/g, ' '), type);
            anchor.after(next);
            anchor = next;
        }
        if (after.trim()) {
            const tail = createBlock(after, type);
            anchor.after(tail);
            placeCaret(tail, 'start');
        } else {
            placeCaret(anchor, 'end');
        }
    }
    saveState();
    pushHistory();
    refreshSidePanels();
}

/* ============================================================
   ИСТОРИЯ ОТМЕН (Ctrl+Z / Ctrl+Y)
   ============================================================ */
function resetHistory(text) {
    history = [text || ''];
    historyIndex = 0;
    lastHistoryAt = 0;
    clearTimeout(history._timer);
}

function pushHistory({ soft = false } = {}) {
    const text = serializeBlocksToText();
    if (historyIndex < 0) {
        history = [text];
        historyIndex = 0;
        lastHistoryAt = Date.now();
        return;
    }
    if (history[historyIndex] === text) return;

    // Печать подряд объединяем в один шаг отмены.
    if (soft && historyIndex > 0 && (Date.now() - lastHistoryAt) < 800) {
        history[historyIndex] = text;
        lastHistoryAt = Date.now();
        return;
    }

    history = history.slice(0, historyIndex + 1);
    history.push(text);
    while (history.length > 61) history.shift();
    historyIndex = history.length - 1;
    lastHistoryAt = Date.now();
}

function applySnapshot(text) {
    suppressStoreSync = true;
    if ((store.state.project.content || '') !== text) store.setContent(text);
    suppressStoreSync = false;
    renderEditor();
    const blocks = getBlocks();
    const target = blocks[Math.min(Math.max(0, lastFocusIndex), blocks.length - 1)];
    if (target) {
        target.focus({ preventScroll: true });
        placeCaret(target, 'end');
        updateTypeIndicator(target);
    }
}

function undo() {
    if (historyIndex <= 0) return;
    historyIndex--;
    applySnapshot(history[historyIndex]);
    lastHistoryAt = 0;
}

function redo() {
    if (historyIndex >= history.length - 1) return;
    historyIndex++;
    applySnapshot(history[historyIndex]);
    lastHistoryAt = 0;
}

/* ============================================================
   СОХРАНЕНИЕ И ОБНОВЛЕНИЕ ПАНЕЛЕЙ
   ============================================================ */
function saveState() {
    const text = serializeBlocksToText();
    if (store.state.project.content !== text) {
        suppressStoreSync = true;
        store.setContent(text);
        suppressStoreSync = false;
    }
}

const refreshSidePanels = debounce(() => {
    updateSidebar();
    updateStats();
}, 250);

function updateTypeIndicator(block = getActiveBlock()) {
    if (!typeIndicator) return;
    const type = block?.dataset.type || 'action';
    typeIndicator.textContent = TYPE_CONFIG[type]?.label || 'Действие';
    typeIndicator.dataset.type = type;
}

function centerCaret(block) {
    if (!typewriterMode || !block) return;
    block.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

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

/* ============================================================
   ПОИСК И ЗАМЕНА
   ============================================================ */
function setSelectionInBlock(block, start, end) {
    if (!block) return;
    block.focus({ preventScroll: true });
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let pos = 0, startNode = null, startOffset = 0, endNode = null, endOffset = 0;
    let lastNode = null, lastLen = 0, node;

    while ((node = walker.nextNode())) {
        const len = node.nodeValue.length;
        if (!startNode && start <= pos + len) {
            startNode = node;
            startOffset = Math.max(0, start - pos);
        }
        if (startNode && end <= pos + len) {
            endNode = node;
            endOffset = Math.max(0, end - pos);
            break;
        }
        lastNode = node;
        lastLen = len;
        pos += len;
    }

    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    if (!startNode) {
        range.selectNodeContents(block);
        range.collapse(false);
    } else {
        range.setStart(startNode, startOffset);
        if (endNode) range.setEnd(endNode, endOffset);
        else if (lastNode) range.setEnd(lastNode, lastLen);
        else range.collapse(true);
    }
    sel.removeAllRanges();
    sel.addRange(range);
    block.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

function getMatches(query) {
    const matches = [];
    if (!query) return matches;
    const q = query.toLowerCase();
    getBlocks().forEach((block, blockIndex) => {
        const text = getBlockText(block);
        const lower = text.toLowerCase();
        let from = 0;
        while (from <= lower.length) {
            const idx = lower.indexOf(q, from);
            if (idx === -1) break;
            matches.push({ block, blockIndex, start: idx, end: idx + query.length });
            from = idx + Math.max(1, query.length);
        }
    });
    return matches;
}

function updateFindCount(current, total) {
    if (findEls?.count) findEls.count.textContent = total ? `${current}/${total}` : '0/0';
}

function applyFindSearch(step = 0, { select = true } = {}) {
    const query = findEls?.input?.value || '';
    const matches = getMatches(query);
    if (!matches.length) {
        lastFindQuery = query;
        findMatchIndex = -1;
        updateFindCount(0, 0);
        return { matches, current: null };
    }

    if (query !== lastFindQuery) {
        lastFindQuery = query;
        findMatchIndex = step < 0 ? matches.length - 1 : 0;
    } else if (step !== 0) {
        findMatchIndex = (findMatchIndex + step + matches.length) % matches.length;
    } else if (findMatchIndex < 0 || findMatchIndex >= matches.length) {
        findMatchIndex = 0;
    }

    const current = matches[findMatchIndex];
    updateFindCount(findMatchIndex + 1, matches.length);
    if (select) setSelectionInBlock(current.block, current.start, current.end);
    return { matches, current };
}

function findNext() { applyFindSearch(1); }
function findPrev() { applyFindSearch(-1); }

function replaceCurrent() {
    const query = findEls?.input?.value || '';
    if (!query) return;
    const { matches } = applyFindSearch(0, { select: false });
    if (!matches.length) return;

    const idx = findMatchIndex >= 0 && findMatchIndex < matches.length ? findMatchIndex : 0;
    const m = matches[idx];
    const text = getBlockText(m.block);
    if (text.slice(m.start, m.end).toLowerCase() !== query.toLowerCase()) {
        findNext();
        return;
    }

    const replacement = findEls.replaceInput?.value ?? '';
    const newText = text.slice(0, m.start) + replacement + text.slice(m.end);
    setBlockText(m.block, newText);
    saveState();
    pushHistory();
    updateSidebar();
    updateStats();

    const fresh = getMatches(query);
    if (!fresh.length) {
        lastFindQuery = query;
        findMatchIndex = -1;
        updateFindCount(0, 0);
        return;
    }
    findMatchIndex = Math.min(idx, fresh.length - 1);
    lastFindQuery = query;
    const current = fresh[findMatchIndex];
    updateFindCount(findMatchIndex + 1, fresh.length);
    setSelectionInBlock(current.block, current.start, current.end);
}

function replaceAllMatches() {
    const query = findEls?.input?.value || '';
    if (!query) return;
    const replacement = findEls.replaceInput?.value ?? '';
    const q = query.toLowerCase();
    let count = 0;

    for (const block of getBlocks()) {
        const text = getBlockText(block);
        const lower = text.toLowerCase();
        if (!lower.includes(q)) continue;
        let out = '', pos = 0, idx;
        while ((idx = lower.indexOf(q, pos)) !== -1) {
            out += text.slice(pos, idx) + replacement;
            pos = idx + query.length;
            count++;
        }
        out += text.slice(pos);
        setBlockText(block, out);
    }

    if (count) {
        saveState();
        pushHistory();
        updateSidebar();
        updateStats();
        toast(`Заменено вхождений: ${count}`, 'ok');
    } else {
        toast('Ничего не найдено', 'warn');
    }

    lastFindQuery = '';
    findMatchIndex = -1;
    applyFindSearch(0);
}

function closeFindBar() {
    if (!findBar) return;
    findBar.classList.remove('open');
    const block = getActiveBlock() || getBlocks().slice(-1)[0];
    if (block) block.focus({ preventScroll: true });
}

export function openFindReplace(prefill = '') {
    if (!findBar || !findEls) return false;
    findBar.classList.add('open');
    if (typeof prefill === 'string' && prefill) {
        findEls.input.value = prefill;
    } else {
        captureSelection();
        if (lastSelection?.text && lastSelection.text.length < 120 && !lastSelection.text.includes('\n')) {
            findEls.input.value = lastSelection.text;
        }
    }
    findEls.input.focus();
    findEls.input.select();
    lastFindQuery = '';
    findMatchIndex = -1;
    if (findEls.input.value.trim()) applyFindSearch(0);
    return true;
}

/* ============================================================
   ВЫДЕЛЕНИЕ, ЗАМЕТКИ, ПЕРЕХОДЫ
   ============================================================ */
function offsetWithinBlock(block, container, offset) {
    try {
        const r = document.createRange();
        r.selectNodeContents(block);
        r.setEnd(container, offset);
        return r.toString().length;
    } catch {
        return 0;
    }
}

function captureSelection() {
    if (!editorContainer) return;
    const sel = window.getSelection?.();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return;
    const range = sel.getRangeAt(0);
    if (!editorContainer.contains(range.commonAncestorContainer)) return;
    const text = range.toString();
    if (!text.trim()) return;

    const blocks = getBlocks();
    let startBlock = -1, endBlock = -1, start = 0, end = 0;
    blocks.forEach((b, i) => {
        if (b.contains(range.startContainer)) {
            startBlock = i;
            start = offsetWithinBlock(b, range.startContainer, range.startOffset);
        }
        if (b.contains(range.endContainer)) {
            endBlock = i;
            end = offsetWithinBlock(b, range.endContainer, range.endOffset);
        }
    });
    if (startBlock === -1 || endBlock === -1) return;

    lastSelection = { text, startBlock, endBlock, start, end, createdAt: Date.now() };
}

export function getLastSelection() {
    return lastSelection ? { ...lastSelection } : null;
}

export function clearLastSelection() {
    lastSelection = null;
}

async function addNoteFromSelection() {
    captureSelection();
    if (!lastSelection || !lastSelection.text || !lastSelection.text.trim()) {
        toast('Выделите фрагмент текста в блоке, чтобы добавить заметку', 'warn');
        return;
    }
    try {
        const { createNoteFromAnchor } = await import('../notes/notes.js');
        createNoteFromAnchor({ ...lastSelection }, { onSaved: () => updateSidebar() });
    } catch (error) {
        console.error(error);
        toast('Не удалось открыть форму заметки', 'err');
    }
}

export function focusScene(num) {
    if (!editorContainer) return false;
    const scenes = getBlocks().filter(b => b.dataset.type === 'scene');
    const block = scenes[Number(num) - 1];
    if (!block) return false;
    block.scrollIntoView({ behavior: 'smooth', block: 'center' });
    block.focus({ preventScroll: true });
    placeCaret(block, 'end');
    updateTypeIndicator(block);
    return true;
}

export function focusAnchor(anchor) {
    if (!editorContainer || !anchor) return false;
    const blocks = getBlocks();
    const candidates = [];
    if (Number.isInteger(anchor.startBlock) && blocks[anchor.startBlock]) candidates.push(anchor.startBlock);
    blocks.forEach((_, i) => { if (!candidates.includes(i)) candidates.push(i); });

    const needle = (anchor.text || '').toLowerCase();
    let targetIndex = -1;
    if (needle) {
        for (const i of candidates) {
            if (getBlockText(blocks[i]).toLowerCase().includes(needle)) { targetIndex = i; break; }
        }
    }
    if (targetIndex === -1) {
        if (Number.isInteger(anchor.startBlock) && blocks[anchor.startBlock]) targetIndex = anchor.startBlock;
        else if (Number.isInteger(anchor.blockIndex) && blocks[anchor.blockIndex]) targetIndex = anchor.blockIndex;
    }
    if (targetIndex === -1) return false;

    const block = blocks[targetIndex];
    const text = getBlockText(block);
    let start = null, end = null;

    const singleBlock = anchor.startBlock === undefined || anchor.endBlock === undefined || anchor.startBlock === anchor.endBlock;
    if (singleBlock) {
        if (needle) {
            const idx = text.toLowerCase().indexOf(needle);
            if (idx !== -1) { start = idx; end = idx + anchor.text.length; }
        }
        if (start === null && Number.isInteger(anchor.start) && anchor.startBlock === targetIndex) {
            start = Math.max(0, Math.min(anchor.start, text.length));
            end = Math.max(start, Math.min(Number.isInteger(anchor.end) ? anchor.end : start, text.length));
        }
    }

    if (start !== null) setSelectionInBlock(block, start, end);
    else {
        block.focus({ preventScroll: true });
        placeCaret(block, 'start');
        block.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    updateTypeIndicator(block);
    return true;
}

/* ============================================================
   MOUNT (Точка входа)
   ============================================================ */
export function mount(host) {
    unmount();
    host.innerHTML = '';
    const { ui } = store.state;
    if (['scenes', 'characters', 'notes'].includes(ui.sideTab)) currentSideTab = ui.sideTab;

    const view = el('div', { class: 'view editor-shell' });
    const main = el('div', { class: 'editor-main' });

    const keepFocus = e => e.preventDefault();

    /* ---- Toolbar ---- */
    const toolbar = el('div', { class: 'editor-toolbar' });
    const insertsGroup = el('div', { class: 'group' }, [
        el('span', { class: 'group-label', text: 'Вставка' }),
        mkInsert('scene', 'НАР', 'НАР. ', keepFocus),
        mkInsert('scene', 'ИНТ', 'ИНТ. ', keepFocus),
        mkInsert('scene', 'ЭКСТ', 'ЭКСТ. ', keepFocus),
        mkInsert('character', 'ПЕРС', '', keepFocus),
        mkInsert('dialogue', 'ДИАЛ', '', keepFocus),
        mkInsert('parenthetical', 'РЕМ', '', keepFocus),
        mkInsert('transition', 'ТИТР', '', keepFocus)
    ]);

    const actionsGroup = el('div', { class: 'group actions' }, [
        el('button', {
            class: 'tbtn', title: 'Найти и заменить (Ctrl+H)', html: '🔍 <span class="tbtn-label">Поиск</span>',
            onmousedown: keepFocus,
            onclick: () => openFindReplace()
        }),
        el('button', {
            class: 'tbtn', title: 'Заметка к выделенному фрагменту', html: '🗒 <span class="tbtn-label">Заметка</span>',
            onmousedown: keepFocus,
            onclick: addNoteFromSelection
        }),
        el('button', {
            class: 'tbtn', title: 'Исправить типографику', html: '✨ <span class="tbtn-label">Типографика</span>',
            onmousedown: keepFocus,
            onclick: () => {
                const text = serializeBlocksToText();
                const fixed = fixRussianTypography(text);
                if (fixed !== text) {
                    suppressStoreSync = true;
                    store.setContent(fixed);
                    suppressStoreSync = false;
                    renderEditor();
                    resetHistory(fixed);
                    if (store.saveProject().ok) toast('Типографика исправлена', 'ok');
                    else toast('Не удалось сохранить текст. Экспортируйте резервную копию.', 'err');
                } else toast('Нечего исправлять');
            }
        }),
        el('button', {
            class: 'tbtn', title: 'Автоформатировать весь текст', html: '📐 <span class="tbtn-label">Формат</span>',
            onmousedown: keepFocus,
            onclick: formatAll
        }),
        el('button', {
            class: 'tbtn', title: 'Сохранить ревизию', html: '💾 <span class="tbtn-label">Снимок</span>',
            onmousedown: keepFocus,
            onclick: createSnapshot
        })
    ]);

    typewriterToggleBtn = el('button', {
        class: 'tbtn typewriter-toggle' + (typewriterMode ? ' is-active' : ''),
        title: 'Держать строку с курсором по центру',
        html: '◎ <span class="tbtn-label">Центр</span>',
        onmousedown: keepFocus,
        onclick: () => {
            typewriterMode = !typewriterMode;
            typewriterToggleBtn.classList.toggle('is-active', typewriterMode);
            if (typewriterMode) centerCaret(getActiveBlock());
        }
    });

    typeIndicator = el('button', {
        class: 'type-indicator',
        title: 'Текущий элемент · клик — сменить (Tab / Shift+Tab)',
        text: 'Действие',
        onmousedown: keepFocus,
        onclick: () => {
            if (!getActiveBlock()) return;
            cycleLineType(false);
        }
    });

    sidebarToggleBtn = el('button', {
        id: 'sidebarToggleBtn',
        class: 'tbtn' + (ui.sidebarOpen ? ' is-active' : ''),
        title: 'Панель навигации: сцены, персонажи, заметки',
        html: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/></svg>',
        onmousedown: keepFocus,
        onclick: toggleSidebar
    });

    /* ---- Поиск/замена ---- */
    findEls = buildFindControls();
    findBar = findEls.bar;

    toolbar.append(insertsGroup, actionsGroup, el('div', { class: 'spacer' }), typewriterToggleBtn, typeIndicator, sidebarToggleBtn, findBar);
    main.appendChild(toolbar);

    /* ---- Блочный редактор ---- */
    editorContainer = el('div', { id: 'scriptEditor', class: 'script-area' });
    main.appendChild(editorContainer);

    /* ---- Sidebar ---- */
    sidebar = buildSidebar();
    sidebar.classList.toggle('closed', !ui.sidebarOpen);
    sidebarToggleBtn.classList.toggle('is-active', !!ui.sidebarOpen);

    view.append(main, sidebar);
    host.appendChild(view);

    /* ---- Инициализация ---- */
    renderEditor();
    resetHistory(store.state.project.content || '');

    /* ---- Глобальные события редактора ---- */
    const onInput = (e) => {
        const block = e.target.closest?.('.sp-block');
        if (!block) return;
        // contenteditable может оставить <br> в пустом блоке — чистим для плейсхолдера.
        if (block.textContent === '' && block.innerHTML !== '') block.innerHTML = '';
        updatePlaceholder(block);
        saveState();
        pushHistory({ soft: true });
        updateTypeIndicator(block);
        refreshSidePanels();
    };

    editorContainer.addEventListener('input', onInput);
    editorContainer.addEventListener('paste', handlePaste);

    editorContainer.addEventListener('focusin', (e) => {
        const block = e.target.closest?.('.sp-block');
        if (!block) return;
        lastFocusIndex = getBlocks().indexOf(block);
        updateTypeIndicator(block);
    });

    editorContainer.addEventListener('focusout', (e) => {
        const block = e.target.closest?.('.sp-block');
        if (!block) return;
        // Автоформат при потере фокуса (заглавные для сцен/персонажей/переходов).
        const type = block.dataset.type;
        if (type === 'scene' || type === 'character' || type === 'transition') {
            const text = getBlockText(block);
            const upper = text.toUpperCase();
            if (upper !== text) {
                setBlockText(block, upper);
                saveState();
            }
        }
    });

    editorContainer.addEventListener('keydown', (e) => {
        const block = e.target.closest?.('.sp-block');
        if (!block) return;
        const mod = e.ctrlKey || e.metaKey;
        const key = (e.key || '').toLowerCase();
        const code = e.code || '';

        const digitMatch = /^Digit([1-7])$/.exec(code) || /^([1-7])$/.exec(e.key || '');
        if (mod && !e.shiftKey && !e.altKey && digitMatch) {
            e.preventDefault();
            insertPreset(digitMatch[1]);
            return;
        }

        if (e.key === 'Tab') {
            e.preventDefault();
            if (!e.shiftKey && completeCharacterName()) return;
            cycleLineType(e.shiftKey);
        }
        else if (e.key === 'Enter') handleSmartEnter(e);
        else if (e.key === 'Backspace') handleBackspace(e);
        else if (e.key === 'ArrowUp' && caretAtStart(block)) {
            if (moveCaretAcrossBlocks(block, -1)) e.preventDefault();
        }
        else if (e.key === 'ArrowDown' && caretAtEnd(block)) {
            if (moveCaretAcrossBlocks(block, 1)) e.preventDefault();
        }
        else if (mod && !e.altKey && (key === 'z' || code === 'KeyZ')) {
            e.preventDefault();
            if (e.shiftKey) redo(); else undo();
        }
        else if (mod && !e.altKey && (key === 'y' || code === 'KeyY')) {
            e.preventDefault();
            redo();
        }
    });

    // Обновление индикатора типа и центрирование при клике
    editorContainer.addEventListener('click', (e) => {
        const block = e.target.closest?.('.sp-block');
        if (block) {
            updateTypeIndicator(block);
            centerCaret(block);
        }
    });

    // Отслеживание нажатий клавиш для центрирования в режиме печатной машинки
    editorContainer.addEventListener('keyup', (e) => {
        if (typewriterMode && (e.key === 'Enter' || e.key === ' ' || e.key.length === 1)) {
            centerCaret(getActiveBlock());
        }
    });

    // Запоминаем последнее непустое выделение (для заметок «Из выделения»).
    const onSelectionChange = debounce(captureSelection, 80);
    document.addEventListener('selectionchange', onSelectionChange);
    _unsubs.push(() => document.removeEventListener('selectionchange', onSelectionChange));

    /* ---- Подписки на Store ---- */
    _unsubs.push(store.on('project:changed', () => {
        lastSelection = null;
        renderEditor();
        resetHistory(store.state.project.content || '');
    }));
    _unsubs.push(store.on('content:changed', (info) => {
        // Синхронизация, если текст изменился извне (не в этом редакторе)
        if (suppressStoreSync) return;
        if (info?.external || (editorContainer && !editorContainer.contains(document.activeElement))) {
            renderEditor();
            resetHistory(store.state.project.content || '');
        }
    }));
    _unsubs.push(store.on('ui:changed', (patch) => {
        if (patch.focus !== undefined) {
            document.body.classList.toggle('focus-mode', !!patch.focus);
            ensureExitFocusBtn();
        }
        if (patch.sidebarOpen !== undefined && sidebar) {
            sidebar.classList.toggle('closed', !patch.sidebarOpen);
            sidebarToggleBtn?.classList.toggle('is-active', !!patch.sidebarOpen);
        }
    }));

    document.body.classList.toggle('focus-mode', !!ui.focus);
    ensureExitFocusBtn();

    function mkInsert(type, label, initialText, onmousedown) {
        return el('button', {
            class: 'tbtn', text: label, title: 'Вставить: ' + (TYPE_CONFIG[type]?.label || type),
            onmousedown,
            onclick: () => insertBlock(type, initialText || '')
        });
    }
}

export function unmount() {
    _unsubs.forEach(u => u && u());
    _unsubs = [];
    clearTimeout(refreshSidePanels._timer);
    document.body.classList.remove('focus-mode');
    const exitBtn = document.getElementById('exitFocusBtn');
    if (exitBtn) exitBtn.remove();
    editorContainer = null;
    sidebar = null;
    sidebarToggleBtn = null;
    typeIndicator = null;
    typewriterToggleBtn = null;
    findBar = null;
    findEls = null;
}

function ensureExitFocusBtn() {
    let btn = document.getElementById('exitFocusBtn');
    if (!btn) {
        btn = el('button', {
            id: 'exitFocusBtn',
            class: 'exit-focus-btn',
            text: 'Выйти из фокуса (Esc)',
            onclick: () => store.setUI({ focus: false })
        });
        document.body.appendChild(btn);
    }
    btn.classList.toggle('visible', !!store.state.ui.focus);
}

function createSnapshot() {
    saveState();
    store.addVersion('Снимок ' + new Date().toLocaleString('ru-RU'));
    if (store.state.saveStatus === 'saved') toast('Снимок сохранён', 'ok');
    else toast('Не удалось сохранить ревизию. Экспортируйте резервную копию.', 'err');
}

function formatAll() {
    const normalized = blocksToText(parseBlocks(serializeBlocksToText()));
    const before = store.state.project.content || '';
    const changed = normalized !== before;
    if (changed) {
        suppressStoreSync = true;
        store.setContent(normalized);
        suppressStoreSync = false;
    }
    renderEditor();
    resetHistory(normalized);
    if (store.saveProject().ok) toast('Текст отформатирован', 'ok');
    else toast('Не удалось сохранить текст. Экспортируйте резервную копию.', 'err');
}

function buildFindControls() {
    const input = el('input', {
        class: 'input find-input', type: 'search',
        placeholder: 'Найти…', 'aria-label': 'Найти в сценарии'
    });
    const replaceInput = el('input', {
        class: 'input replace-input', type: 'text',
        placeholder: 'Заменить на…', 'aria-label': 'Заменить на'
    });
    const count = el('span', { class: 'find-count', text: '0/0' });

    const btnNext = el('button', { class: 'btn btn-secondary btn-sm', text: 'Далее', title: 'Найти далее (Enter)', onclick: () => findNext() });
    const btnPrev = el('button', { class: 'btn btn-secondary btn-sm', text: 'Назад', title: 'Найти назад (Shift+Enter)', onclick: () => findPrev() });
    const btnReplace = el('button', { class: 'btn btn-secondary btn-sm', text: 'Заменить', onclick: () => replaceCurrent() });
    const btnReplaceAll = el('button', { class: 'btn btn-secondary btn-sm', text: 'Заменить всё', onclick: () => replaceAllMatches() });
    const btnClose = el('button', { class: 'btn btn-outline btn-sm', text: '✕', title: 'Закрыть (Esc)', onclick: () => closeFindBar() });

    const bar = el('div', { class: 'find-bar', id: 'findBar', role: 'search' }, [
        input, replaceInput, btnNext, btnPrev, btnReplace, btnReplaceAll, count, btnClose
    ]);

    input.addEventListener('input', () => {
        lastFindQuery = '';
        findMatchIndex = -1;
        applyFindSearch(0);
    });
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); if (e.shiftKey) findPrev(); else findNext(); }
        else if (e.key === 'Escape') { e.preventDefault(); closeFindBar(); }
    });
    replaceInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); replaceCurrent(); }
        else if (e.key === 'Escape') { e.preventDefault(); closeFindBar(); }
    });

    return { bar, input, replaceInput, count };
}

/* ============================================================
   САЙДБАР
   ============================================================ */
function buildSidebar() {
    const side = el('aside', { class: 'editor-side', id: 'sidebar' });
    const tabs = el('div', { class: 'side-tabs' });
    const tabsList = [['scenes', 'Сцены'], ['characters', 'Персонажи'], ['notes', 'Заметки']];

    for (const [id, label] of tabsList) {
        const b = el('button', {
            class: currentSideTab === id ? 'is-active' : '',
            text: label,
            onclick: () => {
                currentSideTab = id;
                store.setUI({ sideTab: id });
                tabs.querySelectorAll('button').forEach(x => x.classList.remove('is-active'));
                b.classList.add('is-active');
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
    store.setUI({ sidebarOpen: !store.state.ui.sidebarOpen });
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
            item.addEventListener('click', () => focusScene(s.num));
            body.appendChild(item);
        }
    } else if (currentSideTab === 'characters') {
        const { characters } = parseScript(text);
        if (!characters.length) { body.innerHTML = '<div class="side-empty">Персонажи не найдены.<br>Имя пишите ВЕРХНИМИ БУКВАМИ.</div>'; return; }
        for (const c of characters) {
            const item = el('div', { class: 'side-item' });
            item.innerHTML = `${esc(c.name)}<span class="desc">${c.lines} реплик · ${c.dialogueWords} слов</span>`;
            item.addEventListener('click', () => jumpToCharacter(c.name));
            body.appendChild(item);
        }
    } else if (currentSideTab === 'notes') {
        const notes = store.state.project.notes || [];
        if (!notes.length) { body.innerHTML = '<div class="side-empty">Заметок нет.<br>Выделите текст и нажмите «Заметка».</div>'; return; }
        for (const n of notes.slice(0, 30)) {
            const item = el('div', { class: 'side-item' + (n.resolved ? ' is-resolved' : '') });
            item.innerHTML = `<b>${esc(String(n.text || '').slice(0, 40))}${(n.text || '').length > 40 ? '…' : ''}</b>`;
            if (n.anchor) item.addEventListener('click', () => focusAnchor(n.anchor));
            body.appendChild(item);
        }
    }
}

function jumpToCharacter(name) {
    if (!editorContainer) return;
    const blocks = getBlocks().filter(b => b.dataset.type === 'character');
    for (const b of blocks) {
        if (getBlockText(b).trim().toUpperCase() === name.toUpperCase()) {
            b.scrollIntoView({ behavior: 'smooth', block: 'center' });
            b.focus({ preventScroll: true });
            placeCaret(b, 'end');
            updateTypeIndicator(b);
            break;
        }
    }
}

function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c])); }
