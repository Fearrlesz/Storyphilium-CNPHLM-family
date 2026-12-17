// Заметки: привязанные к позициям в тексте + свободные.
import { store } from '../../store.js';
import { el, toast, openModal, confirmDialog, escapeHtml, promptDialog } from '../../ui.js';

let _unsubs = [];

export function mount(host) {
    unmount();
    host.innerHTML = '';
    const view = el('div', { class: 'view' });

    const header = el('div', { class: 'view-header' }, [
        el('div', {}, [
            el('h2', { text: 'Заметки' }),
            el('div', { class: 'sub', text: 'Комментарии к тексту и свободные записи' })
        ]),
        el('div', { class: 'spacer' }),
        el('button', { class: 'btn btn-secondary btn-sm', text: 'Из выделения', onclick: addFromSelection }),
        el('button', { class: 'btn btn-primary btn-sm', text: 'Свободная заметка', onclick: () => editNote(null) })
    ]);

    const body = el('div', { class: 'view-body', id: 'notesBody' });
    view.append(header, body);
    host.appendChild(view);
    render(body);

    _unsubs.push(store.on('project:changed', () => render(body)));
}

export function unmount() { _unsubs.forEach(u => u && u()); _unsubs = []; }

function anchorFromSelection(sel) {
    return {
        text: sel.text,
        start: sel.start,
        end: sel.end,
        startBlock: sel.startBlock,
        endBlock: sel.endBlock,
        blockIndex: sel.startBlock
    };
}

function anchorPosition(anchor) {
    if (!anchor) return null;
    if (Number.isInteger(anchor.startBlock)) return anchor.startBlock;
    if (Number.isInteger(anchor.blockIndex)) return anchor.blockIndex;
    return null;
}

/** Создаёт заметку из выделения в редакторе (вызывается из тулбара редактора). */
export function createNoteFromAnchor(sel, { onSaved } = {}) {
    if (!sel || !sel.text || !sel.text.trim()) {
        toast('Выделите фрагмент текста в блоке, чтобы добавить заметку', 'warn');
        return;
    }
    const anchor = anchorFromSelection(sel);
    const text = sel.text;
    const input = el('textarea', { class: 'textarea', rows: 3, placeholder: 'Что отметить в этом фрагменте' });
    const wrap = el('div', {}, [
        el('div', { style: 'font-size:12px;color:var(--text-secondary);margin-bottom:6px;',
            text: 'Фрагмент: «' + text.slice(0, 120) + (text.length > 120 ? '…' : '') + '»' }),
        input
    ]);
    openModal({
        title: 'Новая заметка',
        body: wrap,
        actions: [
            { label: 'Отмена' },
            { label: 'Добавить', kind: 'btn-primary', onClick: () => {
                const t = input.value.trim();
                if (!t) return false;
                store.state.project.notes.unshift({
                    id: 'n_' + Math.random().toString(36).slice(2, 8),
                    text: t,
                    anchor,
                    createdAt: Date.now(),
                    resolved: false
                });
                if (store.saveProject().ok) toast('Заметка добавлена', 'ok');
                else toast('Не удалось сохранить заметку. Экспортируйте резервную копию.', 'err');
                render(document.getElementById('notesBody'));
                if (onSaved) onSaved();
            }}
        ]
    });
    setTimeout(() => input.focus(), 30);
}

async function addFromSelection() {
    let sel = null;
    try {
        const editor = await import('../editor/editor.js');
        sel = editor.getLastSelection();
    } catch (error) {
        console.error(error);
    }
    if (!sel || !sel.text || !sel.text.trim()) {
        toast('Выделите фрагмент в редакторе, затем вернитесь в заметки', 'warn');
        return;
    }
    createNoteFromAnchor(sel);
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

function focusNoteAnchor(anchor) {
    if (!anchor) return;
    const jump = () => import('../editor/editor.js').then(m => m.focusAnchor(anchor));
    if (location.hash === '#/editor' && document.getElementById('scriptEditor')) {
        jump();
    } else {
        location.hash = '#/editor';
        waitForEditor(jump);
    }
}

function render(root) {
    if (!root) return;
    root.innerHTML = '';
    const notes = store.state.project.notes || [];
    if (!notes.length) {
        root.appendChild(el('div', { class: 'empty-state' }, [
            el('div', { class: 'es-ico', text: '' }),
            el('div', { class: 'es-title', text: 'Заметок нет' }),
            el('div', { class: 'es-hint', text: 'Выделите фрагмент в редакторе и нажмите «Заметка» — или создайте свободную заметку.' })
        ]));
        return;
    }
    for (const n of notes) {
        const node = el('div', { class: 'note-item' + (n.resolved ? ' resolved' : '') });
        if (n.anchor && n.anchor.text) {
            node.appendChild(el('div', { class: 'note-anchor', text: '«' + n.anchor.text.slice(0, 100) + '»' }));
        }
        node.appendChild(el('div', { class: 'note-text', text: n.text }));
        const meta = el('div', { style: 'font-size:11px;color:var(--text-light);',
            text: new Date(n.createdAt).toLocaleString('ru-RU') });
        node.appendChild(meta);
        const actions = el('div', { class: 'note-actions' }, [
            el('button', { class: 'btn btn-outline btn-sm', text: n.resolved ? 'Открыть' : 'Решить', onclick: () => {
                n.resolved = !n.resolved;
                store.saveProject();
                render(root);
            }}),
            el('button', { class: 'btn btn-outline btn-sm', text: '↪ Перейти', onclick: () => {
                if (!n.anchor) return toast('Заметка без привязки');
                focusNoteAnchor(n.anchor);
            }}),
            el('button', { class: 'btn btn-outline btn-sm', text: '✎ Изменить', onclick: () => editNote(n, () => render(root)) }),
            el('button', { class: 'btn btn-danger btn-sm', text: '✕', onclick: async () => {
                if (await confirmDialog('Удалить заметку?', n.text.slice(0, 80))) {
                    store.state.project.notes = store.state.project.notes.filter(x => x.id !== n.id);
                    store.saveProject();
                    render(root);
                }
            }})
        ]);
        node.appendChild(actions);
        root.appendChild(node);
    }
}

function editNote(existing, cb) {
    const isNew = !existing;
    const n = existing || { id: 'n_' + Math.random().toString(36).slice(2, 8), text: '', anchor: null, createdAt: Date.now(), resolved: false };
    const input = el('textarea', { class: 'textarea', rows: 5, placeholder: 'Текст заметки' });
    input.value = n.text;
    openModal({
        title: isNew ? 'Новая заметка' : 'Заметка',
        body: input,
        actions: [
            { label: 'Отмена' },
            { label: isNew ? 'Создать' : 'Сохранить', kind: 'btn-primary', onClick: () => {
                const t = input.value.trim();
                if (!t) return false;
                n.text = t;
                if (isNew) store.state.project.notes.unshift(n);
                store.saveProject();
                cb ? cb() : render(document.getElementById('notesBody'));
            }}
        ]
    });
}
