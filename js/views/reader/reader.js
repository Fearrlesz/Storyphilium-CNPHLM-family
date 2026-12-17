// Читательский вид: типографская вёрстка сценария.
import { store } from '../../store.js';
import { el } from '../../ui.js';
import { parseBlocks } from '../../parser.js';

const READER_CLASS = {
    scene: 'r-scene',
    action: 'r-action',
    character: 'r-char',
    parenthetical: 'r-paren',
    dialogue: 'r-dialogue',
    transition: 'r-transition'
};

let _unsubs = [];

export function mount(host) {
    unmount();                              // ✅ страховка от повторного mount
    host.innerHTML = '';
    const view = el('div', { class: 'view' });

    const controls = el('div', { class: 'reader-controls' });
    const fontSel = el('select', { class: 'select' });
    for (const size of [11, 12, 13, 14, 15, 16]) {
        fontSel.appendChild(el('option', { value: size, text: size + ' pt', selected: size === 13 }));
    }

    const styleToggle = el('button', { class: 'btn btn-outline btn-sm', text: 'Бумажный вид', onclick: () => {
        page.classList.toggle('hide-page-style');
        styleToggle.textContent = page.classList.contains('hide-page-style') ? 'Бумажный вид' : 'Экранный вид';
    }});

    controls.append(
        el('span', { style: 'font-size:12px;color:var(--text-secondary);font-weight:600;', text: 'Читательский вид' }),
        el('span', { style: 'font-size:12px;color:var(--text-light);', text: 'Кегль' }),
        fontSel,
        styleToggle
    );

    const wrap = el('div', { class: 'reader-wrap' });
    const page = el('div', { class: 'reader-page' });
    wrap.appendChild(page);

    /* ✅ ИСПРАВЛЕНО: начальный кегль задаётся один раз, а не в render() */
    page.style.fontSize = '13pt';
    fontSel.addEventListener('change', () => {
        page.style.fontSize = fontSel.value + 'pt';
    });

    view.append(controls, wrap);
    host.appendChild(view);
    render(page);

    _unsubs.push(store.on('content:changed', () => render(page)));
    _unsubs.push(store.on('project:changed', () => render(page)));
}

export function unmount() { _unsubs.forEach(u => u && u()); _unsubs = []; }

function render(page) {
    const text = store.state.project.content || '';
    const meta = store.state.project.meta || {};
    page.innerHTML = '';
    /* ✅ ИСПРАВЛЕНО: убрали page.style.fontSize = '13pt';
       теперь выбранный пользователем кегль сохраняется при правках. */

    if (!text.trim()) {
        page.innerHTML = '<div class="r-empty"></div><div style="text-align:center;color:#888;font-family:Inter,sans-serif;font-size:13px;">Сценарий пуст</div>';
        return;
    }

    const title = el('div', { style: 'text-align:center;margin-bottom:36px;padding-bottom:20px;border-bottom:1px solid rgba(0,0,0,0.15);' });
    title.innerHTML = `<div style="font-size:20pt;font-weight:700;letter-spacing:1px;">${escapeHtml(meta.title || store.state.currentProject)}</div>
        <div style="font-size:9pt;letter-spacing:3px;color:#8a7a6a;text-transform:uppercase;margin-top:6px;">Сценарий</div>`;
    if (meta.author) title.innerHTML += `<div style="font-size:10pt;margin-top:8px;">${escapeHtml(meta.author)}</div>`;
    page.appendChild(title);

    // Единый парсер блоков: читалка видит те же типы абзацев, что редактор и экспорт.
    const blocks = parseBlocks(text);
    let prevKind = null;
    for (const b of blocks) {
        const kind = b.type === 'scene' ? 'scene'
            : b.type === 'character' ? 'character'
            : b.type === 'transition' ? 'transition'
            : b.type === 'dialogue' ? 'dialogue' : 'action';
        if (prevKind && (kind === 'scene' || (kind === 'action' && prevKind !== 'action'))) {
            page.appendChild(el('div', { class: 'r-empty' }));
        }
        page.appendChild(el('div', { class: READER_CLASS[b.type] || 'r-action', text: b.text }));
        prevKind = kind;
    }
}

function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c])); }
