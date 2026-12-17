import assert from 'node:assert/strict';
import test from 'node:test';
import { parseBlocks, blocksToText, BLOCK_TYPES } from '../js/parser.js';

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
  return `blob:upgrade-${downloads.length}`;
};
globalThis.URL.revokeObjectURL = () => {};
globalThis.setTimeout = callback => {
  callback();
  return 0;
};

const { store, PROJECT_SCHEMA_VERSION } = await import('../js/store.js');
const {
  exportFountain, exportFdx, exportRtf, exportMarkdown, exportJson
} = await import('../js/exports.js');
const {
  parseFountain, parseFdx, parseMarkdown, parseImportFile, detectImportKind
} = await import('../js/import.js');

async function createIsolatedStore(storage) {
  globalThis.localStorage = storage;
  const moduleUrl = `../js/store.js?upgrade=${Date.now()}-${Math.random()}`;
  return (await import(moduleUrl)).store;
}

function setProject(content, meta = {}) {
  store.state.currentProject = 'upgrade';
  store.state.project = { content, meta, cards: {} };
}

async function lastDownloadText() {
  return (await downloads.at(-1).blob.text()).replace(/^\uFEFF/, '');
}

/* ================= Единый парсер блоков ================= */

test('parseBlocks: ремарка отделяется от диалога, а имя без реплики — действие', () => {
  const blocks = parseBlocks('ИНТ. КАФЕ — ДЕНЬ\n\nОЛЬГА\n(тихо)\nПривет.\n\nЗАТЕМНЕНИЕ:\n\nПРОСТО КАПС');

  assert.deepEqual(blocks.map(b => b.type), [
    'scene', 'character', 'parenthetical', 'dialogue', 'transition', 'action'
  ]);
  assert.ok(blocks.every(b => BLOCK_TYPES.includes(b.type)));
});

test('blocksToText: реплика собирается через один перенос, абзацы — через пустую строку', () => {
  const blocks = [
    { type: 'scene', text: 'НАР. УЛИЦА — НОЧЬ' },
    { type: 'action', text: 'Дождь.' },
    { type: 'character', text: 'ИВАН' },
    { type: 'parenthetical', text: '(шёпотом)' },
    { type: 'dialogue', text: 'Сюда.' },
    { type: 'transition', text: 'ЗАТЕМНЕНИЕ:' }
  ];
  const text = blocksToText(blocks);

  assert.equal(
    text,
    'НАР. УЛИЦА — НОЧЬ\n\nДождь.\n\nИВАН\n(шёпотом)\nСюда.\n\nЗАТЕМНЕНИЕ:'
  );
});

test('parseBlocks ↔ blocksToText: канонический текст и блоки взаимно обратимы', () => {
  const source = [
    'ИНТ. КВАРТИРА — УТРО',
    '',
    'Свет падает на стол.',
    '',
    'МАРИЯ',
    '(улыбаясь)',
    'Доброе утро.',
    'Как спалось?',
    '',
    'ПЕРЕХОД:',
    '',
    'EXT. PARK - NIGHT',
    '',
    'ALEX',
    'Run!'
  ].join('\n');

  const once = blocksToText(parseBlocks(source));
  assert.equal(once, source);
  assert.equal(blocksToText(parseBlocks(once)), source);
});

/* ================= Схема v2 и импорт проекта ================= */

test('схема по умолчанию — v2, проект содержит производные blocks', async () => {
  const storage = new MemoryStorage();
  const s = await createIsolatedStore(storage);

  assert.equal(PROJECT_SCHEMA_VERSION, 2);
  assert.equal(s.state.project.schemaVersion, 2);
  assert.ok(Array.isArray(s.state.project.blocks));
  assert.ok(s.state.project.blocks.length > 0);
  assert.equal(blocksToText(s.state.project.blocks), s.state.project.content);
  assert.deepEqual(s.state.project.notes, []);
  assert.deepEqual(s.state.project.settings, { typography: 'manual' });
});

test('миграция v1: устаревшие blocks пересобираются из content, поля сохраняются', async () => {
  const storage = new MemoryStorage({
    'sp.current': 'v1',
    'sp.projects': '["v1"]',
    'sp.project.v1': JSON.stringify({
      schemaVersion: 1,
      content: 'ИНТ. ДОМ — ДЕНЬ\n\nАНЯ\nПривет.',
      blocks: [{ type: 'action', text: 'совсем другой текст' }],
      meta: { author: 'Автор' },
      customField: { keep: true }
    })
  });

  const s = await createIsolatedStore(storage);
  const persisted = JSON.parse(storage.getItem('sp.project.v1'));

  assert.equal(s.state.project.schemaVersion, 2);
  assert.deepEqual(s.state.project.blocks.map(b => b.type), ['scene', 'character', 'dialogue']);
  assert.deepEqual(s.state.project.customField, { keep: true });
  assert.equal(persisted.schemaVersion, 2);
  assert.deepEqual(persisted.blocks.map(b => b.type), ['scene', 'character', 'dialogue']);
});

test('миграция v1: корректные blocks с id сохраняются', async () => {
  const blocks = [
    { id: 'blk_scene', type: 'scene', text: 'INT. ROOM - DAY' },
    { id: 'blk_action', type: 'action', text: 'Silence.' }
  ];
  const storage = new MemoryStorage({
    'sp.current': 'keep',
    'sp.projects': '["keep"]',
    'sp.project.keep': JSON.stringify({
      schemaVersion: 1,
      content: blocksToText(blocks),
      blocks
    })
  });

  const s = await createIsolatedStore(storage);
  assert.deepEqual(s.state.project.blocks.map(b => b.id), ['blk_scene', 'blk_action']);
});

test('store.importProjectData импортирует резервную копию и отклоняет будущую схему', async () => {
  const storage = new MemoryStorage();
  const s = await createIsolatedStore(storage);

  const backup = {
    format: 'storyphilium-backup',
    schemaVersion: 2,
    project: {
      schemaVersion: 2,
      content: 'EXT. PARK - NIGHT\n\nALEX\nHi!',
      meta: { title: 'Импортированный' },
      notes: [{ text: 'заметка' }]
    }
  };
  const ok = s.importProjectData(backup);
  assert.equal(ok.ok, true);
  assert.equal(s.state.project.meta.title, 'Импортированный');
  assert.equal(s.state.project.notes.length, 1);
  assert.equal(s.state.project.notes[0].resolved, false);
  assert.deepEqual(s.state.project.blocks.map(b => b.type), ['scene', 'character', 'dialogue']);

  const future = s.importProjectData({ schemaVersion: 99, content: 'нельзя' });
  assert.equal(future.ok, false);
  assert.match(future.error.message, /Unsupported project schema version: 99/);
  assert.equal(s.state.project.meta.title, 'Импортированный');
});

/* ================= Импорт файлов ================= */

test('detectImportKind распознаёт расширения', () => {
  assert.equal(detectImportKind('a.FOUNTAIN'), 'fountain');
  assert.equal(detectImportKind('a.fdx'), 'fdx');
  assert.equal(detectImportKind('a.md'), 'markdown');
  assert.equal(detectImportKind('a.json'), 'json');
  assert.equal(detectImportKind('a.txt'), 'text');
  assert.equal(detectImportKind(''), 'text');
});

test('parseFountain: title page, служебные вставки и переходы', () => {
  const parsed = parseFountain(
    '\uFEFFTitle: Мой фильм\nAuthor: Иван\nDraft date: 2026\n\n' +
    'INT. ROOM - DAY\n\n[[заметка автора]]\n\n> CUT TO:\n\nALEX\n(тихо)\nHello {{revision}}.'
  );

  assert.equal(parsed.meta.title, 'Мой фильм');
  assert.equal(parsed.meta.author, 'Иван');
  assert.equal(parsed.meta.draftDate, '2026');
  assert.match(parsed.content, /^INT\. ROOM - DAY/);
  assert.match(parsed.content, /CUT TO:/);
  assert.doesNotMatch(parsed.content, /заметка автора|revision/);
  assert.match(parsed.content, /Hello \./);
  assert.deepEqual(parseFountain('\n\n').content, '');
});

test('parseFdx: типы абзацев, сущности и много <Text> в абзаце', () => {
  const fdx = `<?xml version="1.0" encoding="UTF-8"?>
<FinalDraft DocumentType="Script" Template="No" Version="5">
<Content>
<Paragraph Type="Scene Heading"><Text>INT. ROOM - DAY</Text></Paragraph>
<Paragraph Type="Character"><Text>ALEX</Text></Paragraph>
<Paragraph Type="Parenthetical"><Text>(тихо)</Text></Paragraph>
<Paragraph Type="Dialogue"><Text>A &amp; </Text><Text>B &lt; C</Text></Paragraph>
<Paragraph Type="Transition"><Text>CUT TO:</Text></Paragraph>
</Content>
</FinalDraft>`;
  const parsed = parseFdx(fdx);

  assert.equal(
    parsed.content,
    'INT. ROOM - DAY\n\nALEX\n(тихо)\nA & B < C\n\nCUT TO:'.replace('CUT TO:', 'CUT TO:')
  );
  assert.equal(parseFdx('<FinalDraft></FinalDraft>').content, '');
});

test('parseImportFile: JSON-проект, Markdown, TXT и ошибки', () => {
  const jsonProject = JSON.stringify({
    format: 'screenarium',
    schemaVersion: 2,
    project: { content: 'INT. ROOM - DAY', meta: { title: 'JSON' } }
  });
  const fromJson = parseImportFile('backup.json', jsonProject);
  assert.equal(fromJson.ok, true);
  assert.equal(fromJson.kind, 'project');
  assert.equal(fromJson.data.meta.title, 'JSON');

  const future = parseImportFile('future.json', JSON.stringify({ schemaVersion: 99, content: 'x' }));
  assert.equal(future.ok, false);
  assert.match(future.error.message, /Unsupported project schema version: 99/);

  const badJson = parseImportFile('bad.json', '{broken');
  assert.equal(badJson.ok, false);
  assert.match(badJson.error.message, /Некорректный JSON/);

  const alien = parseImportFile('alien.json', JSON.stringify({ hello: 'world' }));
  assert.equal(alien.ok, false);

  const md = parseImportFile('script.md', '# Заголовок\n\n## ИНТ. ДОМ — ДЕНЬ\n\n**АНЯ**  \n*тихо*  \nПривет');
  assert.equal(md.ok, true);
  assert.equal(md.meta.title, 'Заголовок');
  assert.match(md.content, /^ИНТ\. ДОМ — ДЕНЬ/);
  assert.match(md.content, /АНЯ/);
  assert.doesNotMatch(md.content, /\*\*/);

  const txt = parseImportFile('script.txt', '\uFEFFИНТ. ДОМ — ДЕНЬ\r\n\r\nАНЯ\r\nПривет');
  assert.equal(txt.ok, true);
  assert.equal(txt.kind, 'text');
  assert.equal(txt.content, 'ИНТ. ДОМ — ДЕНЬ\n\nАНЯ\nПривет');

  const empty = parseImportFile('empty.txt', '   ');
  assert.equal(empty.ok, false);
});

/* ================= Экспорт из единой модели блоков ================= */

test('Fountain-экспорт: title page и канонический текст', async () => {
  setProject('ИНТ. ДОМ — ДЕНЬ\n\nАНЯ\n(тихо)\nПривет.', {
    title: 'Фильм', author: 'Автор', logline: 'Логлайн'
  });
  exportFountain();
  const text = await lastDownloadText();

  assert.match(text, /^Title: Фильм/);
  assert.match(text, /Author: Автор/);
  assert.match(text, /Logline: Логлайн/);
  assert.match(text, /ИНТ\. ДОМ — ДЕНЬ\n\nАНЯ\n\(тихо\)\nПривет\.$/);
  const back = parseFountain(text);
  assert.equal(back.content, 'ИНТ. ДОМ — ДЕНЬ\n\nАНЯ\n(тихо)\nПривет.');
  assert.equal(back.meta.title, 'Фильм');
  assert.equal(back.meta.author, 'Автор');
});

test('RTF-экспорт: STARC-отступы, юникод и абзацы с \\par', async () => {
  setProject('INT. ROOM - DAY\n\nALEX\n(тихо)\nHello — «мир»', { title: 'RTF' });
  exportRtf();
  const rtf = await lastDownloadText();

  assert.match(rtf, /^\{\\rtf1/);
  assert.match(rtf, /\\paperw12240\\paperh15840\\margl2160\\margr1440\\margt1440\\margb1440/);
  assert.match(rtf, /\\li2880[^}]*ALEX/);
  assert.match(rtf, /\\i\\li2160/);
  assert.match(rtf, /\\li1440\\ri2160/);
  assert.match(rtf, /\\u1084\?/); // «м» в юникод-экранировании RTF
  assert.equal((rtf.match(/\\par/g) || []).length >= 4, true);
});

test('FDX-экспорт: все шесть типов абзацев из блоков', async () => {
  setProject('INT. ROOM - DAY\n\nSam looks.\n\nALEX\n(тихо)\nHello.\n\nCUT TO:', {});
  exportFdx();
  const xml = await lastDownloadText();

  for (const type of ['Scene Heading', 'Action', 'Character', 'Parenthetical', 'Dialogue', 'Transition']) {
    assert.match(xml, new RegExp(`<Paragraph Type="${type}">`));
  }
  assert.match(xml, /<Paragraph Type="Parenthetical"><Text>\(тихо\)<\/Text><\/Paragraph>/);
  assert.match(xml, /<Paragraph Type="Transition"><Text>CUT TO:<\/Text><\/Paragraph>/);
});

test('Markdown-экспорт: заголовок, сцена, персонаж и ремарка', async () => {
  setProject('ИНТ. ДОМ — ДЕНЬ\n\nАНЯ\n(тихо)\nПривет.', { title: 'MD', author: 'Автор' });
  exportMarkdown();
  const md = await lastDownloadText();

  assert.match(md, /^# MD/);
  assert.match(md, /## ИНТ\. ДОМ — ДЕНЬ/);
  assert.match(md, /\*\*АНЯ\*\*/);
  assert.match(md, /\*\(тихо\)\*/);
  assert.match(md, /Привет\./);
});

test('JSON-экспорт: схема v2 и модель blocks', async () => {
  setProject('INT. ROOM - DAY\n\nALEX\nHello.', { title: 'JSON' });
  exportJson();
  const data = JSON.parse(await lastDownloadText());

  assert.equal(data.schemaVersion, 2);
  assert.equal(data.format, 'screenarium');
  assert.equal(data.project.content, 'INT. ROOM - DAY\n\nALEX\nHello.');
});
