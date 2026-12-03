export const MAX_IMPORT_WRITES = 500;
export const MAX_IMPORT_BYTES = 6 * 1024 * 1024;
const maxFieldLength = 16384;
const encoder = new TextEncoder();
export const importBytes = value => encoder.encode(JSON.stringify(value)).length;
const cardFields = ['phraseEn', 'phraseRu', 'word', 'translation'];
const phraseFields = ['english', 'russian'];
const cardSources = ['ai', 'youtube', 'website', 'article', 'film', 'game', 'self', 'practice', 'social', 'book', 'other'];
const phraseSources = ['everyday', 'university', 'discussion', 'it', 'ai-cyber', 'academic'];

export function importContent(category, record) {
    const fields = category === 'cards' ? cardFields : phraseFields;
    return Object.fromEntries(fields.map(field => [field,
        typeof record[field] === 'string' ? record[field] :
            field === 'phraseEn' && typeof record.phrase === 'string' ? record.phrase : '']));
}

export function parseImport(category, text) {
    const fields = category === 'cards' ? cardFields : phraseFields;
    return text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/).flatMap((raw, index) => {
        if (!raw.trim()) return [];
        // Tabs allow literal dashes in any field. Otherwise prefer a spaced
        // separator, then accept unambiguous legacy compact separators.
        const parts = (raw.includes('\t') ? raw.split('\t')
            : /\s[—-]\s/.test(raw) ? raw.split(/(?<=\s)[—-](?=\s)/)
            : raw.includes('—') ? raw.split('—')
            : category === 'phrases' ? raw.split('-') : [raw]).map(value => value.trim());
        const row = { line: index + 1, raw };
        if (parts.length !== fields.length) {
            return [{ ...row, error: 'invalid-field-count',
                reason: `Expected ${fields.length} fields, found ${parts.length}. Use tabs when a field contains a separator.` }];
        }
        const missing = parts.findIndex(value => !value);
        if (missing !== -1) return [{ ...row, error: 'missing-field', reason: `Missing field: ${fields[missing]}.` }];
        const oversized = parts.findIndex(value => encoder.encode(value).length > maxFieldLength);
        if (oversized !== -1) return [{ ...row, error: 'field-too-long', reason: `Field is too long: ${fields[oversized]}.` }];
        return [{ ...row, content: Object.fromEntries(fields.map((field, i) => [field, parts[i]])) }];
    });
}

export const normalizeImportText = text => text.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();
const values = (category, record) => Object.values(importContent(category, record));
export const contentKey = (category, record) => JSON.stringify(values(category, record).map(normalizeImportText));

function keys(category, record) {
    const raw = values(category, record);
    const normalized = raw.map(normalizeImportText);
    const [english, russian] = category === 'cards' ? normalized.slice(2) : normalized;
    return [JSON.stringify(raw), JSON.stringify(normalized), JSON.stringify([english, russian]), english];
}

export function classifyImport(category, rows, existing) {
    const index = Array.from({ length: 4 }, () => new Map());
    const kinds = ['exact', 'normalized', 'conflict', 'different-meaning'];
    const replacementIndex = new Map();
    function add(keys, candidate) {
        keys.forEach((key, i) => {
            if (!index[i].has(key)) index[i].set(key, candidate);
        });
    }
    const replacementLevel = category === 'cards' ? 2 : 3;
    for (const record of existing) {
        const recordKeys = keys(category, record);
        add(recordKeys, { record });
        const replacementKey = recordKeys[replacementLevel];
        if (!replacementIndex.has(replacementKey)) replacementIndex.set(replacementKey, []);
        replacementIndex.get(replacementKey).push(record);
    }
    return rows.map(row => {
        if (row.error) return { ...row, kind: 'invalid' };
        const rowKeys = keys(category, row.content);
        const level = rowKeys.findIndex((key, i) => index[i].has(key));
        const match = level === -1 ? undefined : index[level].get(rowKeys[level]);
        const existingMatches = level === replacementLevel ? replacementIndex.get(rowKeys[level]) ?? [] : [];
        const classified = { ...row, kind: kinds[level] ?? 'unique', match, replacementTargets: existingMatches };
        add(rowKeys, { line: row.line, content: row.content });
        return classified;
    });
}

export function resolveImport(category, rows, decisions = new Map()) {
    const creates = [];
    const updates = [];
    const written = new Set();
    const resultKeys = new Set();
    let skipped = 0;
    for (const row of rows) {
        if (row.kind === 'invalid') continue;
        const defaultAction = ['unique', 'different-meaning'].includes(row.kind) ? 'create' : 'skip';
        const action = decisions.get(row.line) ?? defaultAction;
        if (action === 'skip') { skipped++; continue; }
        const key = contentKey(category, row.content);
        if (resultKeys.has(key)) throw new Error(`Line ${row.line} duplicates another selected change. Choose only one.`);
        resultKeys.add(key);
        if (action === 'create' && !['exact', 'normalized'].includes(row.kind)) {
            creates.push(row.content);
        } else {
            const target = row.replacementTargets.find(record => action === `replace:${record.id}`);
            if (!target || written.has(target.id)) throw new Error(`Line ${row.line}: select a distinct existing record to replace.`);
            written.add(target.id);
            updates.push({ id: target.id, previous: importContent(category, target), content: row.content });
        }
    }
    if (creates.length + updates.length > MAX_IMPORT_WRITES) {
        throw new Error(`Select at most ${MAX_IMPORT_WRITES} writes per import. No changes have been made.`);
    }
    if (importBytes({ creates, updates }) > MAX_IMPORT_BYTES) {
        throw new Error('The selected changes are too large for one atomic import. Split the input into smaller imports.');
    }
    return { creates, updates, skipped };
}

export function validateImportContent(category, content) {
    const fields = category === 'cards' ? cardFields : phraseFields;
    if (Object.keys(content).length !== fields.length || fields.some(field =>
        typeof content[field] !== 'string' || !content[field].trim() || encoder.encode(content[field]).length > maxFieldLength)) {
        throw new Error('The import contains invalid or oversized text fields.');
    }
}

export function validateImportSettings(category, { name, interval, sources, links, createDate }) {
    if (!['cards', 'phrases'].includes(category)) throw new Error('Choose a supported import type.');
    if (category === 'cards' && (!name?.trim() || encoder.encode(name).length > 512)) {
        throw new Error('Enter a dictionary name up to 512 bytes.');
    }
    if (!Number.isInteger(interval) || interval < 1 || interval > 365) throw new Error('Choose a review interval from 1 to 365 days.');
    const allowed = category === 'cards' ? cardSources : phraseSources;
    if (!Array.isArray(sources) || sources.some(source => !allowed.includes(source)) ||
        sources.length > allowed.length || (category === 'phrases' && sources.length !== 1)) {
        throw new Error('Choose a valid category or source.');
    }
    if (!Array.isArray(links) || links.length > 20 || links.some(link => encoder.encode(link).length > 4096)) {
        throw new Error('Use up to 20 links, each up to 4096 bytes.');
    }
    if (!createDate) return new Date();
    const date = new Date(`${createDate}T00:00:00`);
    const day = date.getDate();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(createDate) || !Number.isFinite(+date) ||
        day !== Number(createDate.slice(-2)) || date.getMonth() + 1 !== Number(createDate.slice(5, 7))) {
        throw new Error('Choose a valid creation date.');
    }
    return date;
}
