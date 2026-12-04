import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire, registerHooks } from 'node:module';
import { test } from 'node:test';
import { ownerUid } from '../firebase-owner.js';

const host = process.env.FIRESTORE_EMULATOR_HOST;
if (!/^127\.0\.0\.1:\d+$/.test(host ?? '')) throw new Error('Use a loopback Firestore emulator.');
const require = process.env.FIREBASE_TEST_TOOLS
    ? createRequire(new URL('package.json', `file://${process.env.FIREBASE_TEST_TOOLS}/`))
    : createRequire(import.meta.url);
const { initializeTestEnvironment, assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const {
    collection, deleteDoc, doc, getCountFromServer, getDocFromServer, getDocsFromServer,
    query, runTransaction, setDoc, Timestamp, updateDoc, where, writeBatch
} = require('firebase/firestore');
const rules = await readFile(new URL('../firestore.rules', import.meta.url), 'utf8');
const owner = ownerUid;
assert.ok(owner, 'Set the owner UID before running rules tests.');
assert.equal(rules.match(/function ownerUid\(\)\s*\{\s*return '([^']+)';/)?.[1], owner);
const projectId = 'demo-myword-security';
const environment = await initializeTestEnvironment({
    projectId,
    firestore: { rules }
});
const now = Timestamp.fromDate(new Date('2026-11-26T00:00:00Z'));
const future = Timestamp.fromDate(new Date('2027-03-25T00:00:00Z'));
const initialTracking = { groupId: 'group-test', count: 0, legacy: false };
const common = {
    createdAt: '26.11.26:00.00.00', createdAtRaw: now, nextReviewDate: now,
    interval: 1, status: 'active', links: [], reviewTracking: initialTracking
};
const card = { ...common, dictionaryName: 'Oxford', word: 'test', translation: 'тест',
    phraseEn: 'Test it', phraseRu: 'Проверь это', phrase: 'Test it', sources: ['book'], links: ['https://example.test/dictionary?a=b', 'http://example.test/'] };
const phrase = { ...common, english: 'Test it', russian: 'Проверь это', sources: ['everyday'] };
const legacy = { dictionaryName: 'Oxford', status: 'active', word: 'old', translation: 'старый', nextReviewDate: now };
const ownerDb = environment.authenticatedContext(owner).firestore();
const anonymousDb = environment.unauthenticatedContext().firestore();
const otherDb = environment.authenticatedContext('other-user').firestore();

try {
    await environment.clearFirestore();
    await environment.withSecurityRulesDisabled(async context => {
        const db = context.firestore();
        await setDoc(doc(db, 'cards', 'legacy'), legacy);
        await setDoc(doc(db, 'phrases', 'legacy'), { ...legacy, english: 'old', russian: 'старый' });
    });
    await test('deny unauthenticated and non-owner access to both collections', async () => {
        for (const db of [anonymousDb, otherDb]) {
            for (const [name, data] of [['cards', card], ['phrases', phrase]]) {
                const existing = doc(db, name, 'legacy');
                await assertFails(getDocFromServer(existing));
                await assertFails(getDocsFromServer(collection(db, name)));
                await assertFails(setDoc(doc(db, name, 'new'), data));
                await assertFails(updateDoc(existing, { nextReviewDate: future }));
                await assertFails(deleteDoc(existing));
            }
        }
        await assertFails(getDocsFromServer(collection(ownerDb, 'unlisted')));
    });
    await test('owner can create, read, count and query current and legacy records', async () => {
        const batch = writeBatch(ownerDb);
        batch.set(doc(ownerDb, 'cards', 'new'), card);
        batch.set(doc(ownerDb, 'phrases', 'new'), phrase);
        await assertSucceeds(batch.commit());
        await assertSucceeds(getDocFromServer(doc(ownerDb, 'cards', 'legacy')));
        const cards = collection(ownerDb, 'cards');
        const phrases = collection(ownerDb, 'phrases');
        for (const target of [
            cards, phrases,
            query(cards, where('status', '==', 'active'), where('nextReviewDate', '<=', now)),
            query(cards, where('nextReviewDate', '>=', now), where('nextReviewDate', '<', future)),
            query(phrases, where('nextReviewDate', '>=', now), where('nextReviewDate', '<', future)),
            query(cards, where('dictionaryName', '==', 'Oxford')),
            query(phrases, where('createdAt', '>=', '26.11.26'), where('createdAt', '<', '26.11.26\uf8ff')),
            query(cards, where('reviewTracking.groupId', '==', 'group-test'))
        ]) await assertSucceeds(getDocsFromServer(target));
        await assertSucceeds(getCountFromServer(query(phrases, where('createdAtRaw', '>=', now))));
    });
    await test('reject malformed records and ownership, dates and tracking updates', async () => {
        const target = doc(ownerDb, 'cards', 'new');
        for (const patch of [
            { ownerId: owner }, { word: 5 }, { interval: -1 }, { nextReviewDate: '2026-11-26' },
            { reviewTracking: { ...initialTracking, count: -1 } },
            { reviewTracking: { ...initialTracking, count: 1 } },
            { reviewTracking: { ...initialTracking, extra: 1 } },
            { createdAtRaw: future }
        ]) await assertFails(updateDoc(target, patch));
        await assertFails(setDoc(doc(ownerDb, 'cards', 'invalid'), { ...card, links: ['javascript:void(0)'] }));
        await assertFails(setDoc(doc(ownerDb, 'cards', 'invalid-credentials'), { ...card, links: ['https://user@example.test'] }));
        await assertFails(setDoc(doc(ownerDb, 'phrases', 'invalid'), { ...phrase, sources: ['book'] }));
        await assertFails(setDoc(doc(ownerDb, 'cards', 'invalid-ownership'), { ...card, ownerUid: 'other-user' }));
    });
    await test('owner can reschedule legacy and current members atomically, edit, finish and delete', async () => {
        const refs = ['legacy', 'new'].map(id => doc(ownerDb, 'cards', id));
        await assertSucceeds(runTransaction(ownerDb, async transaction => {
            await Promise.all(refs.map(ref => transaction.get(ref)));
            for (const ref of refs) transaction.update(ref, {
                nextReviewDate: future,
                reviewTracking: { groupId: 'group-test', count: 1, legacy: true,
                    operationId: 'operation-test', scheduledFor: future.toDate().toISOString() }
            });
        }));
        const updated = await getDocFromServer(refs[0]);
        assert.equal(updated.data().word, legacy.word);
        assert.equal(updated.data().reviewTracking.count, 1);
        await assertSucceeds(updateDoc(refs[0], { word: 'edited', status: 'finished', learnedAt: now }));
        await assertSucceeds(updateDoc(doc(ownerDb, 'phrases', 'legacy'), { russian: 'новое' }));
        const batch = writeBatch(ownerDb);
        batch.delete(refs[1]);
        batch.delete(doc(ownerDb, 'phrases', 'new'));
        await assertSucceeds(batch.commit());
    });
    await test('application imports with published rules and preserves existing metadata', async () => {
        globalThis.importEmulator = { sdk: require('firebase/firestore'), db: ownerDb };
        const sdk = 'export const { collection, doc, query, where, onSnapshot, getDocsFromServer, getCountFromServer, updateDoc, deleteDoc, writeBatch, runTransaction } = globalThis.importEmulator.sdk; export const getFirestore = () => globalThis.importEmulator.db;';
        registerHooks({
            resolve(name, context, next) {
                if (name === 'firebase/app') return { shortCircuit: true, url: 'data:text/javascript,export const getApp = () => ({})' };
                if (name === 'firebase/firestore') return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(sdk) };
                return next(name, context);
            }
        });
        const { authorizeLearning } = await import('../learning-session.js');
        authorizeLearning(owner, Date.now() + 60000);
        const { completeCards, deleteDocsBatch, getAllCards, getAllPhrases, persistImport, readImportRecords, updatePhrase } = await import('../db.js');
        const { parseImport, classifyImport, resolveImport } = await import('../import-plan.js');
        const ref = doc(ownerDb, 'cards', 'legacy');
        const previous = (await getDocFromServer(ref)).data();
        const existing = await readImportRecords('cards', 'Oxford');
        const rows = parseImport('cards', 'New example — Новый пример — edited — старый\nRiver bank — Берег реки — bank — берег реки');
        const plan = resolveImport('cards', classifyImport('cards', rows, existing), new Map([[1, 'replace:legacy']]));
        await assertSucceeds(persistImport('cards', plan,
            { name: 'Oxford', interval: 1, sources: ['book'], links: [], createDate: '2026-11-26' }, existing));
        const replacement = (await getDocFromServer(ref)).data();
        assert.equal(replacement.phraseEn, 'New example');
        assert.equal(replacement.status, previous.status);
        assert.equal(replacement.nextReviewDate.toMillis(), previous.nextReviewDate.toMillis());
        assert.deepEqual(replacement.reviewTracking, previous.reviewTracking);
        const phraseExisting = await readImportRecords('phrases');
        const phraseRows = parseImport('phrases', 'A well-known phrase — Известная фраза\nold — Исправленный перевод');
        const phraseRef = doc(ownerDb, 'phrases', 'legacy');
        const previousPhrase = (await getDocFromServer(phraseRef)).data();
        await assertSucceeds(persistImport('phrases',
            resolveImport('phrases', classifyImport('phrases', phraseRows, phraseExisting), new Map([[2, 'replace:legacy']])),
            { interval: 1, sources: ['everyday'], links: [], createDate: '2026-11-26' }, phraseExisting));
        assert.deepEqual((await getDocFromServer(phraseRef)).data(), { ...previousPhrase, russian: 'Исправленный перевод' });
        await assertSucceeds(updatePhrase('legacy', { russian: 'Сохранённый черновик' }, { russian: 'Исправленный перевод' }));
        const newCards = (await getAllCards({ force: true })).filter(record => record.status === 'active');
        await assertSucceeds(completeCards(newCards));
        assert.ok((await getAllCards()).every(record => record.status === 'finished'));
        await assertSucceeds(deleteDocsBatch([{ coll: 'phrases', id: 'legacy' }]));
        assert.ok((await getAllPhrases({ force: true })).every(record => record.id !== 'legacy'));
    });
} finally {
    await environment.cleanup();
}
