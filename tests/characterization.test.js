import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parseScript } from '../js/parser.js';

const downloads = [];
const toastHost = { appendChild() {} };

class MemoryStorage {
  constructor(entries = {}) {
    this.values = new Map(Object.entries(entries));
    this.failWrites = new Map();
  }

  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) {
    if (this.failWrites.has(key)) throw this.failWrites.get(key);
    this.values.set(key, String(value));
  }
  removeItem(key) { this.values.delete(key); }
}

globalThis.localStorage = new MemoryStorage();

globalThis.document = {
  body: {
    appendChild(node) { node.parentNode = this; },
    removeChild(node) { node.parentNode = null; }
  },
  createElement(tag) {
    return {
      tagName: tag.toUpperCase(),
      attributes: {},
      style: {},
      setAttribute(name, value) { this.attributes[name] = String(value); },
      appendChild() {},
      remove() {},
      click() { downloads.at(-1).filename = this.attributes.download; }
    };
  },
  getElementById(id) { return id === 'toast-host' ? toastHost : null; }
};

globalThis.URL.createObjectURL = blob => {
  downloads.push({ blob, filename: null });
  return `blob:characterization-${downloads.length}`;
};
globalThis.URL.revokeObjectURL = () => {};
globalThis.setTimeout = callback => {
  callback();
  return 0;
};

const { store } = await import('../js/store.js');
const { exportHtml, exportFdx } = await import('../js/exports.js');
const { exportBackup } = await import('../js/exports.js');

async function createIsolatedStore(storage) {
  globalThis.localStorage = storage;
  const moduleUrl = `../js/store.js?test=${Date.now()}-${Math.random()}`;
  return (await import(moduleUrl)).store;
}

function setProject(content, meta) {
  store.state.currentProject = 'characterization';
  store.state.project = { content, meta, cards: {} };
}

test('парсер распознаёт русский заголовок и обычную реплику', () => {
  const result = parseScript('ИНТ. КАФЕ — ДЕНЬ\n\nМАРИЯ\nПривет!');

  assert.equal(result.scenes.length, 1);
  assert.equal(result.scenes[0].prefix, 'ИНТ.');
  assert.equal(result.characters[0].name, 'МАРИЯ');
  assert.equal(result.characters[0].dialogueWords, 1);
});

test('парсер распознаёт английский заголовок и разделяет локацию/время', () => {
  const result = parseScript('EXT. PARK - NIGHT\n\nALEX\nRun!');

  assert.equal(result.scenes.length, 1);
  assert.equal(result.scenes[0].prefix, 'EXT.');
  assert.equal(result.scenes[0].location, 'PARK');
  assert.equal(result.scenes[0].tod, 'NIGHT');
  assert.equal(result.characters[0].name, 'ALEX');
});

test('обычный диалог относится к последнему распознанному персонажу', () => {
  const result = parseScript('INT. ROOM - DAY\n\nИВАН\nПервая строка.\nВторая строка.');

  assert.equal(result.characters[0].lines, 2);
  assert.equal(result.characters[0].dialogueWords, 4);
  assert.equal(result.scenes[0].dialogueWords, 4);
});

test('пустой текст даёт пустые списки', () => {
  assert.deepEqual(parseScript(''), { scenes: [], characters: [] });
});

test('CRLF обрабатывается как разделитель строк', () => {
  const result = parseScript('INT. ROOM - DAY\r\n\r\nALEX\r\nHello.');

  assert.equal(result.scenes.length, 1);
  assert.equal(result.characters[0].name, 'ALEX');
});

test('BOM перед первым заголовком не мешает его распознать', () => {
  const result = parseScript('\uFEFFINT. ROOM - DAY\n\nALEX\nHello.');

  assert.equal(result.scenes.length, 1);
  assert.equal(result.scenes[0].raw, 'INT. ROOM - DAY');
});

test('HTML-экспорт сохраняет текущую структуру и экранирует текст', async () => {
  setProject('ИНТ. КОМНАТА — ДЕНЬ\n\nИВАН\nТише <сейчас>.', {
    title: 'Проверка <сценария>', author: ''
  });

  exportHtml();
  const html = (await downloads.at(-1).blob.text()).replace(/^\uFEFF/, '');

  assert.match(html, /<title>Проверка &lt;сценария&gt;<\/title>/);
  assert.match(html, /class="scene"/);
  assert.match(html, /class="char"/);
  assert.match(html, /class="dialogue"/);
  assert.match(html, /Тише &lt;сейчас&gt;\./);
  assert.match(html, /fonts\.googleapis\.com/);
});

test('FDX-экспорт сохраняет текущие типы абзацев и экранирует XML-текст', async () => {
  setProject('INT. ROOM - DAY\n\nALEX\nA & b', {});

  exportFdx();
  const xml = (await downloads.at(-1).blob.text()).replace(/^\uFEFF/, '');

  assert.match(xml, /<FinalDraft DocumentType="Script" Template="No" Version="5">/);
  assert.match(xml, /<Paragraph Type="Scene Heading"><Text>INT\. ROOM - DAY<\/Text><\/Paragraph>/);
  assert.match(xml, /<Paragraph Type="Character"><Text>ALEX<\/Text><\/Paragraph>/);
  assert.match(xml, /<Paragraph Type="Dialogue"><Text>A &amp; b<\/Text><\/Paragraph>/);
});

test('Tab сначала пытается дополнить имя, затем циклически меняет тип строки', async () => {
  const source = await readFile(new URL('../js/views/editor/editor.js', import.meta.url), 'utf8');

  assert.match(source, /if \(e\.key === 'Tab'\)[\s\S]*?completeCharacterName\(\)[\s\S]*?cycleLineType\(e\.shiftKey\)/);
});

test('Enter в конце строки вызывает smart-enter, а Enter в середине не перехватывается', async () => {
  const source = await readFile(new URL('../js/views/editor/editor.js', import.meta.url), 'utf8');

  assert.match(source, /if \(trimmed && !atEnd\) return/);
  assert.match(source, /else if \(e\.key === 'Enter'[\s\S]*?handleSmartEnter\(e\)/);
  assert.match(source, /if \(curType === 'scene'\)[\s\S]*?insert = '\\n\\n'/);
  assert.match(source, /curType === 'character' \|\| curType === 'dialogue'[\s\S]*?insert = '\\n' \+ ' '\.repeat\(LINE_INDENT\.dialogue\)/);
});

test('ошибка quota при сохранении оставляет статус error и не сообщает об успехе', async () => {
  const storage = new MemoryStorage();
  const store = await createIsolatedStore(storage);
  const quotaError = new Error('Storage quota exceeded');
  quotaError.name = 'QuotaExceededError';
  storage.failWrites.set('sp.project.default', quotaError);
  const statuses = [];
  store.on('save:status', status => statuses.push(status));

  store.setContent('Новый текст');

  assert.equal(store.state.saveStatus, 'error');
  assert.equal(store.state.saveError.name, 'QuotaExceededError');
  assert.deepEqual(statuses, ['dirty', 'saving', 'error']);
  assert.equal(storage.getItem('sp.project.default'), null);
});

test('успешная запись настроек не скрывает ошибку сохранения сценария', async () => {
  const storage = new MemoryStorage();
  const store = await createIsolatedStore(storage);
  const quotaError = new Error('Storage quota exceeded');
  quotaError.name = 'QuotaExceededError';
  storage.failWrites.set('sp.project.default', quotaError);
  store.setContent('Несохранённый сценарий');
  assert.equal(store.state.saveStatus, 'error');

  store.setUI({ theme: 'emerald' });

  assert.equal(store.state.saveStatus, 'error');
  assert.equal(storage.getItem('sp.ui') !== null, true);
});

test('повреждённый JSON сохраняется для восстановления и блокирует перезапись проекта', async () => {
  const corruptData = '{broken project json';
  const storage = new MemoryStorage({
    'sp.current': 'draft',
    'sp.projects': '["draft"]',
    'sp.project.draft': corruptData
  });
  const store = await createIsolatedStore(storage);

  assert.equal(store.state.saveStatus, 'error');
  assert.equal(store.state.projectLoadError.error.name, 'SyntaxError');
  assert.deepEqual(store.saveProject(), { ok: false, error: store.state.saveError });
  assert.equal(storage.getItem('sp.project.draft'), corruptData);
  assert.equal(store.createBackup().corruptProjectData, corruptData);
});

test('из повреждённого проекта можно переключиться без перезаписи raw JSON', async () => {
  const corruptData = '{broken project json';
  const storage = new MemoryStorage({
    'sp.current': 'draft',
    'sp.projects': '["draft","other"]',
    'sp.project.draft': corruptData,
    'sp.project.other': JSON.stringify({ schemaVersion: 1, content: 'Другой сценарий' })
  });
  const store = await createIsolatedStore(storage);

  assert.equal(store.loadProject('other'), true);
  assert.equal(store.state.currentProject, 'other');
  assert.equal(store.state.project.content, 'Другой сценарий');
  assert.equal(store.state.saveStatus, 'saved');
  assert.equal(storage.getItem('sp.project.draft'), corruptData);
});

test('сохранённый проект открывается повторно с последним текстом', async () => {
  const storage = new MemoryStorage();
  const store = await createIsolatedStore(storage);
  store.setContent('Сохранённый сценарий');

  const reopenedStore = await createIsolatedStore(storage);

  assert.equal(reopenedStore.state.project.content, 'Сохранённый сценарий');
  assert.equal(reopenedStore.state.saveStatus, 'saved');
});

test('удаление активного проекта не пересоздаёт его storage key', async () => {
  const storage = new MemoryStorage();
  const store = await createIsolatedStore(storage);

  assert.equal(store.createProject('draft'), true);
  assert.equal(store.loadProject('draft'), true);
  assert.equal(store.deleteProject('draft'), true);

  assert.equal(store.state.currentProject, 'default');
  assert.equal(storage.getItem('sp.project.draft'), null);
  assert.deepEqual(JSON.parse(storage.getItem('sp.projects')), ['default']);
});

test('старый проект мигрирует к текущей схеме без потери полей', async () => {
  const storage = new MemoryStorage({
    'sp.current': 'legacy',
    'sp.projects': '["legacy"]',
    'sp.project.legacy': JSON.stringify({
      content: 'Черновик старой схемы',
      meta: { author: 'Автор' },
      customField: 'keep me'
    })
  });

  const store = await createIsolatedStore(storage);
  const persisted = JSON.parse(storage.getItem('sp.project.legacy'));

  assert.equal(store.state.project.schemaVersion, 2);
  assert.equal(store.state.project.content, 'Черновик старой схемы');
  assert.equal(store.state.project.meta.author, 'Автор');
  assert.equal(store.state.project.customField, 'keep me');
  assert.equal(persisted.schemaVersion, 2);
});

test('проект с более новой версией схемы не перезаписывается старым клиентом', async () => {
  const original = JSON.stringify({ schemaVersion: 99, content: 'Новая схема' });
  const storage = new MemoryStorage({
    'sp.current': 'future',
    'sp.projects': '["future"]',
    'sp.project.future': original
  });
  const store = await createIsolatedStore(storage);

  assert.equal(store.state.saveStatus, 'error');
  assert.equal(store.state.projectLoadError.error.message, 'Unsupported project schema version: 99');
  assert.equal(store.saveProject().ok, false);
  assert.equal(storage.getItem('sp.project.future'), original);
  assert.equal(store.createBackup().corruptProjectData, original);
});

test('резервная копия экспортируется после ошибки quota', async () => {
  const storage = new MemoryStorage();
  const quotaError = new Error('Storage quota exceeded');
  quotaError.name = 'QuotaExceededError';
  storage.failWrites.set('sp.project.backup-check', quotaError);
  globalThis.localStorage = storage;
  store.state.currentProject = 'backup-check';
  store.state.project = { content: '', meta: {}, dailyProgress: {} };
  store.state.projectLoadError = null;
  store.setContent('Текст для резервной копии');

  assert.equal(store.state.saveStatus, 'error');
  assert.equal(store.state.saveError.name, 'QuotaExceededError');

  exportBackup();
  const backup = JSON.parse((await downloads.at(-1).blob.text()).replace(/^\uFEFF/, ''));

  assert.match(downloads.at(-1).filename, /backup-check_.*_backup\.json$/);
  assert.equal(backup.project.content, 'Текст для резервной копии');
  assert.equal(backup.corruptProjectData, null);
});

test('UI показывает четыре статуса и предлагает резервный экспорт только при ошибке', async () => {
  const source = await readFile(new URL('../js/main.js', import.meta.url), 'utf8');

  assert.match(source, /saved: 'Сохранено'[\s\S]*dirty: 'Есть несохранённые изменения'[\s\S]*saving: 'Сохранение…'[\s\S]*error: 'Ошибка сохранения'/);
  assert.match(source, /backupButton\.style\.display = status === 'error' \? '' : 'none'/);
  assert.match(source, /if \(store\.saveProject\(\)\.ok\) toast\('Сохранено', 'ok'\)/);
  assert.match(source, /if \(!store\.loadProject\(sel\.value\)\) sel\.value = store\.state\.currentProject/);
  assert.match(source, /if \(store\.deleteProject\(cur\)\)[\s\S]*?toast\('Удалено'\)[\s\S]*?else[\s\S]*?Не удалось удалить проект/);
});

test('действия UI не показывают успешное сохранение ревизии/данных после ошибки', async () => {
  const sources = await Promise.all([
    '../js/palette.js',
    '../js/views/characters/characters.js',
    '../js/views/structure/structure.js',
    '../js/views/notes/notes.js',
    '../js/views/editor/editor.js',
    '../js/views/versions/versions.js'
  ].map(path => readFile(new URL(path, import.meta.url), 'utf8')));

  assert.match(sources[0], /if \(store\.saveProject\(\)\.ok\) toast\('Сохранено'/);
  assert.match(sources[0], /if \(store\.state\.saveStatus === 'saved'\) toast\('Снимок сохранён'/);
  assert.match(sources[1], /if \(!store\.saveProject\(\)\.ok\)[\s\S]*?Не удалось сохранить/);
  assert.match(sources[2], /if \(store\.saveProject\(\)\.ok\) toast\('Шаблон применён/);
  assert.match(sources[3], /if \(store\.saveProject\(\)\.ok\) toast\('Заметка добавлена'/);
  assert.match(sources[4], /if \(store\.state\.saveStatus === 'saved'\) toast\('Снимок сохранён'/);
  assert.match(sources[5], /store\.restoreVersion\(v\.id\) && store\.state\.saveStatus === 'saved'/);
});