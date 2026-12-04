import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { createSnapshotStore, deadline, retryRead } from '../data-sync.js';
import { authorizeLearning, revokeLearning } from '../learning-session.js';
import { rejectNextReads, rejectNextWrite, requests, store } from './firestore-mock.mjs';

const unavailable = () => Object.assign(new Error('offline'), { code: 'unavailable' });
const deferred = () => {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
};

test('deduplicates concurrent server refreshes and accepts authoritative empty snapshots', async () => {
    let reads = 0;
    const state = createSnapshotStore(async () => ++reads === 1 ? ['old'] : []);
    const first = await Promise.all([state.load('cards'), state.load('cards', { force: true })]);
    assert.equal(reads, 1);
    assert.deepEqual(first.map(snapshot => snapshot.records), [['old'], ['old']]);
    assert.deepEqual((await state.load('cards', { force: true })).records, []);
    assert.equal((await state.load('cards')).state, 'ready');
});

test('transient failure keeps a labeled stale snapshot and initial failure stays an error', async () => {
    let failed = false;
    const state = createSnapshotStore(async () => {
        if (failed) throw unavailable();
        return ['known'];
    });
    await state.load('cards');
    failed = true;
    assert.equal((await state.load('cards', { force: true })).state, 'stale');
    await assert.rejects(state.load('phrases'), /offline/);
    failed = false;
    assert.equal((await state.load('cards')).state, 'ready');
});

test('an older refresh cannot resurrect a deleted record or overwrite a newer server response', async () => {
    const old = deferred();
    const newer = deferred();
    let reads = 0;
    const state = createSnapshotStore(async () => {
        if (++reads === 1) return ['deleted'];
        return reads === 2 ? old.promise : newer.promise;
    });
    await state.load('cards');
    const first = state.load('cards', { force: true });
    await Promise.resolve();
    state.invalidate('cards', () => []);
    const second = state.load('cards', { force: true });
    old.resolve(['deleted']);
    newer.resolve(['new']);
    assert.deepEqual((await second).records, ['new']);
    assert.deepEqual((await first).records, ['new']);
});

test('SDK-cached data is rejected, timeouts and transient failures have exactly one retry', async () => {
    let attempts = 0;
    const read = () => {
        attempts++;
        return attempts === 1 ? Promise.resolve({ metadata: { fromCache: true } }) : Promise.resolve({ docs: [] });
    };
    assert.deepEqual(await retryRead(read, () => {}, { pause: 0 }), { docs: [] });
    assert.equal(attempts, 2);
    attempts = 0;
    await assert.rejects(retryRead(() => {
        attempts++;
        return Promise.reject(unavailable());
    }, () => {}, { pause: 0 }), /offline/);
    assert.equal(attempts, 2);
    await assert.rejects(deadline(new Promise(() => {}), 1), /timed out/);
});

registerHooks({
    resolve(specifier, context, next) {
        return ['firebase/app', 'firebase/firestore'].includes(specifier)
            ? { shortCircuit: true, url: new URL('./firestore-mock.mjs', import.meta.url).href }
            : next(specifier, context);
    }
});
const db = await import('../db.js');
const login = () => authorizeLearning('test-owner', Date.now() + 60000);

test('failed completion is atomic; confirmed completion and deletion update the snapshot', async () => {
    login();
    db.clearCache();
    store.cards.clear();
    const due = { status: 'active', nextReviewDate: new Date(2020, 0, 1) };
    store.cards.set('a', { ...due, word: 'one' });
    store.cards.set('b', { ...due, word: 'two' });
    const original = await db.getTodayCards();
    rejectNextWrite();
    await assert.rejects(db.completeCards(original), /Simulated/);
    assert.equal((await db.getTodayCards()).length, 2);
    await db.completeCards(original);
    assert.equal((await db.getTodayCards()).length, 0);
    await db.deleteDocsBatch(original.map(({ id }) => ({ coll: 'cards', id })));
    assert.deepEqual(await db.getAllCards(), []);
});

test('stale edits and deletes are rejected; a missing record cannot be recreated by an edit', async () => {
    store.phrases.set('a', { english: 'newer', russian: 'текст' });
    await assert.rejects(db.updatePhrase('a', { english: 'draft' }, { english: 'old' }), /changed/);
    await assert.rejects(db.deleteDocsBatch([{ coll: 'phrases', id: 'a', expected: { english: 'old' } }]), /changed/);
    await assert.rejects(db.updatePhrase('missing', { english: 'draft' }, { english: 'old' }), /deleted/);
    assert.equal(store.phrases.get('a').english, 'newer');
});

test('unconfirmed writes require a successful authoritative refresh before retry', async () => {
    rejectNextWrite(unavailable());
    await assert.rejects(db.updatePhrase('a', { english: 'draft' }, { english: 'newer' }), /confirmation was interrupted/);
    await assert.rejects(db.updatePhrase('a', { english: 'draft' }, { english: 'newer' }), /unconfirmed/);
    const snapshot = await db.readLearningCollection('phrases', { force: true });
    assert.equal(snapshot.records.find(record => record.id === 'a').english, 'newer');
    await db.updatePhrase('a', { english: 'draft' }, { english: 'newer' });
    assert.equal((await db.getAllPhrases()).find(record => record.id === 'a').english, 'draft');
});

test('logout clears snapshots and prevents new reads before reauthentication', async () => {
    revokeLearning();
    await assert.rejects(db.getAllPhrases(), /Sign in/);
    store.phrases.clear();
    login();
    assert.deepEqual(await db.getAllPhrases(), []);
    revokeLearning();
});

test('a read denied by Firestore revokes the session instead of exposing its snapshot', async () => {
    login();
    store.phrases.set('private', { english: 'test', russian: 'тест' });
    assert.equal((await db.getAllPhrases()).length, 1);
    rejectNextReads(Object.assign(new Error('denied'), { code: 'permission-denied' }));
    await assert.rejects(db.readLearningCollection('phrases', { force: true }), /Sign in/);
    await assert.rejects(db.getAllPhrases(), /Sign in/);
});

test('oversized group operations are rejected before any records change', async () => {
    login();
    const items = Array.from({ length: 501 }, (_, index) => ({ coll: 'cards', id: String(index) }));
    await assert.rejects(db.deleteDocsBatch(items), /500 distinct/);
    revokeLearning();
});

test('a stuck server read unsubscribes before retry and ignores late callbacks', async () => {
    const { serverSnapshot, retryRead, dataMessage } = await import('../data-sync.js');
    const controller = new AbortController();
    let active = 0;
    let attempts = 0;
    let late;
    const subscribe = next => {
        assert.equal(active++, 0);
        if (++attempts === 1) {
            late = next;
            next({ docs: [], metadata: { fromCache: true } });
        } else {
            late({ docs: ['obsolete'] });
            next({ docs: ['due'], metadata: { fromCache: false } });
        }
        return () => { active--; };
    };
    const result = await retryRead(ms => serverSnapshot(subscribe, controller.signal, ms), () => {},
        { milliseconds: 5, pause: 0, cancellable: true });
    assert.deepEqual(result.docs, ['due']);
    assert.equal(attempts, 2);
    assert.equal(active, 0);
    await assert.rejects(serverSnapshot(() => () => {}, controller.signal, 1),
        error => error.code === 'read-timeout' && dataMessage(error).includes('app stopped waiting'));
});

test('logout cancels an outstanding server snapshot listener', async () => {
    const { serverSnapshot } = await import('../data-sync.js');
    const controller = new AbortController();
    let closed = false;
    const pending = serverSnapshot(() => () => { closed = true; }, controller.signal, 8000);
    controller.abort();
    await assert.rejects(pending, /Sign in/);
    assert.equal(closed, true);
});

test('cold and concurrent forced phrase loads share a read while warm loads make none', async () => {
    login();
    const before = requests.length;
    const initial = await db.readLearningCollection('phrases');
    assert.equal(requests.length, before + 1);
    assert.strictEqual(await db.readLearningCollection('phrases'), initial);
    assert.equal(requests.length, before + 1);
    const [forced, concurrent] = await Promise.all([
        db.readLearningCollection('phrases', { force: true }),
        db.readLearningCollection('phrases', { force: true })
    ]);
    assert.strictEqual(forced, concurrent);
    assert.equal(requests.length, before + 2);
    assert.ok(requests.slice(before).every(request => request.name === 'phrases'));
    revokeLearning();
});
