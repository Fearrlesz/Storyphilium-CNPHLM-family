// Центральное состояние + сохранение в localStorage + подписки.
// Схема проекта v2: канонический текст `content` + производная модель блоков `blocks`.
import { parseBlocks, blocksToText, BLOCK_TYPES } from './parser.js';

const LS_PROJECTS = 'sp.projects';       // список имён
const LS_CURRENT  = 'sp.current';        // активный проект
const LS_PROJECT  = n => `sp.project.${n}`;
const LS_UI       = 'sp.ui';
const LS_DISCIPLINE = 'sp.discipline';
export const PROJECT_SCHEMA_VERSION = 2;

function localDateKey() {
    const date = new Date();
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function readJSON(key, fallback) {
    try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; } catch { return fallback; }
}
function writeJSON(key, value) {
    try {
        localStorage.setItem(key, JSON.stringify(value));
        return { ok: true };
    } catch (error) {
        console.error('LS write fail', key, error);
        return { ok: false, error };
    }
}

/* ---------- Модель блоков (схема v2) ---------- */
let blockSeq = 0;
export function makeBlockId() {
    blockSeq++;
    return `blk_${Date.now().toString(36)}_${blockSeq.toString(36)}`;
}

function cleanText(value) {
    return String(value ?? '')
        .replace(/\r\n?/g, '\n')
        .replace(/\n+/g, ' ')
        .trim();
}

export function normalizeBlock(block) {
    if (!block || typeof block !== 'object') return null;
    const type = BLOCK_TYPES.includes(block.type) ? block.type : 'action';
    const text = cleanText(block.text ?? block.content);
    if (!text) return null;
    return {
        id: typeof block.id === 'string' && block.id ? block.id : makeBlockId(),
        type,
        text
    };
}

export function normalizeBlocks(blocks) {
    return (Array.isArray(blocks) ? blocks : []).map(normalizeBlock).filter(Boolean);
}

export function blocksFromText(text) {
    return normalizeBlocks(parseBlocks(text));
}

function resolveBlocks(rawBlocks, content) {
    const normalized = normalizeBlocks(rawBlocks);
    if (normalized.length && blocksToText(normalized).trim() === String(content ?? '').trim()) {
        return normalized;
    }
    return blocksFromText(content);
}

const DEFAULT_CONTENT = `НАР. КВАРТИРА ИВАНА — ДЕНЬ

Иван сидит на диване, смотрит в стену. За окном шумят машины.

ИВАН
(вздыхая)
Опять этот кошмар. Сколько можно?

Он встаёт, подходит к окну.

ИНТ. КАФЕ «У КОФЕЙНИ» — УТРО

В кафе тихо играет джаз. Ольга и Дмитрий сидят за столиком у окна.

ОЛЬГА
Ты сегодня какой-то задумчивый.

ДМИТРИЙ
Просто мысли. Много мыслей.

ОЛЬГА
Рассказывай. Я слушаю.

ДМИТРИЙ
(пауза)
Не знаю, с чего начать.`;

const DEFAULT_PROJECT = () => {
    const content = DEFAULT_CONTENT;
    return {
        schemaVersion: PROJECT_SCHEMA_VERSION,
        name: 'default',
        content,
        blocks: blocksFromText(content),
        updatedAt: Date.now(),
        meta: {
            title: 'Новый сценарий', subtitle: '', author: '', format: 'film',
            genre: '', deadline: '', targetPages: 110, logline: '', synopsis: '', tags: [],
            draftDate: '', contact: '', copyright: ''
        },
        characters: [],
        beats: [],              // [{ id, act, title, description, sceneNum }]
        cards: {},              // { [sceneNum]: { purpose, conflict, location, tod, characters: [], mood } }
        notes: [],              // [{ id, text, anchor: { start, end, text, startBlock, endBlock, blockIndex }, createdAt, resolved }]
        versions: [],           // [{ id, name, content, createdAt, wordCount, auto }]
        sessions: [],           // [{ start, end, words, date }]
        dailyProgress: {},      // { 'YYYY-MM-DD': { words, minutes } }
        settings: { typography: 'manual' }
    };
};

function normalizeNote(note) {
    if (!note || typeof note !== 'object') return null;
    return {
        ...note,
        id: typeof note.id === 'string' && note.id ? note.id : 'n_' + Math.random().toString(36).slice(2, 8),
        text: String(note.text ?? ''),
        anchor: note.anchor && typeof note.anchor === 'object' ? note.anchor : null,
        createdAt: Number.isFinite(note.createdAt) ? note.createdAt : Date.now(),
        resolved: !!note.resolved
    };
}

/**
 * Приводит проект любой поддерживаемой схемы (0, 1, 2) к схеме v2.
 * Неизвестные поля сохраняются.
 */
export function migrateProject(project, name) {
    const defaults = DEFAULT_PROJECT();
    const p = project && typeof project === 'object' && !Array.isArray(project) ? project : {};
    const content = typeof p.content === 'string' ? p.content : defaults.content;
    const meta = p.meta && typeof p.meta === 'object' && !Array.isArray(p.meta)
        ? { ...defaults.meta, ...p.meta }
        : { ...defaults.meta };
    if (!Array.isArray(meta.tags)) meta.tags = [];

    Object.assign(p, {
        name: name || p.name || 'default',
        content,
        blocks: resolveBlocks(p.blocks, content),
        characters: Array.isArray(p.characters) ? p.characters : [],
        beats: Array.isArray(p.beats) ? p.beats : [],
        notes: Array.isArray(p.notes) ? p.notes.map(normalizeNote).filter(Boolean) : [],
        versions: Array.isArray(p.versions) ? p.versions : [],
        sessions: Array.isArray(p.sessions) ? p.sessions : [],
        cards: p.cards && typeof p.cards === 'object' && !Array.isArray(p.cards) ? p.cards : {},
        dailyProgress: p.dailyProgress && typeof p.dailyProgress === 'object' && !Array.isArray(p.dailyProgress) ? p.dailyProgress : {},
        meta,
        settings: p.settings && typeof p.settings === 'object' && !Array.isArray(p.settings)
            ? { ...defaults.settings, ...p.settings }
            : { ...defaults.settings },
        schemaVersion: PROJECT_SCHEMA_VERSION,
        updatedAt: Number.isFinite(p.updatedAt) ? p.updatedAt : Date.now()
    });
    return p;
}

class Store {
    constructor() {
        this.listeners = new Map();
        this.state = {
            currentProject: localStorage.getItem(LS_CURRENT) || 'default',
            project: null,
            ui: readJSON(LS_UI, { view: 'editor', theme: 'cosmic', focus: false, sidebarOpen: true, sideTab: 'scenes' }),
            discipline: readJSON(LS_DISCIPLINE, {
                goalDaily: 500,
                goalType: 'words',
                pomodoro: { work: 25, break: 5, state: 'idle', endsAt: null, mode: 'work' },
                sound: null
            }),
            saveStatus: 'saved',  // saved | dirty | saving | error
            saveError: null,
            projectLoadError: null,
            sessionStart: Date.now(),
            sessionWords: 0
        };
        this._ensureProject();
    }

    /* -------- pub/sub -------- */
    on(evt, fn) {
        if (!this.listeners.has(evt)) this.listeners.set(evt, new Set());
        this.listeners.get(evt).add(fn);
        return () => this.listeners.get(evt).delete(fn);
    }
    emit(evt, payload) {
        const set = this.listeners.get(evt);
        if (set) set.forEach(fn => { try { fn(payload); } catch (e) { console.error(e); } });
        const any = this.listeners.get('*');
        if (any) any.forEach(fn => fn(evt, payload));
    }

    /* -------- projects -------- */
    _listProjects() {
        let list = readJSON(LS_PROJECTS, null);
        if (!Array.isArray(list) || !list.length) {
            list = ['default'];
            this._handleWriteResult(writeJSON(LS_PROJECTS, list));
        }
        return list;
    }
    listProjects() { return this._listProjects(); }

    _ensureProject() {
        const names = this._listProjects();
        if (!names.includes(this.state.currentProject)) this.state.currentProject = names[0];
        let raw = null;
        let data = null;
        try {
            raw = localStorage.getItem(LS_PROJECT(this.state.currentProject));
            data = raw ? JSON.parse(raw) : null;
        } catch (error) {
            this.state.project = DEFAULT_PROJECT();
            this.state.projectLoadError = { error, raw };
            this._setSaveStatus('error', error);
            return;
        }
        const source = data && typeof data === 'object' && !Array.isArray(data) ? data : DEFAULT_PROJECT();
        const previousSchemaVersion = Number.isInteger(source.schemaVersion)
            ? source.schemaVersion
            : 0;
        if (previousSchemaVersion > PROJECT_SCHEMA_VERSION) {
            const error = new Error(`Unsupported project schema version: ${previousSchemaVersion}`);
            this.state.project = source;
            this.state.projectLoadError = { error, raw };
            this._setSaveStatus('error', error);
            return;
        }
        this.state.project = migrateProject(source, this.state.currentProject);
        this.state.projectLoadError = null;
        if (previousSchemaVersion < PROJECT_SCHEMA_VERSION && raw) this.saveProject();
        else this._setSaveStatus('saved');
    }

    loadProject(name) {
        const saved = this.state.projectLoadError ? { ok: true } : this.saveProject();
        if (!saved.ok) return false;
        try {
            localStorage.setItem(LS_CURRENT, name);
        } catch (error) {
            this.emit('storage:error', error);
            return false;
        }
        this.state.currentProject = name;
        this._ensureProject();
        this.emit('project:changed', name);
        this.emit('change');
        return true;
    }

    createProject(name, template = null) {
        const names = this._listProjects();
        if (names.includes(name)) return false;
        names.push(name);
        names.sort();
        const base = template ? migrateProject({ ...DEFAULT_PROJECT(), ...template }, name) : DEFAULT_PROJECT();
        base.name = name;
        const projectWrite = this._handleWriteResult(writeJSON(LS_PROJECT(name), base));
        if (!projectWrite.ok) return false;
        const listWrite = this._handleWriteResult(writeJSON(LS_PROJECTS, names));
        if (!listWrite.ok) {
            try { localStorage.removeItem(LS_PROJECT(name)); } catch {}
            return false;
        }
        return true;
    }

    deleteProject(name) {
        if (name === 'default') return false;
        const currentNames = this._listProjects();
        const names = currentNames.filter(n => n !== name);
        if (names.length === currentNames.length) return false;
        if (this.state.currentProject === name && !this.loadProject(names[0] || 'default')) return false;

        const listWrite = this._handleWriteResult(writeJSON(LS_PROJECTS, names));
        if (!listWrite.ok) {
            if (this.state.currentProject !== name) this.loadProject(name);
            return false;
        }
        try {
            localStorage.removeItem(LS_PROJECT(name));
        } catch (error) {
            this._setSaveStatus('error', error);
            return false;
        }
        return true;
    }

    /**
     * Импортирует проект из резервной копии или JSON-экспорта в текущий проект.
     * Более новые схемы отклоняются, чтобы не потерять данные.
     */
    importProjectData(payload) {
        const source = payload && typeof payload === 'object' && payload.project && typeof payload.project === 'object'
            ? payload.project
            : payload;
        if (!source || typeof source !== 'object' || Array.isArray(source)) {
            return { ok: false, error: new Error('Некорректные данные проекта') };
        }
        const version = Number.isInteger(source.schemaVersion) ? source.schemaVersion : 0;
        if (version > PROJECT_SCHEMA_VERSION) {
            return { ok: false, error: new Error(`Unsupported project schema version: ${version}`) };
        }
        if (this.state.projectLoadError) {
            return { ok: false, error: new Error('Текущий проект повреждён. Сначала экспортируйте резервную копию.') };
        }
        this.state.project = migrateProject({ ...source }, this.state.currentProject);
        this.state.projectLoadError = null;
        const saved = this.saveProject();
        this.emit('versions:changed');
        this.emit('project:changed', this.state.currentProject);
        this.emit('change');
        return saved.ok ? { ok: true, project: this.state.project } : { ok: false, error: saved.error };
    }

    saveProject() {
        if (!this.state.project) return { ok: false, error: new Error('No project is loaded') };
        if (this.state.projectLoadError) {
            const result = { ok: false, error: this.state.projectLoadError.error };
            this._setSaveStatus('error', result.error);
            return result;
        }
        const p = this.state.project;
        // Держим производную модель блоков синхронной с текстом (на случай прямых правок content).
        if (typeof p.content === 'string') {
            const current = Array.isArray(p.blocks) ? p.blocks : null;
            if (!current || blocksToText(current).trim() !== p.content.trim()) {
                p.blocks = blocksFromText(p.content);
            }
        }
        p.updatedAt = Date.now();
        this._setSaveStatus('saving');
        return this._handleWriteResult(
            writeJSON(LS_PROJECT(this.state.currentProject), p),
            { project: true }
        );
    }

    _handleWriteResult(result, { project = false } = {}) {
        if (project) this._setSaveStatus(result.ok ? 'saved' : 'error', result.error || null);
        else if (!result.ok) this.emit('storage:error', result.error);
        return result;
    }

    _setSaveStatus(status, error = null) {
        this.state.saveStatus = status;
        this.state.saveError = error;
        this.emit('save:status', status);
    }

    createBackup() {
        return {
            format: 'storyphilium-backup',
            schemaVersion: PROJECT_SCHEMA_VERSION,
            exportedAt: new Date().toISOString(),
            currentProject: this.state.currentProject,
            project: this.state.project,
            corruptProjectData: this.state.projectLoadError?.raw ?? null
        };
    }

    /* -------- content & blocks -------- */
    _applyContent(text, blocks = null, { external = false } = {}) {
        const prev = this.state.project.content || '';
        const prevW = prev.trim() ? prev.trim().split(/\s+/).length : 0;
        const newW = text.trim() ? text.trim().split(/\s+/).length : 0;
        const delta = newW - prevW;
        this.state.project.content = text;
        this.state.project.blocks = blocks || blocksFromText(text);
        if (delta > 0) this._addProgress(delta);
        this.state.sessionWords += Math.max(0, delta);
        this._scheduleSave();
        this.emit('content:changed', { external });
    }

    setContent(text, options = {}) {
        this._applyContent(String(text ?? ''), null, options);
    }

    setBlocks(blocks, options = {}) {
        const normalized = normalizeBlocks(blocks);
        this._applyContent(blocksToText(normalized), normalized, options);
    }

    getBlocks() {
        const p = this.state.project;
        if (!p) return [];
        return resolveBlocks(p.blocks, p.content || '');
    }

    _addProgress(deltaWords) {
        const key = localDateKey();
        const dp = this.state.project.dailyProgress;
        if (!dp[key]) dp[key] = { words: 0, minutes: 0 };
        dp[key].words += deltaWords;
    }

    /* -------- UI prefs -------- */
    setUI(patch) {
        Object.assign(this.state.ui, patch);
        this._handleWriteResult(writeJSON(LS_UI, this.state.ui));
        this.emit('ui:changed', patch);
    }
    setDiscipline(patch) {
        Object.assign(this.state.discipline, patch);
        this._handleWriteResult(writeJSON(LS_DISCIPLINE, this.state.discipline));
        this.emit('discipline:changed');
    }

    /* -------- autosave -------- */
    _scheduleSave() {
        this._setSaveStatus('dirty');
        clearTimeout(this._t);
        this._t = setTimeout(() => {
            this.saveProject();
        }, 700);
    }

    /* -------- versions -------- */
    addVersion(name, { auto = false } = {}) {
        const v = {
            id: 'v_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
            name: name || (auto ? 'Автоснимок' : 'Снимок'),
            content: this.state.project.content || '',
            createdAt: Date.now(),
            wordCount: (this.state.project.content || '').trim().split(/\s+/).filter(Boolean).length,
            auto
        };
        this.state.project.versions.unshift(v);
        // Ограничение: 30 снимков + авто-снимки храним не более 20
        const manual = this.state.project.versions.filter(x => !x.auto);
        const autos = this.state.project.versions.filter(x => x.auto).slice(0, 20);
        this.state.project.versions = [...manual.slice(0, 30), ...autos]
            .sort((a, b) => b.createdAt - a.createdAt);
        this.saveProject();
        this.emit('versions:changed');
        return v;
    }
    removeVersion(id) {
        this.state.project.versions = this.state.project.versions.filter(v => v.id !== id);
        this.saveProject();
        this.emit('versions:changed');
    }
    restoreVersion(id) {
        const v = this.state.project.versions.find(x => x.id === id);
        if (!v) return false;
        this.addVersion('Перед восстановлением');
        this.setContent(v.content);
        this.saveProject();
        this.emit('versions:changed');
        this.emit('content:changed');
        return true;
    }
}

export const store = new Store();
