// Экспорт во все форматы. Общие правила: BOM для текстовых, аккуратные имена.
// Все форматы используют единую модель блоков сценария из parser.js.
import { store, PROJECT_SCHEMA_VERSION } from './store.js';
import { downloadBlob, escapeHtml, toast } from './ui.js';
import { parseScript, parseBlocks } from './parser.js';

function fileBase() {
    const name = store.state.currentProject || 'script';
    const d = new Date();
    const date = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
    return `${name}_${date}`;
}

function getContent() { return store.state.project?.content || ''; }
function getMeta() { return store.state.project?.meta || {}; }
function getBlocks() { return parseBlocks(getContent()); }

/* ---------- TXT ---------- */
export function exportTxt() {
    const c = getContent();
    if (!c.trim()) return toast('Сценарий пуст', 'warn');
    downloadBlob(c, fileBase() + '.txt', 'text/plain;charset=utf-8');
    toast('TXT сохранён', 'ok');
}

/* ---------- Fountain ---------- */
export function exportFountain() {
    const c = getContent();
    if (!c.trim()) return toast('Сценарий пуст', 'warn');
    const meta = getMeta();
    const head = [];
    head.push(`Title: ${meta.title || store.state.currentProject}`);
    if (meta.subtitle) head.push(`Subtitle: ${meta.subtitle}`);
    if (meta.author) head.push(`Author: ${meta.author}`);
    head.push('Credit: Сторифилиум');
    head.push(`Draft date: ${meta.draftDate || new Date().toLocaleDateString('ru-RU')}`);
    if (meta.contact) head.push(`Contact: ${meta.contact}`);
    if (meta.copyright) head.push(`Copyright: ${meta.copyright}`);
    if (meta.logline) head.push(`Logline: ${meta.logline}`);
    downloadBlob(`${head.join('\n')}\n\n${c}`, fileBase() + '.fountain', 'text/plain;charset=utf-8');
    toast('Fountain сохранён', 'ok');
}

/* ---------- JSON ---------- */
export function exportJson() {
    const data = {
        version: '2.0',
        format: 'screenarium',
        schemaVersion: PROJECT_SCHEMA_VERSION,
        exportedAt: new Date().toISOString(),
        project: store.state.project
    };
    downloadBlob(JSON.stringify(data, null, 2), fileBase() + '.json', 'application/json;charset=utf-8', { bom: false });
    toast('JSON сохранён', 'ok');
}

export function exportBackup() {
    const backup = store.createBackup();
    downloadBlob(
        JSON.stringify(backup, null, 2),
        fileBase() + '_backup.json',
        'application/json;charset=utf-8',
        { bom: false }
    );
    toast('Резервная копия экспортирована', 'ok');
}

/* ---------- Markdown ---------- */
function mdInline(text) {
    return String(text ?? '').replace(/([\\`*_])/g, '\\$1');
}

export function exportMarkdown() {
    const c = getContent();
    if (!c.trim()) return toast('Сценарий пуст', 'warn');
    const meta = getMeta();
    const blocks = getBlocks();
    const out = [];
    out.push(`# ${meta.title || store.state.currentProject}`);
    if (meta.author) out.push(`*${meta.author}*`);
    if (meta.logline) out.push(`\n> ${meta.logline}`);
    let prevType = null;
    for (const b of blocks) {
        const text = mdInline(b.text);
        if (b.type === 'scene') out.push(`\n## ${text}\n`);
        else if (b.type === 'transition') out.push(`\n> ${text}\n`);
        else if (b.type === 'character') out.push(`\n**${text}**  `);
        else if (b.type === 'parenthetical') out.push(`*${text}*  `);
        else if (b.type === 'dialogue') {
            if (prevType === 'character' || prevType === 'parenthetical' || prevType === 'dialogue') out.push(text + (prevType === 'dialogue' ? '  ' : ''));
            else out.push(`\n${text}`);
        } else out.push(`\n${text}\n`);
        prevType = b.type;
    }
    downloadBlob(out.join('\n'), fileBase() + '.md', 'text/markdown;charset=utf-8');
    toast('Markdown сохранён', 'ok');
}

/* ---------- RTF ---------- */
function rtfEscape(text) {
    let out = '';
    for (const ch of String(text ?? '')) {
        const code = ch.codePointAt(0);
        if (ch === '\\' || ch === '{' || ch === '}') out += '\\' + ch;
        else if (ch === '\t') out += '\\tab ';
        else if (code < 128) out += ch;
        else if (code <= 0xFFFF) out += `\\u${code > 32767 ? code - 65536 : code}?`;
        else {
            const cp = code - 0x10000;
            const hi = 0xD800 + (cp >> 10);
            const lo = 0xDC00 + (cp & 0x3FF);
            out += `\\u${hi - 65536}?\\u${lo - 65536}?`;
        }
    }
    return out;
}

const RTF_LAYOUT = {
    scene:         '\\ql\\b\\li0\\ri0\\sb240\\sa120 ',
    action:        '\\ql\\b0\\li0\\ri0\\sb0\\sa120 ',
    character:     '\\ql\\b\\li2880\\ri0\\sb120\\sa0 ',
    parenthetical: '\\ql\\b0\\i\\li2160\\ri2160\\sb0\\sa0 ',
    dialogue:      '\\ql\\b0\\i0\\li1440\\ri2160\\sb0\\sa120 ',
    transition:    '\\qr\\b\\li0\\ri0\\sb120\\sa120 '
};

export function exportRtf() {
    const c = getContent();
    if (!c.trim()) return toast('Сценарий пуст', 'warn');
    const meta = getMeta();
    const blocks = getBlocks();
    const info = [];
    if (meta.title) info.push(`{\\title ${rtfEscape(meta.title)}}`);
    if (meta.author) info.push(`{\\author ${rtfEscape(meta.author)}}`);
    const pars = blocks.map(b => {
        const layout = RTF_LAYOUT[b.type] || RTF_LAYOUT.action;
        return `${layout}${rtfEscape(b.text)}\\par`;
    });
    const rtf = `{\\rtf1\\ansi\\ansicpg1251\\deff0{\\fonttbl{\\f0\\froman\\fcharset204 Courier New;}}` +
        (info.length ? `{\\info${info.join('')}}` : '') +
        `\\paperw12240\\paperh15840\\margl2160\\margr1440\\margt1440\\margb1440\\f0\\fs24\n` +
        pars.join('\n') + '\n}';
    downloadBlob(rtf, fileBase() + '.rtf', 'application/rtf', { bom: false });
    toast('RTF сохранён', 'ok');
}

/* ---------- Final Draft (.fdx) ---------- */
const FDX_TYPES = {
    scene: 'Scene Heading',
    action: 'Action',
    character: 'Character',
    dialogue: 'Dialogue',
    parenthetical: 'Parenthetical',
    transition: 'Transition'
};

export function exportFdx() {
    const c = getContent();
    if (!c.trim()) return toast('Сценарий пуст', 'warn');
    const blocks = getBlocks();
    const paras = blocks.map(b => {
        const type = FDX_TYPES[b.type] || 'Action';
        return `<Paragraph Type="${type}"><Text>${escapeHtml(b.text)}</Text></Paragraph>`;
    });
    const xml = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<FinalDraft DocumentType="Script" Template="No" Version="5">
<Content>
${paras.join('\n')}
</Content>
</FinalDraft>`;
    downloadBlob(xml, fileBase() + '.fdx', 'application/xml;charset=utf-8');
    toast('Final Draft сохранён', 'ok');
}

/* ---------- Scene list (TXT) ---------- */
export function exportSceneList() {
    const { scenes, characters } = parseScript(getContent());
    if (!scenes.length) return toast('Сцен не найдено', 'warn');
    const cards = store.state.project?.cards || {};
    const lines = [];
    lines.push(`СПИСОК СЦЕН — ${getMeta().title || store.state.currentProject}`);
    lines.push('='.repeat(60));
    for (const s of scenes) {
        lines.push(`${String(s.num).padStart(3, ' ')}. ${s.raw}`);
        lines.push(`     Локация: ${s.location || '—'}   Время: ${s.tod || '—'}`);
        if (s.characters.size) lines.push(`     Персонажи: ${Array.from(s.characters).join(', ')}`);
        const card = cards[s.num];
        if (card) {
            if (card.purpose) lines.push(`     Цель сцены: ${card.purpose}`);
            if (card.conflict) lines.push(`     Конфликт: ${card.conflict}`);
            if (card.mood) lines.push(`     Настроение: ${card.mood}`);
        }
        lines.push('');
    }
    lines.push('='.repeat(60));
    lines.push(`Персонажей: ${characters.length}`);
    for (const ch of characters) lines.push(`  • ${ch.name} — реплик: ${ch.lines}, слов: ${ch.dialogueWords}, сцен: ${ch.scenesCount}`);
    downloadBlob(lines.join('\n'), fileBase() + '_scenes.txt', 'text/plain;charset=utf-8');
    toast('Список сцен сохранён', 'ok');
}

/* ---------- HTML ---------- */
export function exportHtml() {
    const c = getContent();
    if (!c.trim()) return toast('Сценарий пуст', 'warn');
    const meta = getMeta();
    const title = escapeHtml(meta.title || store.state.currentProject);
    const blocks = getBlocks();
    const body = blocks.map(b => {
        const cls = b.type === 'character' ? 'char'
            : b.type === 'parenthetical' ? 'paren'
            : b.type;
        return `<div class="${cls}">${escapeHtml(b.text)}</div>`;
    });
    const authorLine = meta.author ? `<div class="author">${escapeHtml(meta.author)}</div>` : '';
    const html = `<!DOCTYPE html>
<html lang="ru"><head><meta charset="UTF-8"><title>${title}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Courier+Prime:ital,wght@0,400;0,700;1,400;1,700&family=Playfair+Display:wght@400;700&display=swap" rel="stylesheet">
<style>
body{background:#f8f6f2;color:#1a1a1a;font-family:'Courier Prime','Courier New',monospace;margin:0;padding:40px 20px;line-height:1.6;font-size:12pt;}
.page{max-width:215.9mm;margin:0 auto;background:#fff;padding:25.4mm 25.4mm 25.4mm 38.1mm;box-shadow:0 8px 40px rgba(0,0,0,0.08);border-radius:6px;}
.title{text-align:center;margin-bottom:50px;padding-bottom:30px;border-bottom:2px solid #e8e0d6;}
.title h1{font-family:'Playfair Display',serif;font-size:34px;margin:0 0 6px;letter-spacing:2px;}
.title .sub{color:#8a7a6a;letter-spacing:4px;text-transform:uppercase;font-size:13px;}
.title .author{font-size:14px;margin-top:10px;}
.title .date{color:#b0a090;font-size:13px;margin-top:10px;}
.scene{font-weight:700;text-transform:uppercase;letter-spacing:1.5px;margin:28px 0 12px;padding-bottom:4px;border-bottom:1px solid #ece6de;}
.action{margin:8px 0;}
.char{font-weight:700;text-transform:uppercase;letter-spacing:2px;margin:16px 0 2px;padding-left:35%;}
.paren{font-style:italic;color:#6a5a4a;padding-left:28%;font-size:0.95em;}
.dialogue{padding-left:25%;padding-right:20%;margin:2px 0 8px;}
.transition{text-align:right;text-transform:uppercase;font-weight:700;margin:16px 0;}
@media print{body{background:#fff;padding:0;}.page{box-shadow:none;padding:0;max-width:none;}}
</style></head>
<body><div class="page">
<div class="title"><h1>${title}</h1><div class="sub">Сценарий</div>${authorLine}<div class="date">${new Date().toLocaleDateString('ru-RU',{day:'numeric',month:'long',year:'numeric'})}</div></div>
${body.join('\n')}
</div></body></html>`;
    downloadBlob(html, fileBase() + '.html', 'text/html;charset=utf-8');
    toast('HTML сохранён', 'ok');
}

/* ---------- PDF (через печать) ---------- */
export function buildPrintHtml(content, meta = {}) {
    const blocks = parseBlocks(content);
    const title = meta.title
        ? `<div class="p-titlepage"><div class="p-title">${escapeHtml(meta.title)}</div>${meta.author ? `<div class="p-author">${escapeHtml(meta.author)}</div>` : ''}<div class="p-draft">Сценарий</div></div>`
        : '';
    const body = blocks.map(b => `<div class="p-${b.type}">${escapeHtml(b.text)}</div>`).join('\n');
    return title + body;
}

export function exportPdf() {
    const c = getContent();
    if (!c.trim()) return toast('Сценарий пуст', 'warn');
    const target = document.getElementById('printContent');
    if (!target) return toast('Печать недоступна в этом окружении', 'err');
    target.innerHTML = buildPrintHtml(c, getMeta());
    window.print();
}

export function runExport(format) {
    switch (format) {
        case 'txt': return exportTxt();
        case 'fountain': return exportFountain();
        case 'json': return exportJson();
        case 'md': return exportMarkdown();
        case 'rtf': return exportRtf();
        case 'fdx': return exportFdx();
        case 'scenes': return exportSceneList();
        case 'html': return exportHtml();
        case 'pdf': return exportPdf();
        default: return toast('Неизвестный формат', 'err');
    }
}

export const EXPORT_FORMATS = [
    { id: 'txt', label: 'TXT' },
    { id: 'fountain', label: 'Fountain' },
    { id: 'fdx', label: 'Final Draft (.fdx)' },
    { id: 'md', label: 'Markdown' },
    { id: 'rtf', label: 'RTF' },
    { id: 'html', label: 'HTML (типографский)' },
    { id: 'pdf', label: 'PDF (печать)' },
    { id: 'scenes', label: 'Список сцен' },
    { id: 'json', label: 'JSON (полный проект)' }
];
