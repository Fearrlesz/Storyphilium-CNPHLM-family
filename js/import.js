// Импорт сценариев и резервных копий: чистые парсеры + файловый диалог.
import { store, PROJECT_SCHEMA_VERSION } from './store.js';
import { blocksToText, normalizeScriptText } from './parser.js';
import { toast, confirmDialog } from './ui.js';

export function detectImportKind(filename) {
    const lower = String(filename || '').toLowerCase();
    if (lower.endsWith('.fdx')) return 'fdx';
    if (lower.endsWith('.fountain')) return 'fountain';
    if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'markdown';
    if (lower.endsWith('.json')) return 'json';
    return 'text';
}

function decodeEntities(text) {
    return String(text ?? '')
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, '&');
}

const FDX_TO_BLOCK = {
    'scene heading': 'scene',
    'character': 'character',
    'dialogue': 'dialogue',
    'parenthetical': 'parenthetical',
    'transition': 'transition',
    'action': 'action',
    'general': 'action'
};

/** Разбирает Final Draft XML в канонический текст сценария. */
export function parseFdx(text) {
    const src = String(text ?? '');
    const blocks = [];
    const paraRe = /<Paragraph\b([^>]*)>([\s\S]*?)<\/Paragraph>/gi;
    let m;
    while ((m = paraRe.exec(src))) {
        const attrs = m[1];
        const inner = m[2];
        const typeMatch = /\bType="([^"]+)"/i.exec(attrs) || /\bType='([^']+)'/i.exec(attrs);
        const type = FDX_TO_BLOCK[(typeMatch?.[1] || 'action').toLowerCase()] || 'action';
        const textParts = [];
        const textRe = /<Text\b[^>]*>([\s\S]*?)<\/Text>/gi;
        let tm;
        while ((tm = textRe.exec(inner))) {
            const plain = decodeEntities(tm[1].replace(/<[^>]+>/g, ''));
            if (plain.trim()) textParts.push(plain.trim());
        }
        if (!textParts.length) continue;
        const joined = textParts.join(' ').replace(/\s+/g, ' ').trim();
        if (joined) blocks.push({ type, text: joined });
    }
    if (!blocks.length) return { content: '', meta: {} };
    return { content: blocksToText(blocks), meta: {} };
}

const FOUNTAIN_META_KEYS = {
    'title': 'title',
    'subtitle': 'subtitle',
    'author': 'author',
    'authors': 'author',
    'credit': null,
    'draft date': 'draftDate',
    'date': 'draftDate',
    'contact': 'contact',
    'copyright': 'copyright',
    'logline': 'logline'
};

/** Разбирает Fountain: title page, сценарные пометки, служебные вставки. */
export function parseFountain(text) {
    const raw = normalizeScriptText(text);
    const lines = raw.split('\n');
    const meta = {};
    let start = 0;

    // Title page: блок «Ключ: значение» в самом начале до пустой строки.
    if (lines.length && /^[A-Za-z][A-Za-z0-9 _-]*:\s*/.test(lines[0])) {
        const pageMeta = {};
        let i = 0;
        let sawBlank = false;
        for (; i < lines.length; i++) {
            const line = lines[i];
            if (!line.trim()) { sawBlank = true; break; }
            const m = /^([^:]+):\s*(.*)$/.exec(line);
            if (!m) { break; }
            const key = m[1].trim().toLowerCase();
            if (key in FOUNTAIN_META_KEYS && FOUNTAIN_META_KEYS[key]) {
                const canonical = FOUNTAIN_META_KEYS[key];
                pageMeta[canonical] = pageMeta[canonical] ? `${pageMeta[canonical]}, ${m[2].trim()}` : m[2].trim();
            }
        }
        if (sawBlank) {
            Object.assign(meta, pageMeta);
            start = i + 1;
        }
    }

    const out = [];
    for (let i = start; i < lines.length; i++) {
        let line = lines[i].replace(/\s+$/, '');
        if (!line.trim()) { out.push(''); continue; }
        // Служебные вставки Fountain.
        line = line.replace(/\{\{[^}]*\}\}/g, '').replace(/\[\[[^\]]*\]\]/g, '');
        if (!line.trim()) continue;
        let trimmed = line.trim();
        if (trimmed.startsWith('>')) {
            const inner = trimmed.replace(/^>+\s*/, '').trim();
            if (!inner) continue;
            out.push(inner.toUpperCase());
            continue;
        }
        if (trimmed.startsWith('@')) { out.push(trimmed.slice(1).trim().toUpperCase()); continue; }
        if (trimmed.startsWith('!')) { out.push(trimmed.slice(1).trim()); continue; }
        if (trimmed.startsWith('.')) {
            const inner = trimmed.replace(/^\.+/, '').trim();
            out.push(inner.toUpperCase());
            continue;
        }
        // Экранированные символы Fountain.
        line = line.replace(/\\([*_])/g, '$1');
        out.push(line);
    }

    const content = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    return { content, meta };
}

function stripMdInline(text) {
    return String(text ?? '')
        .replace(/\\([*_`\\])/g, '$1')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/__([^_]+)__/g, '$1')
        .replace(/\*([^*\n]+)\*/g, '$1')
        .replace(/_([^_\n]+)_/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .trim();
}

/** Разбирает Markdown-экспорт (и вообще простой Markdown) в текст сценария. */
export function parseMarkdown(text) {
    const raw = normalizeScriptText(text);
    const lines = raw.split('\n');
    const meta = {};
    const out = [];
    let skippedTitle = false;
    for (const line of lines) {
        const t = line.trim();
        if (!t) { out.push(''); continue; }
        if (!skippedTitle && /^#\s+/.test(t)) {
            meta.title = stripMdInline(t.replace(/^#\s+/, ''));
            skippedTitle = true;
            continue;
        }
        if (/^##\s+/.test(t)) { out.push(stripMdInline(t.replace(/^#+\s+/, '')).toUpperCase()); continue; }
        if (/^>\s+/.test(t)) { out.push(stripMdInline(t.replace(/^>\s*/, ''))); continue; }
        out.push(stripMdInline(t));
    }
    return { content: out.join('\n').replace(/\n{3,}/g, '\n\n').trim(), meta };
}

function parseJsonImport(src) {
    let data;
    try {
        data = JSON.parse(src);
    } catch (error) {
        return { ok: false, error: new Error('Некорректный JSON: ' + error.message) };
    }
    if (data && typeof data === 'object' && !Array.isArray(data)) {
        const project = (data.project && typeof data.project === 'object' && !Array.isArray(data.project)) ? data.project : data;
        const looksLikeProject = project === data.project
            || data.format === 'storyphilium-backup'
            || data.format === 'screenarium'
            || typeof project.content === 'string'
            || Array.isArray(project.blocks);
        if (looksLikeProject && (typeof project.content === 'string' || Array.isArray(project.blocks) || project.meta)) {
            return { ok: true, kind: 'project', data: project, meta: project.meta || {} };
        }
    }
    return { ok: false, error: new Error('Файл не похож на проект Сторифилиума') };
}

/**
 * Определяет формат по имени файла и возвращает:
 *  - { ok: true, kind: 'project', data, meta } — полный проект/резервная копия;
 *  - { ok: true, kind: 'text', content, meta } — текст сценария;
 *  - { ok: false, error }.
 */
export function parseImportFile(filename, text) {
    const kind = detectImportKind(filename);
    const src = String(text ?? '').replace(/^\uFEFF/, '');

    if (kind === 'json') {
        const parsed = parseJsonImport(src);
        if (!parsed.ok) return parsed;
        const version = Number.isInteger(parsed.data.schemaVersion) ? parsed.data.schemaVersion : 0;
        if (version > PROJECT_SCHEMA_VERSION) {
            return { ok: false, error: new Error(`Unsupported project schema version: ${version}`) };
        }
        return parsed;
    }

    if (kind === 'fdx') {
        const parsed = parseFdx(src);
        if (!parsed.content.trim()) return { ok: false, error: new Error('В FDX-файле не найдено абзацев сценария') };
        return { ok: true, kind: 'text', content: parsed.content, meta: parsed.meta };
    }

    if (kind === 'fountain') {
        const parsed = parseFountain(src);
        if (!parsed.content.trim()) return { ok: false, error: new Error('Файл Fountain пуст') };
        return { ok: true, kind: 'text', content: parsed.content, meta: parsed.meta };
    }

    if (kind === 'markdown') {
        const parsed = parseMarkdown(src);
        if (!parsed.content.trim()) return { ok: false, error: new Error('Markdown-файл пуст') };
        return { ok: true, kind: 'text', content: parsed.content, meta: parsed.meta };
    }

    const content = normalizeScriptText(src).trim();
    if (!content) return { ok: false, error: new Error('Файл пуст') };
    return { ok: true, kind: 'text', content, meta: {} };
}

const IMPORT_META_FIELDS = ['title', 'subtitle', 'author', 'draftDate', 'contact', 'copyright', 'logline'];

function applyImportedMeta(meta) {
    if (!meta || !store.state.project) return;
    const projectMeta = store.state.project.meta || (store.state.project.meta = {});
    for (const key of IMPORT_META_FIELDS) {
        if (typeof meta[key] === 'string' && meta[key].trim()) projectMeta[key] = meta[key].trim();
    }
}

/** Импортирует файл в текущий проект (с подтверждением и снимком перед заменой текста). */
export async function importFromFile(file) {
    if (!file) return false;
    let text;
    try {
        text = await file.text();
    } catch (error) {
        toast('Не удалось прочитать файл: ' + (error?.message || 'ошибка'), 'err');
        return false;
    }
    const parsed = parseImportFile(file.name || 'import.txt', text);
    if (!parsed.ok) {
        toast('Импорт не удался: ' + (parsed.error?.message || 'неизвестный формат'), 'err');
        return false;
    }
    if (store.state.projectLoadError) {
        toast('Текущий проект повреждён. Сначала экспортируйте резервную копию.', 'err');
        return false;
    }

    if (parsed.kind === 'project') {
        const ok = await confirmDialog(
            'Импортировать проект?',
            `Файл «${file.name}» заменит проект «${store.state.currentProject}»: текст, метаданные, заметки, структуру и ревизии.`,
            { okLabel: 'Импортировать' }
        );
        if (!ok) return false;
        const result = store.importProjectData(parsed.data);
        if (!result.ok) {
            toast('Не удалось импортировать проект: ' + (result.error?.message || 'ошибка записи'), 'err');
            return false;
        }
        toast('Проект импортирован', 'ok');
        return true;
    }

    const content = String(parsed.content || '').trim();
    if (!content) {
        toast('В файле нет текста сценария', 'warn');
        return false;
    }
    const ok = await confirmDialog(
        'Импортировать сценарий?',
        `Текст из «${file.name}» заменит текущий сценарий. Перед заменой будет создан снимок.`,
        { okLabel: 'Импортировать' }
    );
    if (!ok) return false;

    store.addVersion('Перед импортом: ' + file.name);
    applyImportedMeta(parsed.meta);
    store.setContent(content, { external: true });
    const saved = store.saveProject();
    store.emit('project:changed', store.state.currentProject);
    if (saved.ok) toast('Сценарий импортирован', 'ok');
    else toast('Не удалось сохранить импортированный сценарий. Экспортируйте резервную копию.', 'err');
    return saved.ok;
}

/** Открывает системный диалог выбора файла и импортирует выбранный файл. */
export function pickImportFile() {
    if (typeof document === 'undefined') return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.fountain,.txt,.md,.markdown,.fdx,.json';
    input.style.display = 'none';
    input.addEventListener('change', () => {
        const file = input.files && input.files[0];
        input.remove();
        if (file) importFromFile(file);
    });
    document.body.appendChild(input);
    input.click();
}
