import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { classifyImport, parseImport, resolveImport, validateImportSettings } from '../import-plan.js';
import { rejectNextWrite, store } from './firestore-mock.mjs';

registerHooks({
    resolve(name, context, next) {
        return name === 'firebase/app' || name === 'firebase/firestore'
            ? { shortCircuit: true, url: new URL('./firestore-mock.mjs', import.meta.url).href }
            : next(name, context);
    }
});
const { authorizeLearning } = await import('../learning-session.js');
authorizeLearning('test-owner', Date.now() + 60000);
const { persistImport, readImportRecords } = await import('../db.js');
const cards = { name: 'Stage Six', interval: 1, sources: ['book'], links: [], createDate: '2020-01-01' };
const phrases = { interval: 1, sources: ['everyday'], links: [], createDate: '2020-01-01' };
const make = (category, lines, existing = []) => classifyImport(category, parseImport(category, lines), existing);
const plan = (category, lines, existing) => resolveImport(category, make(category, lines, existing));

test('parses vocabulary and phrases with CRLF, tabs, Unicode and meaningful dashes', () => {
    const rows = parseImport('cards', '\uFEFF\r\nIt’s a re-entry — again.\tЭто повторный вход — снова.\tre-entry\tповторный вход\r\n');
    assert.equal(rows[0].line, 2);
    assert.deepEqual(rows[0].content, {
        phraseEn: 'It’s a re-entry — again.', phraseRu: 'Это повторный вход — снова.',
        word: 're-entry', translation: 'повторный вход'
    });
    assert.equal(parseImport('phrases', 'Well-known — Хорошо известный')[0].content.english, 'Well-known');
    assert.equal(parseImport('phrases', 'Hello-Привет')[0].content.russian, 'Привет');
    assert.equal(parseImport('cards', 'Context — Контекст — Word — Слово')[0].content.translation, 'Слово');
});

test('reports structured invalid lines and never truncates ambiguous ones', () => {
    const rows = parseImport('phrases', 'Hi — Привет\n\nBad line\nToo — many — parts\nHey\t\n — Перевод');
    assert.equal(rows.length, 5);
    assert.equal(rows[1].line, 3);
    assert.equal(rows[1].raw, 'Bad line');
    assert.equal(rows[1].error, 'invalid-field-count');
    assert.equal(rows[2].error, 'invalid-field-count');
    assert.equal(rows[3].error, 'missing-field');
    assert.equal(rows[4].error, 'missing-field');
    assert.ok(rows[4].reason);
    assert.equal(resolveImport('phrases', classifyImport('phrases', rows, [])).creates.length, 1);
    assert.throws(() => validateImportSettings('phrases', { ...phrases, createDate: '2026-02-30' }), /valid creation/);
});

test('distinguishes exact and normalized duplicates, conflicts, and different meanings', () => {
    const base = { id: 'existing', ...parseImport('cards', 'Café by the bank — Кафе у банка — bank — банк')[0].content };
    const rows = make('cards', [
        'Café by the bank — Кафе у банка — bank — банк',
        'CAFE\u0301  by the bank — кафе у банка — BANK — БАНК',
        'This bank is open — Этот банк открыт — bank — банк',
        'The river bank — Берег реки — bank — берег реки',
        'The river bank — Берег реки — bank — берег реки',
        'A shop — Магазин — shop — магазин'
    ].join('\n'), [base]);
    assert.deepEqual(rows.map(row => row.kind), ['exact', 'normalized', 'conflict', 'different-meaning', 'exact', 'unique']);
    assert.equal(rows[4].match.line, 4);
    const decisions = new Map([[3, 'replace:existing'], [6, 'skip']]);
    const resolved = resolveImport('cards', rows, decisions);
    assert.equal(resolved.updates[0].content.phraseEn, 'This bank is open');
    assert.equal(resolved.creates[0].translation, 'берег реки');
    assert.equal(resolved.skipped, 4);
});

test('rejects repeated selected replacements and plans above 500 writes', () => {
    const input = Array.from({ length: 501 }, (_, i) => `Line ${i} — Строка ${i}`).join('\n');
    assert.throws(() => plan('phrases', input, []), /at most 500/);
    const existing = [{ id: 'a', phraseEn: 'A', phraseRu: 'А', word: 'word', translation: 'слово' }];
    const rows = make('cards', 'B — Б — word — слово\nC — В — word — слово', existing);
    assert.throws(() => resolveImport('cards', rows, new Map([[1, 'replace:a'], [2, 'replace:a']])), /distinct/);
});

test('writes nothing during snapshot, planning or cancelled date confirmation', async () => {
    const existing = await readImportRecords('cards', cards.name);
    const selection = plan('cards', 'Example — Пример — sample — образец', existing);
    assert.equal(store.cards.size, 0);
    const result = await persistImport('cards', selection, cards, existing, async () => false);
    assert.equal(result, null);
    assert.equal(store.cards.size, 0);
});

test('atomically imports and replaces content while preserving stored metadata', async () => {
    const old = { dictionaryName: cards.name, word: 'bank', translation: 'банк', phrase: 'Original',
        phraseEn: 'Old example', phraseRu: 'Пример', createdAt: '01.01.20:00.00.00',
        createdAtRaw: new Date(2020, 0, 1), nextReviewDate: new Date(2027, 0, 7), learnedAt: new Date(2025, 0, 1),
        status: 'finished', interval: 14, links: ['https://example.test/'], sources: ['book'],
        reviewTracking: { groupId: 'group', count: 6, legacy: true, operationId: 'op', scheduledFor: new Date(2027, 0, 7).toISOString() } };
    store.cards.set('legacy', structuredClone(old));
    const existing = await readImportRecords('cards', cards.name);
    const rows = make('cards', 'New example — Новый пример — bank — банк\nBank of a river — Берег реки — bank — берег реки', existing);
    const selection = resolveImport('cards', rows, new Map([[1, 'replace:legacy']]));
    assert.deepEqual(await persistImport('cards', selection, cards, existing), { created: 1, updated: 1 });
    assert.deepEqual(store.cards.get('legacy'), { ...old, phraseEn: 'New example', phraseRu: 'Новый пример' });
    assert.deepEqual([...store.cards.values()].find(card => card.translation === 'берег реки').reviewTracking, old.reviewTracking);
});

test('a rejected or interrupted write leaves the mock transaction unchanged', async () => {
    const selection = plan('phrases', 'Good — Хорошо\nFine — Нормально', []);
    for (const code of ['permission-denied', 'unavailable']) {
        rejectNextWrite(Object.assign(new Error(code), { code }));
        await assert.rejects(persistImport('phrases', selection, phrases, []), code === 'permission-denied' ? error => error.code === code : /confirmation was interrupted/);
        assert.equal(store.phrases.size, 0);
    }
    await assert.rejects(persistImport('phrases', selection, phrases, []), /unconfirmed/);
    await readImportRecords('phrases');
    assert.deepEqual(await persistImport('phrases', selection, phrases, []), { created: 2, updated: 0 });
});

test('repeated and concurrent confirmation cannot create duplicate documents', async () => {
    const selection = plan('phrases', 'New phrase — Новая фраза', []);
    const attempts = await Promise.allSettled([persistImport('phrases', selection, phrases, []), persistImport('phrases', selection, phrases, [])]);
    assert.equal(attempts.filter(attempt => attempt.status === 'fulfilled').length, 1);
    assert.equal([...store.phrases.values()].filter(record => record.english === 'New phrase').length, 1);
    await assert.rejects(persistImport('phrases', selection, phrases, []), /changed since the preview/);
});
