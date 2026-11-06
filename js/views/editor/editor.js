// editor-view.js (Блочный редактор сценария)
import { store } from '../../store.js';
import { $, el, toast, debounce, fmtNum } from '../../ui.js';
import { parseScript, countWords } from '../../parser.js';
import { fixRussianTypography, pomodoro } from '../../features.js';

let editorContainer = null;
let sidebar = null;
let sidebarToggleBtn = null;
let typeIndicator = null;
let typewriterToggleBtn = null;
let typewriterMode = false;
let currentSideTab = 'scenes';
let _unsubs = [];

// Конфигурация визуальных классов и названий
const TYPE_CONFIG = {
    action:       { label: 'Действие', class: 'el-action', next: 'character' },
    scene:        { label: 'Сцена', class: 'el-scene', next: 'action' },
    character:    { label: 'Персонаж', class: 'el-character', next: 'dialogue' },
    dialogue:     { label: 'Диалог', class: 'el-dialogue', next: 'action' },
    parenthetical:{ label: 'Ремарка', class: 'el-parenthetical', next: 'dialogue' },
    transition:   { label: 'Переход', class: 'el-transition', next: 'character' }
};

const TYPE_CYCLE = ['action', 'scene', 'character', 'dialogue', 'parenthetical', 'transition'];

/* ============================================================
   ПАРСИНГ: Строка из Store -> Блоки в редакторе
   ============================================================ */
function parseTextToBlocks(text) {
    if (!text) return [{ type: 'action', text: '' }];
    
    // Разбиваем по двойным переносам строк (стандарт для парсера)
    const chunks = text.split(/\n\n+/);
    
    return chunks.map(chunk => {
        const lines = chunk.split('\n');
        const firstLine = lines[0].trim();
        
        let type = 'action';
        if (/^(НАР|ИНТ|ЭКСТ)[\.\s]/i.test(firstLine)) type = 'scene';
        else if (/^(ЗАТЕМНЕНИЕ|ПЕРЕХОД|НАПЛЫВ|ТИТР|CUT TO|FADE)/i.test(firstLine)) type = 'transition';
        else if (firstLine.startsWith('(') && firstLine.endsWith(')')) type = 'parenthetical';
        else if (lines.length >= 2 && lines[0].length < 50 && lines[0] === lines[0].toUpperCase() && /[А-ЯЁA-Z]/.test(lines[0])) {
            // Это Персонаж + Диалог в одном чанке
            return { type: 'character', text: lines[0], dialogue: lines.slice(1).join('\n') };
        }
        return { type, text: chunk };
    });
}

/* ============================================================
   СБОРКА: Блоки в редакторе -> Строка для Store
   ============================================================ */
function serializeBlocksToText() {
    if (!editorContainer) return '';
    const blocks = Array.from(editorContainer.querySelectorAll('.sp-block'));
    const parts = [];
    
    for (let i = 0; i < blocks.length; i++) {
        let text = blocks[i].innerText.replace(/\u00A0/g, ' ').trim();
        if (!text) continue;
        
        text = fixRussianTypography(text);
        const type = blocks[i].dataset.type;
        
        // Если это персонаж, проверяем, идет ли следом диалог
        if (type === 'character') {
            const nextBlock = blocks[i + 1];
            if (nextBlock && nextBlock.dataset.type === 'dialogue') {
                const nextText = fixRussianTypography(nextBlock.innerText.replace(/\u00A0/g, ' ').trim());
                if (nextText) {
                    parts.push(text + '\n' + nextText);
                    i++; // Пропускаем блок диалога, так как он уже добавлен
                    continue;
                }
            }
        }
        
        // Обычные блоки
        if (type === 'scene' || type === 'character' || type === 'transition') {
            text = text.toUpperCase();
        }
        
        parts.push(text);
    }
    
    return parts.join('\n\n');
}

/* ============================================================
   РЕНДЕР
   ============================================================ */
function renderEditor() {
    const text = store.state.project.content || '';
    const blocks = parseTextToBlocks(text);
    
    editorContainer.innerHTML = '';
    
    blocks.forEach(b => {
        createBlock(b.text, b.type);
        if (b.dialogue !== undefined) {
            createBlock(b.dialogue, 'dialogue');
        }
    });
    
    if (editorContainer.children.length === 0) {
        createBlock('', 'action');
    }
    
    updateSidebar();
    updateStats();
    updateTypeIndicator();
}

function createBlock(text, type) {
    const div = document.createElement('div');
    div.className = `sp-block ${TYPE_CONFIG[type]?.class || 'el-action'}`;
    div.dataset.type = type || 'action';
    div.setAttribute('contenteditable', 'true');
    div.setAttribute('spellcheck', 'true');
    div.innerText = text;
    
    // Добавляем плейсхолдер для пустых блоков через data-атрибут
    if (!text) {
        div.setAttribute('data-placeholder', 'Начните печатать...');
    }
    
    editorContainer.appendChild(div);
    return div;
}

function getActiveBlock() {
    const active = document.activeElement;
    if (active && active.classList.contains('sp-block')) return active;
    return null;
}

/* ============================================================
   ЛОГИКА КЛАВИШ И ВВОДА
   ============================================================ */
function handleEnter(e) {
    const block = getActiveBlock();
    if (!block) return;
    
    e.preventDefault();
    const sel = window.getSelection();
    if (!sel.rangeCount) return;
    
    // Получаем текст до и после курсора
    const range = sel.getRangeAt(0);
    
    const preRange = range.cloneRange();
    preRange.selectNodeContents(block);
    preRange.setEnd(range.startContainer, range.startOffset);
    const textBefore = preRange.toString();
    
    const postRange = range.cloneRange();
    postRange.selectNodeContents(block);
    postRange.setStart(range.endContainer, range.endOffset);
    const textAfter = postRange.toString();

    // Устанавливаем текст до курсора в текущий блок
    block.innerText = textBefore;
    
    // Определяем тип следующего блока
    const currentType = block.dataset.type;
    const nextType = TYPE_CONFIG[currentType]?.next || 'action';
    
    // Создаем новый блок и вставляем после текущего
    const newBlock = createBlock(textAfter, nextType);
    block.after(newBlock);
    
    // Переводим курсор в начало нового блока
    newBlock.focus();
    const newRange = document.createRange();
    newRange.setStart(newBlock, 0);
    newRange.collapse(true);
    sel.removeAllRanges();
    sel.addRange(newRange);
    
    saveState();
    centerCaret(newBlock);
}

function handleTab(e) {
    e.preventDefault();
    const block = getActiveBlock();
    if (!block) return;
    
    // Логика автодополнения персонажа (если нажали Tab на блоке Персонажа)
    if (block.dataset.type === 'character' && !e.shiftKey) {
        const typedName = block.innerText.trim().toUpperCase();
        if (typedName) {
            const names = parseScript(store.state.project.content).characters.map(c => c.name);
            const matches = names.filter(name => name.startsWith(typedName) && name !== typedName);
            if (matches.length === 1) {
                block.innerText = matches[0];
                toast('Персонаж автодополнен', 'ok');
                saveState();
                return;
            }
        }
    }

    // Смена типа блока
    let idx = TYPE_CYCLE.indexOf(block.dataset.type);
    if (idx === -1) idx = 0;
    idx = (idx + (e.shiftKey ? -1 : 1) + TYPE_CYCLE.length) % TYPE_CYCLE.length;
    
    const newType = TYPE_CYCLE[idx];
    block.className = `sp-block ${TYPE_CONFIG[newType].class}`;
    block.dataset.type = newType;
    
    // Если это заголовок сцены или персонаж — сразу делаем капс
    if (newType === 'scene' || newType === 'character' || newType === 'transition') {
        block.innerText = block.innerText.toUpperCase();
    }
    
    updateTypeIndicator();
    saveState();
}

function handleBackspace(e) {
    const block = getActiveBlock();
    if (!block) return;
    
    if (e.key === 'Backspace' && block.innerText.trim() === '') {
        if (editorContainer.children.length > 1 && block !== editorContainer.firstChild) {
            e.preventDefault();
            const prev = block.previousElementSibling;
            block.remove();
            
            if (prev) {
                prev.focus();
                // Ставим курсор в конец предыдущего блока
                const range = document.createRange();
                const sel = window.getSelection();
                range.selectNodeContents(prev);
                range.collapse(false);
                sel.removeAllRanges();
                sel.addRange(range);
            }
            saveState();
        }
    }
}

function saveState() {
    const text = serializeBlocksToText();
    if (store.state.project.content !== text) {
        store.setContent(text);
    }
}

function updateTypeIndicator() {
    if (!typeIndicator) return;
    const block = getActiveBlock();
    if (block) {
        const type = block.dataset.type;
        typeIndicator.textContent = TYPE_CONFIG[type]?.label || 'Действие';
        typeIndicator.dataset.type = type;
    }
}

function centerCaret(block) {
    if (!typewriterMode || !block) return;
    // Плавно прокручиваем контейнер так, чтобы блок оказался по центру
    block.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

/* ============================================================
   MOUNT (Точка входа)
   ============================================================ */
export function mount(host) {
    host.innerHTML = '';
    const { ui } = store.state;

    const view = el('div', { class: 'view editor-shell' });
    const main = el('div', { class: 'editor-main' });

    /* ---- Toolbar ---- */
    const toolbar = el('div', { class: 'editor-toolbar' });
    const insertsGroup = el('div', { class: 'group' }, [
        el('span', { class: 'group-label', text: 'Вставка' }),
        mkInsert('scene', 'НАР'), mkInsert('scene', 'ИНТ'), mkInsert('scene', 'ЭКСТ'),
        mkInsert('character', 'ПЕРС'), mkInsert('dialogue', 'ДИАЛ'), mkInsert('transition', 'ТИТР')
    ]);
    
    const actionsGroup = el('div', { class: 'group' }, [
        el('button', { class: 'tbtn', title: 'Исправить типографику', text: '✨ Типографика', onclick: () => {
            const text = serializeBlocksToText();
            const fixed = fixRussianTypography(text);
            if (fixed !== text) {
                store.setContent(fixed);
                renderEditor();
                toast('Типографика исправлена', 'ok');
            } else toast('Нечего исправлять');
        }}),
        el('button', { class: 'tbtn', title: 'Автоформатировать весь текст', text: '📐 Формат', onclick: () => {
            saveState();
            renderEditor(); 
            toast('Текст отформатирован', 'ok');
        }}),
        el('button', { class: 'tbtn', title: 'Сохранить ревизию', text: '💾 Снимок', onclick: () => {
            store.addVersion('Снимок ' + new Date().toLocaleString('ru-RU'));
            toast('Снимок сохранён', 'ok');
        }})
    ]);

    typewriterToggleBtn = el('button', {
        class: 'tbtn' + (typewriterMode ? ' is-active' : ''),
        title: 'Держать строку с курсором по центру',
        text: '◎ Центр',
        onclick: () => {
            typewriterMode = !typewriterMode;
            typewriterToggleBtn.classList.toggle('is-active', typewriterMode);
            if (typewriterMode) centerCaret(getActiveBlock());
        }
    });

    typeIndicator = el('button', {
        class: 'type-indicator',
        title: 'Текущий элемент · клик — сменить',
        text: 'Действие',
        onclick: () => {
            const e = { preventDefault: () => {}, shiftKey: false };
            handleTab(e);
        }
    });

    sidebarToggleBtn = el('button', {
        class: 'tbtn' + (ui.sidebarOpen ? ' is-active' : ''),
        title: 'Панель навигации',
        text: '📋', onclick: toggleSidebar
    });

    toolbar.append(insertsGroup, actionsGroup, el('div', { class: 'spacer' }), typewriterToggleBtn, typeIndicator, sidebarToggleBtn);
    main.appendChild(toolbar);

    /* ---- Блочный редактор ---- */
    editorContainer = el('div', { id: 'scriptEditor', class: 'script-area' });
    main.appendChild(editorContainer);

    /* ---- Sidebar ---- */
    sidebar = buildSidebar();
    if (!ui.sidebarOpen) sidebar.classList.add('closed');

    view.append(main, sidebar);
    host.appendChild(view);

    /* ---- Инициализация ---- */
    renderEditor();

    /* ---- Глобальные события редактора ---- */
    const onInput = debounce(() => {
        saveState();
        updateStats();
        updateTypeIndicator();
    }, 300);

    editorContainer.addEventListener('input', onInput);

    editorContainer.addEventListener('focusout', (e) => {
        if (!e.target.classList.contains('sp-block')) return;
        // Автоформат при потере фокуса (применяем заглавные для сцен/персонажей)
        const type = e.target.dataset.type;
        if (type === 'scene' || type === 'character' || type === 'transition') {
            const text = e.target.innerText.toUpperCase();
            if (text !== e.target.innerText) {
                e.target.innerText = text;
                saveState();
            }
        }
    });

    editorContainer.addEventListener('keydown', (e) => {
        if (!e.target.classList.contains('sp-block')) return;
        
        if (e.key === 'Enter') handleEnter(e);
        else if (e.key === 'Tab') handleTab(e);
        else if (e.key === 'Backspace') handleBackspace(e);
    });

    // Обновление индикатора типа и центрирование при клике
    editorContainer.addEventListener('click', (e) => {
        if (e.target.classList.contains('sp-block')) {
            updateTypeIndicator();
            centerCaret(e.target);
        }
    });
    
    // Отслеживание нажатий клавиш для центрирования в режиме печатной машинки
    editorContainer.addEventListener('keyup', (e) => {
        if (typewriterMode && (e.key === 'Enter' || e.key === ' ' || e.key.length === 1)) {
            centerCaret(getActiveBlock());
        }
    });

    /* ---- Подписки на Store ---- */
    _unsubs.push(store.on('project:changed', () => renderEditor()));
    _unsubs.push(store.on('content:changed', () => {
        // Синхронизация, если текст изменился извне (не в этом редакторе)
        if (!editorContainer.contains(document.activeElement)) {
            renderEditor();
        }
    }));

    document.body.classList.toggle('focus-mode', !!ui.focus);
    ensureExitFocusBtn();

    function mkInsert(type, label) {
        return el('button', { class: 'tbtn', text: label, onclick: () => {
            let block = getActiveBlock();
            if (!block) {
                // Если фокуса нет, создаем в конце
                block = createBlock('', type);
                block.focus();
            } else {
                // Если блок пустой — меняем его тип
                if (block.innerText.trim() === '') {
                    block.className = `sp-block ${TYPE_CONFIG[type].class}`;
                    block.dataset.type = type;
                } else {
                    // Иначе создаем новый блок под ним
                    const newBlock = createBlock('', type);
                    block.after(newBlock);
                    newBlock.focus();
                }
            }
            updateTypeIndicator();
            saveState();
        }});
    }
}

export function unmount() {
    _unsubs.forEach(u => u && u());
    _unsubs = [];
    document.body.classList.remove('focus-mode');
    const exitBtn = document.getElementById('exitFocusBtn');
    if (exitBtn) exitBtn.remove();
    editorContainer = null; sidebar = null; sidebarToggleBtn = null; typeIndicator = null; typewriterToggleBtn = null;
}

/* ============================================================
   САЙДБАР (Сохранен из вашего кода)
   ============================================================ */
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
            item.addEventListener('click', () => jumpToScene(s.num));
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
        // Оставляем как было у вас
        const notes = store.state.project.notes || [];
        if (!notes.length) { body.innerHTML = '<div class="side-empty">Заметок нет.</div>'; return; }
        for (const n of notes.slice(0, 30)) {
            const item = el('div', { class: 'side-item' });
            item.innerHTML = `<b>${esc(n.text.slice(0, 40))}${n.text.length > 40 ? '…' : ''}</b>`;
            body.appendChild(item);
        }
    }
}

// Поиск блока по номеру сцены (через DOM)
function jumpToScene(sceneNum) {
    if (!editorContainer) return;
    const blocks = editorContainer.querySelectorAll('.el-scene');
    // В упрощенном виде просто скроллим к N-й сцене
    if (blocks[sceneNum - 1]) {
        blocks[sceneNum - 1].scrollIntoView({ behavior: 'smooth', block: 'center' });
        blocks[sceneNum - 1].focus();
    }
}

// Поиск блока персонажа
function jumpToCharacter(name) {
    if (!editorContainer) return;
    const blocks = editorContainer.querySelectorAll('.el-character');
    for (const b of blocks) {
        if (b.innerText.trim().toUpperCase() === name.toUpperCase()) {
            b.scrollIntoView({ behavior: 'smooth', block: 'center' });
            b.focus();
            break;
        }
    }
}

function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c])); }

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
