// Разбор текста сценария: блоки, сцены, персонажи, диалоги, ремарки, действия.
// Единая модель блоков используется редактором, читателем, импортом и экспортом.
const SCENE_RE = /^(НАР\.|ИНТ\.|ЭКСТ\.|НАРУЖ\.|ВНУТР\.|ИНТ\/ЭКСТ\.|ЭКСТ\/ИНТ\.|INT\/EXT\.|NAR\.|INT\.|EXT\.)/i;
const TRANSITION_RE = /^(ЗАТЕМНЕНИЕ|ПЕРЕХОД\s*:|НАПЛЫВ|СМАЗКА|CUT TO:|FADE|SMASH CUT|DISSOLVE|ТИТР|TITLES?)/i;
const PAREN_RE = /^\(.*\)$/;
const UPPER_NAME_RE = /^[А-ЯЁA-Z][А-ЯЁA-Z\s\-'0-9]*$/;
const CUE_EXT_RE = /\s*\([^()]*\)\s*$/;

export const BLOCK_TYPES = ['action', 'scene', 'character', 'dialogue', 'parenthetical', 'transition'];

export function normalizeScriptText(text) {
    return String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

const isSceneHeading = t => SCENE_RE.test(t);
const isTransition = t => TRANSITION_RE.test(t);
const isParenthetical = t => PAREN_RE.test(t);

// Строка-кандидат в имя персонажа: капс, без знаков конца предложения,
// допускается расширение в скобках: «ИВАН (В.О.)», «ALEX (CONT'D)».
function cueBase(t) {
    return String(t || '').replace(CUE_EXT_RE, '').trim();
}
function isUpperName(t) {
    const base = cueBase(t);
    return base.length >= 2 && base.length < 60 && UPPER_NAME_RE.test(base) && !isSceneHeading(t) && !isTransition(t);
}

// Имя персонажа распознаётся, только если сразу следующей непустой строкой
// идёт реплика или ремарка (без пустой строки-разделителя).
function isCharacterCueAt(lines, i) {
    const t = (lines[i] || '').trim();
    if (!isUpperName(t)) return false;
    const next = (lines[i + 1] || '').trim();
    if (!next) return false;
    if (isSceneHeading(next) || isTransition(next)) return false;
    if (isParenthetical(next)) return true;
    if (isUpperName(next)) return false;
    return true;
}

/**
 * Разбирает текст сценария на логические блоки (по одному абзацу/строке).
 * Возвращает массив { type, text, line }, где type — один из BLOCK_TYPES.
 * Пустые строки используются как разделители и в результат не попадают.
 */
export function parseBlocks(text) {
    const src = normalizeScriptText(text);
    if (!src.trim()) return [];
    const lines = src.split('\n');
    const blocks = [];
    let inDialogue = false;

    for (let i = 0; i < lines.length; i++) {
        const t = lines[i].trim();
        if (!t) { inDialogue = false; continue; }

        if (isSceneHeading(t)) {
            blocks.push({ type: 'scene', text: t, line: i });
            inDialogue = false;
            continue;
        }
        if (isTransition(t)) {
            blocks.push({ type: 'transition', text: t, line: i });
            inDialogue = false;
            continue;
        }
        if (isCharacterCueAt(lines, i)) {
            blocks.push({ type: 'character', text: t, line: i });
            inDialogue = true;
            continue;
        }
        if (inDialogue && isParenthetical(t)) {
            blocks.push({ type: 'parenthetical', text: t, line: i });
            continue;
        }
        if (inDialogue) {
            blocks.push({ type: 'dialogue', text: t, line: i });
            continue;
        }
        blocks.push({ type: 'action', text: t, line: i });
    }
    return blocks;
}

/**
 * Собирает блоки обратно в канонический текст:
 * реплика персонажа, ремарки и строки диалога идут через один перенос,
 * остальные абзацы — через пустую строку.
 */
export function blocksToText(blocks) {
    let out = '';
    let prevType = null;
    for (const block of (blocks || [])) {
        const type = BLOCK_TYPES.includes(block && block.type) ? block.type : 'action';
        const text = String(block && block.text != null ? block.text : '')
            .replace(/\u00A0/g, ' ')
            .replace(/[\r\n]+/g, ' ')
            .trim();
        if (!text) continue;
        if (prevType !== null) {
            const sameSpeech =
                (prevType === 'character' && (type === 'parenthetical' || type === 'dialogue')) ||
                ((prevType === 'parenthetical' || prevType === 'dialogue') && (type === 'parenthetical' || type === 'dialogue'));
            out += sameSpeech ? '\n' : '\n\n';
        }
        out += text;
        prevType = type;
    }
    return out;
}

export function parseScript(text) {
    const src = normalizeScriptText(text);
    const blocks = parseBlocks(src);
    const scenes = [];
    const charMap = new Map(); // name -> { name, dialogueWords, lines, scenes: Set }
    let currentScene = null;
    let dialogueTarget = null;

    const pushScene = () => { if (currentScene) scenes.push(currentScene); };

    for (const block of blocks) {
        const raw = block.text;

        if (block.type === 'scene') {
            pushScene();
            const prefix = (raw.match(SCENE_RE) || [''])[0].toUpperCase();
            const rest = raw.slice(prefix.length).replace(/^\s*[-–—]?\s*/, '');
            const parts = rest.split(/\s*[-–—]\s*/).filter(Boolean);
            currentScene = {
                num: scenes.length + 1,
                lineIndex: block.line,
                raw,
                prefix,
                location: parts[0] || '',
                tod: parts.slice(1).join(' — ') || '',
                characters: new Set(),
                words: 0,
                dialogueWords: 0,
                actionWords: 0,
                startLine: block.line,
                endLine: block.line
            };
            dialogueTarget = null;
            continue;
        }

        if (currentScene) currentScene.endLine = block.line;

        if (block.type === 'character') {
            dialogueTarget = raw;
            if (!charMap.has(raw)) charMap.set(raw, { name: raw, dialogueWords: 0, lines: 0, scenes: new Set() });
            if (currentScene) {
                charMap.get(raw).scenes.add(currentScene.num);
                currentScene.characters.add(raw);
            }
            continue;
        }

        if (block.type === 'parenthetical') continue; // часть предыдущего диалога

        if (block.type === 'transition') { dialogueTarget = null; continue; }

        const words = raw.split(/\s+/).filter(Boolean).length;

        if (block.type === 'dialogue' && dialogueTarget) {
            const c = charMap.get(dialogueTarget);
            if (c) { c.dialogueWords += words; c.lines += 1; }
            if (currentScene) {
                currentScene.dialogueWords += words;
                currentScene.words += words;
            }
        } else {
            dialogueTarget = null;
            if (currentScene) {
                currentScene.actionWords += words;
                currentScene.words += words;
            }
        }
    }
    pushScene();

    const characters = Array.from(charMap.values())
        .map(c => ({ ...c, scenesCount: c.scenes.size }))
        .sort((a, b) => b.dialogueWords - a.dialogueWords);

    return { scenes, characters };
}

export function countWords(text) {
    const t = (text || '').trim();
    if (!t) return 0;
    return t.split(/\s+/).filter(Boolean).length;
}

export function estimateReadTime(text) {
    // ~180 слов/мин для чтения вслух сценария
    const w = countWords(text);
    const min = Math.max(1, Math.round(w / 180));
    return min;
}

export function estimateScreenTime(text) {
    // Средний сценарий: ~1 страница / ~55 сек экранного времени.
    // Считаем «страницы» как 1000 знаков.
    const chars = (text || '').length;
    const pages = Math.max(1, Math.ceil(chars / 1000));
    const sec = pages * 55;
    return sec;
}

export function fmtDuration(sec) {
    if (!sec || sec < 60) return `${sec} сек`;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    if (m < 60) return s ? `${m} мин ${s} сек` : `${m} мин`;
    const h = Math.floor(m / 60);
    const rm = m % 60;
    return rm ? `${h} ч ${rm} мин` : `${h} ч`;
}

export function topWords(text, n = 15) {
    const stop = new Set(('и в во не что он на я с со как а то все она так его но да ты к у же вы за бы по только ее мне было вот от меня еще нет о из ему теперь когда даже ну вдруг ли если или ни быть был него до вас нибудь опять уж вам ведь там потом себя ничего ей может они тут где есть надо ней для мы тебя их чем была сам чтоб без будто чего раз тоже себе под будет ж тогда кто этот того потому этого какой совсем ним здесь этом один почти мой тем чтобы нее сейчас были куда зачем всех никогда можно при наконец два об другой хоть после над больше тот через эти нас про всего них какая много разве три эту моя впрочем хорошо свою этой перед иногда лучше чуть том нельзя такой им более всегда конечно всю между'.split(/\s+/)));
    const counts = new Map();
    const words = (text || '').toLowerCase().match(/[а-яёa-z]{4,}/g) || [];
    for (const w of words) {
        if (stop.has(w)) continue;
        counts.set(w, (counts.get(w) || 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]).slice(0, n);
}

export function extractLocations(scenes) {
    const map = new Map();
    for (const s of scenes) {
        if (!s.location) continue;
        const key = s.location.toUpperCase();
        map.set(key, (map.get(key) || 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
}
