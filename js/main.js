// Точка входа: шапка, навигация, статусбар, роутер, горячие клавиши.
import { store } from './store.js';
import { $, el, toast, promptDialog, confirmDialog, todayKey, fmtNum } from './ui.js';
import { EXPORT_FORMATS, exportBackup, runExport } from './exports.js';
import { pickImportFile } from './import.js';
import { openPalette } from './palette.js';
import { pomodoro, computeStreak } from './features.js';

import * as Editor from './views/editor/editor.js';
import * as Structure from './views/structure/structure.js';
import * as Characters from './views/characters/characters.js';
import * as Notes from './views/notes/notes.js';
import * as Reader from './views/reader/reader.js';
import * as Dashboard from './views/dashboard/dashboard.js';
import * as Versions from './views/versions/versions.js';

const svgIco = (paths) => `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

const VIEWS = [
    ['editor', svgIco('<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>'), 'Редактор', Editor],
    ['structure', svgIco('<path d="m12 2 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5"/><path d="m3 17 9 5 9-5"/>'), 'Структура', Structure],
    ['characters', svgIco('<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>'), 'Персонажи', Characters],
    ['notes', svgIco('<path d="M15 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5"/><path d="M8 13h8"/><path d="M8 17h5"/>'), 'Заметки', Notes],
    ['reader', svgIco('<path d="M2 4h7a3 3 0 0 1 3 3v13a2 2 0 0 0-2-2H2Z"/><path d="M22 4h-7a3 3 0 0 0-3 3v13a2 2 0 0 1 2-2h8Z"/>'), 'Читатель', Reader],
    ['dashboard', svgIco('<path d="M3 3v18h18"/><path d="M7 15v3"/><path d="M12 10v8"/><path d="M17 6v12"/>'), 'Дэшборд', Dashboard],
    ['versions', svgIco('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>'), 'Ревизии', Versions]
];

const THEMES = [
    ['cosmic', 'Космическая пыль'], ['espresso', 'Ароматный эспрессо'],
    ['neural-white', 'Neural White'], ['emerald', 'Изумрудный город'],
    ['neural-blue', 'Лазурные волны']
];

let currentView = null;
let currentMount = null;

/* Общий помощник — свернуть панель редактора после mount.
   Состояние синхронизируется с UI-store, чтобы кнопка-переключатель не расходилась с панелью. */
function autoCloseEditorSidebar(host) {
    const side = host.querySelector('.editor-side');
    if (!side) return;
    if (store.state.ui.sidebarOpen) store.setUI({ sidebarOpen: false });
    side.classList.add('closed');
    host.querySelector('#sidebarToggleBtn')?.classList.remove('is-active');
}

function buildTopbar() {
    const top = document.getElementById('topbar');
    top.innerHTML = '';
    const brand = el('div', { class: 'brand' }, [
        el('span', {
            class: 'brand-mark',
            html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z"/><path d="M16 8 2 22"/><path d="M17.5 15H9"/></svg>'
        }),
        el('span', { class: 'brand-text' }, [
            el('span', { class: 'story', text: 'Сторифилиум' }),
            el('span', { class: 'sep', text: '·' }),
            el('span', { class: 'family', text: 'Храм Честных Историй' })
        ])
    ]);
    top.appendChild(brand);

    // Project selector
    const projSel = el('div', { class: 'project-selector' });
    const sel = el('select', { id: 'projectSelect' });
    refreshProjectSelect(sel);
    sel.addEventListener('change', () => {
        if (!store.loadProject(sel.value)) sel.value = store.state.currentProject;
    });
    projSel.appendChild(sel);
    projSel.appendChild(el('button', { class: 'btn btn-secondary btn-sm', text: '＋', title: 'Новый проект', onclick: async () => {
        const name = await promptDialog('Новый проект', 'Сценарий ' + new Date().toLocaleDateString('ru-RU'), 'Название');
        if (!name) return;
        if (store.createProject(name)) { store.loadProject(name); toast('Проект создан', 'ok'); refreshProjectSelect(sel); }
        else toast('Проект с таким именем уже есть', 'warn');
    }}));
    projSel.appendChild(el('button', { class: 'btn btn-secondary btn-sm', text: '✕', title: 'Удалить проект', onclick: async () => {
        const cur = store.state.currentProject;
        if (cur === 'default') return toast('Проект default удалить нельзя', 'warn');
        if (!await confirmDialog('Удалить проект?', `Проект «${cur}» и все его ревизии будут удалены безвозвратно.`, { okLabel: 'Удалить', danger: true })) return;
        if (store.deleteProject(cur)) {
            refreshProjectSelect(sel);
            toast('Удалено');
        } else {
            sel.value = store.state.currentProject;
            toast('Не удалось удалить проект. Проверьте состояние хранилища.', 'err');
        }
    }}));
    top.appendChild(projSel);

    top.appendChild(el('div', { class: 'spacer' }));
    top.appendChild(el('span', { class: 'topbar-sep', 'aria-hidden': 'true' }));

    // Theme
    const themeSel = el('select', { id: 'themeSelect', class: 'select', title: 'Тема оформления (Ctrl+T)' });
    for (const [id, label] of THEMES) themeSel.appendChild(el('option', { value: id, text: label, selected: store.state.ui.theme === id }));
    themeSel.addEventListener('change', () => store.setUI({ theme: themeSel.value }));
    top.appendChild(themeSel);

    // Palette
    top.appendChild(el('button', { id: 'paletteBtn', class: 'btn btn-secondary btn-sm', title: 'Палитра команд (Ctrl+K)', html: '⌘ <span>Ctrl+K</span>', onclick: openPalette }));

    // Focus
    top.appendChild(el('button', { class: 'btn btn-secondary btn-icon', id: 'focusBtn', title: 'Фокус (Ctrl+F)', text: '◎', onclick: () => store.setUI({ focus: !store.state.ui.focus }) }));

    top.appendChild(el('span', { class: 'topbar-sep', 'aria-hidden': 'true' }));

    // Import
    top.appendChild(el('button', {
        id: 'importBtn',
        class: 'btn btn-secondary btn-sm',
        text: 'Импорт',
        title: 'Импорт сценария (.fountain, .fdx, .txt, .md) или проекта (.json)',
        onclick: pickImportFile
    }));

    // Export
    const expSel = el('select', { id: 'exportSelect', class: 'select', title: 'Формат экспорта' });
    for (const f of EXPORT_FORMATS) expSel.appendChild(el('option', { value: f.id, text: f.label }));
    expSel.addEventListener('change', () => { runExport(expSel.value); expSel.selectedIndex = 0; });
    top.appendChild(expSel);
    top.appendChild(el('button', { id: 'exportBtn', class: 'btn btn-primary btn-sm', text: 'Экспорт', onclick: () => runExport(expSel.value) }));
}

function refreshProjectSelect(sel) {
    sel.innerHTML = '';
    for (const name of store.listProjects()) {
        sel.appendChild(el('option', { value: name, text: name, selected: name === store.state.currentProject }));
    }
}

function buildNav() {
    const nav = document.getElementById('mainNav');
    nav.innerHTML = '';
    for (const [id, ico, label] of VIEWS) {
        const btn = el('button', {
            class: id === store.state.ui.view ? 'is-active' : '',
            html: `<span class="ico">${ico}</span><span class="label">${label}</span>`,
            onclick: () => { location.hash = '#/' + id; }
        });
        btn.dataset.route = id;
        nav.appendChild(btn);
    }
}

function buildStatusbar() {
    const bar = document.getElementById('statusbar');
    bar.innerHTML = '';
    const statItem = (id, label, title) => el('span', { class: 'stat', title }, [
        el('span', { html: `<span class="num" id="${id}">0</span><span class="stat-label">${label}</span>` })
    ]);
    bar.appendChild(statItem('stat-chars', 'знаков', 'Символов в сценарии'));
    bar.appendChild(statItem('stat-words', 'слов', 'Слов в сценарии'));
    bar.appendChild(statItem('stat-scenes', 'сцен', 'Сцен в сценарии'));
    bar.appendChild(statItem('stat-characters', 'персонажей', 'Персонажей в сценарии'));
    bar.appendChild(statItem('stat-pages', 'стр.', 'Примерный объём страниц'));

    bar.appendChild(el('span', { class: 'spacer' }));

    const dot = el('span', { class: 'dot saved', id: 'saveDot' });
    const txt = el('span', { id: 'saveText', text: 'Сохранено' });
    bar.appendChild(el('span', { class: 'stat' }, [dot, txt]));
    bar.appendChild(el('button', {
        class: 'btn btn-outline btn-sm',
        id: 'backupExportBtn',
        text: 'Экспорт резервной копии',
        title: 'Скачать копию сценария и данных проекта',
        style: 'display:none;',
        onclick: exportBackup
    }));

    bar.appendChild(el('span', { class: 'stat hint', html: '<kbd>Ctrl+K</kbd> палитра <kbd>Ctrl+H</kbd> поиск <kbd>Ctrl+F</kbd> фокус <kbd>Ctrl+S</kbd> сохранить' }));
}

function applyTheme() {
    document.documentElement.setAttribute('data-theme', store.state.ui.theme);
}

function updateSaveStatus(status = store.state.saveStatus) {
    const dot = document.getElementById('saveDot');
    const txt = document.getElementById('saveText');
    const backupButton = document.getElementById('backupExportBtn');
    if (!dot || !txt) return;
    const labels = {
        saved: 'Сохранено',
        dirty: 'Есть несохранённые изменения',
        saving: 'Сохранение…',
        error: 'Ошибка сохранения'
    };
    dot.className = 'dot ' + status;
    txt.textContent = labels[status] || labels.error;
    if (backupButton) {
        backupButton.style.display = status === 'error' ? '' : 'none';
        backupButton.title = store.state.saveError?.message || 'Скачать копию сценария и данных проекта';
    }
}

/* ---- Router ---- */
function currentRoute() {
    const raw = location.hash.replace(/^#\/?/, '');
    return VIEWS.find(v => v[0] === raw) ? raw : 'editor';
}

function renderView() {
    const route = currentRoute();
    store.setUI({ view: route });

    const viewHost = document.getElementById('view');
    if (currentMount && currentMount.unmount) {
        try { currentMount.unmount(); } catch (e) { console.error(e); }
    }
    viewHost.innerHTML = '';
    const found = VIEWS.find(v => v[0] === route);
    currentMount = found ? found[3] : Editor;
    currentView = route;

    document.querySelectorAll('.main-nav button').forEach(b => {
        b.classList.toggle('is-active', b.dataset.route === route);
    });

    try {
        currentMount.mount(viewHost);

        /* ✅ ИСПРАВЛЕНО: панель заметок редактора стартует свёрнутой.
           Скрипт занимает всю ширину, панель выезжает слева по кнопке в editor.js. */
        autoCloseEditorSidebar(viewHost);
    } catch (error) {
        console.error('Не удалось загрузить раздел:', error);
        viewHost.innerHTML = '';
        const fallback = el('div', { class: 'empty-state' }, [
            el('div', { class: 'es-ico', text: '⚠' }),
            el('div', { class: 'es-title', text: 'Не удалось загрузить этот раздел. Попробуйте обновить страницу' }),
            el('button', {
                class: 'btn btn-primary',
                text: 'Перезагрузить',
                onclick: () => location.reload()
            })
        ]);
        viewHost.appendChild(fallback);
    }
}

/* ---- Global events ---- */
window.addEventListener('error', event => {
    const message = event.message || event.error?.message || 'Неизвестная ошибка';
    console.error('Глобальная ошибка:', event.error || event);
    toast('Произошла ошибка: ' + message, 'err');
});

window.addEventListener('unhandledrejection', event => {
    const reason = event.reason;
    const message = reason?.message || String(reason || 'Неизвестная ошибка');
    console.error('Необработанное отклонение Promise:', reason);
    toast('Произошла ошибка: ' + message, 'err');
});

window.addEventListener('hashchange', renderView);

document.addEventListener('keydown', e => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); return; }
    if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (store.saveProject().ok) toast('Сохранено', 'ok');
        return;
    }
    if (mod && e.key.toLowerCase() === 'f') { e.preventDefault(); store.setUI({ focus: !store.state.ui.focus }); return; }
    if (mod && e.key.toLowerCase() === 'h') {
        e.preventDefault();
        openEditorFind();
        return;
    }
    if (mod && e.key.toLowerCase() === 't') {
        e.preventDefault();
        const idx = THEMES.findIndex(t => t[0] === store.state.ui.theme);
        const next = THEMES[(idx + 1) % THEMES.length][0];
        store.setUI({ theme: next });
        const selAll = document.querySelectorAll('.topbar select');
        for (const s of selAll) if (s.querySelector(`option[value="${next}"]`)) s.value = next;
        return;
    }
    if (e.key === 'Escape' && store.state.ui.focus) {
        store.setUI({ focus: false });
    }
});

/* Открывает поиск/замену редактора с любого экрана. */
function openEditorFind() {
    const open = () => import('./views/editor/editor.js').then(m => m.openFindReplace?.());
    if (currentRoute() === 'editor' && document.getElementById('scriptEditor')) {
        open();
        return;
    }
    location.hash = '#/editor';
    waitForEditor(open);
}

function waitForEditor(callback, timeout = 2500) {
    const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const check = () => {
        if (document.getElementById('scriptEditor')) return callback();
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (now - start >= timeout) return;
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(check);
        else setTimeout(check, 30);
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(check);
    else setTimeout(check, 30);
}

/* ---- Подписки ---- */
store.on('ui:changed', patch => {
    if (patch.theme) applyTheme();
    if (patch.focus !== undefined) {
        document.body.classList.toggle('focus-mode', !!patch.focus);
        const btn = document.getElementById('focusBtn');
        if (btn) btn.textContent = patch.focus ? '◉' : '◎';
    }
});

store.on('save:status', updateSaveStatus);
store.on('storage:error', error => {
    toast('Не удалось сохранить настройки: ' + (error?.message || 'ошибка хранилища'), 'err');
});

store.on('project:changed', () => {
    const sel = document.getElementById('projectSelect');
    if (sel) sel.value = store.state.currentProject;
});

/* ---- Старт ---- */
function boot() {
    applyTheme();
    buildTopbar();
    buildNav();
    buildStatusbar();
    updateSaveStatus();
    document.body.classList.toggle('focus-mode', !!store.state.ui.focus);

    if (!location.hash) location.hash = '#/editor';
    renderView();

    const today = todayKey();
    const flagKey = 'sp.lastAutoSnapshot';
    if (localStorage.getItem(flagKey) !== today) {
        const content = store.state.project.content || '';
        if (content.trim()) store.addVersion('Автоснимок ' + today, { auto: true });
        localStorage.setItem(flagKey, today);
    }

    if (typeof window !== 'undefined') window.__storyphiliumBooted = true;
    document.getElementById('bootError')?.setAttribute('hidden', '');
    console.log('%cСторифилиум', 'font-size:20px;font-weight:bold;color:#8A6CD4', '— среда сценариста');
    console.log('Ctrl+K — палитра команд');
    console.log('Горячие клавиши: Ctrl+S, Ctrl+F, Ctrl+K, Ctrl+T');
}

boot();
