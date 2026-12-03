import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { addCalendarMonths, creationDate, earliestCreation, formatTableAge } from '../review-calendar.js';
import { groupReviewMembers, reviewGroupState, ReviewConflict } from '../review-groups.js';
import { store, rejectNextWrite } from './firestore-mock.mjs';

registerHooks({
    resolve(specifier, context, nextResolve) {
        if (specifier === 'firebase/app' || specifier === 'firebase/firestore') {
            return { shortCircuit: true, url: new URL('./firestore-mock.mjs', import.meta.url).href };
        }
        return nextResolve(specifier, context);
    }
});
globalThis.window = {};
globalThis.document = { body: {}, addEventListener() {}, querySelectorAll: () => [] };
globalThis.MutationObserver = class { observe() {} };
const browserStorage = new Map();
globalThis.localStorage = {
    getItem: key => browserStorage.get(key),
    setItem: (key, value) => browserStorage.set(key, value),
    removeItem: key => browserStorage.delete(key)
};

const { authorizeLearning } = await import('../learning-session.js');
authorizeLearning('test-owner', Date.now() + 60000);
const db = await import('../db.js');
const { approveReviewDate, buildReviewWorkload, recommendReviewDates, postponeReviewGroup, runReviewAction } = await import('../review-scheduler.js');
const localDate = (year, month, day) => new Date(year, month - 1, day);
const record = (dictionaryName, nextReviewDate, extra = {}) => ({ dictionaryName, nextReviewDate, status: 'active', ...extra });

test('calendar extension clamps month ends and crosses years', () => {
    assert.deepEqual(addCalendarMonths(localDate(2026, 12, 25), 3), localDate(2027, 3, 25));
    assert.deepEqual(addCalendarMonths(localDate(2023, 11, 30), 3), localDate(2024, 2, 29));
    assert.deepEqual(addCalendarMonths(localDate(2024, 11, 30), 3), localDate(2025, 2, 28));
});

test('recommendations span the extended window and respect independent group capacity', () => {
    const requested = localDate(2026, 11, 25);
    const available = localDate(2026, 12, 1);
    const full = localDate(2026, 12, 2);
    const end = addCalendarMonths(localDate(2026, 12, 25), 3);
    const workload = buildReviewWorkload({
        cards: [record('A', available), record('A', available), record('A', full), record('B', full)],
        phrases: ['01.11.26', '02.11.26'].map(createdAt => record('', available, { createdAt }))
    });
    const dates = recommendReviewDates(workload, 'cards', requested, [record('C', requested)], requested, end);
    assert.ok(dates.length > 100);
    assert.deepEqual(dates.at(-1).date, end);
    assert.ok(dates.every((item, index) => !index || item.date > dates[index - 1].date));
    assert.ok(!dates.some(item => +item.date === +full || +item.date === +requested));
    const item = dates.find(item => +item.date === +available);
    assert.equal(item.occupied, 1);
    assert.equal(item.assessment.projected.size, 2);
    assert.equal(item.assessment.current.phrases.size, 2);
});

test('age uses creation dates, calendar units, leap years and strict legacy parsing', () => {
    assert.equal(formatTableAge(localDate(2025, 1, 10), localDate(2025, 1, 10)), '0d');
    assert.equal(formatTableAge(localDate(2025, 1, 10), localDate(2025, 1, 11)), '1d');
    assert.equal(formatTableAge(localDate(2025, 1, 10), localDate(2025, 1, 26)), '16d');
    assert.equal(formatTableAge(localDate(2025, 1, 31), localDate(2025, 2, 28)), '1m');
    assert.equal(formatTableAge(localDate(2024, 2, 29), localDate(2025, 2, 28)), '1y');
    assert.equal(formatTableAge(localDate(2024, 1, 1), localDate(2025, 3, 13)), '1y 2m 12d');
    assert.equal(formatTableAge(localDate(2024, 1, 1), localDate(2024, 2, 13)), '1m 12d');
    assert.equal(creationDate({ createdAt: '31.02.25' }), null);
    assert.equal(formatTableAge(creationDate({ nextReviewDate: new Date() })), '');
    const later = { createdAt: '31.01.25', dictionaryName: 'A' };
    const earlier = { createdAtRaw: localDate(2025, 1, 2), dictionaryName: 'A' };
    assert.deepEqual(earliestCreation(groupReviewMembers('cards', [later, earlier]).get('A')), earlier.createdAtRaw);
    assert.equal(groupReviewMembers('phrases', [later, { createdAt: '31.01.25:10.00.00' }]).size, 1);
});

test('successful and failed review writes, retry, concurrency and cache refresh', async () => {
    const today = db.reviewDateAfter(0);
    const later = db.reviewDateAfter(60);
    const originals = Array.from({ length: 20 }, (_, i) => [String(i), record('Oxford', i < 19 ? today : later, { createdAtRaw: localDate(2025, 1, 1) })]);
    for (const [id, value] of originals) store.cards.set(id, value);
    const all = await db.getAllCards();
    const due = await db.getTodayCards();
    const expected = reviewGroupState(all);
    assert.deepEqual(expected, { count: 0, legacy: true });
    const date = db.reviewDateAfter(3);
    rejectNextWrite();
    await assert.rejects(db.rescheduleTrackedGroup('cards', due, expected, 'failed', date), /Simulated/);
    assert.equal(store.cards.get('0').reviewTracking, undefined);
    assert.equal(+store.cards.get('0').nextReviewDate, +today);
    const outcomes = await Promise.allSettled([
        db.rescheduleTrackedGroup('cards', due, expected, 'operation-one', date),
        db.rescheduleTrackedGroup('cards', due, expected, 'operation-two', date)
    ]);
    assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1);
    assert.match(outcomes.find(result => result.status === 'rejected').reason.message, /awaiting confirmation/);
    await assert.rejects(db.rescheduleTrackedGroup('cards', due, expected, 'stale-tab', date), ReviewConflict);
    const committed = store.cards.get('0').reviewTracking;
    assert.equal(committed.count, 1);
    assert.equal(store.cards.get('19').reviewTracking.count, 1);
    assert.equal(+store.cards.get('19').nextReviewDate, +later);
    assert.equal(+store.cards.get('0').createdAtRaw, +localDate(2025, 1, 1));
    await db.rescheduleTrackedGroup('cards', due, expected, committed.operationId, date);
    assert.equal(reviewGroupState(await db.getAllCards()).count, 1);
    assert.equal((await db.getTodayCards()).length, 0);
    db.clearCache();
    assert.equal(reviewGroupState(await db.getAllCards()).count, 1);
    const current = await db.getAllCards();
    const newerDate = await postponeReviewGroup('cards', current.slice(0, 19), 14, reviewGroupState(current));
    assert.equal(newerDate.changed, 19);
    assert.equal(reviewGroupState(await db.getAllCards()).count, 2);
    assert.equal(store.cards.get('0').reviewTracking.groupId, committed.groupId);
});

test('creation starts at zero and phrase dates identify a single review group', async () => {
    await db.persistImport('phrases', {
        creates: [{ english: 'Hello', russian: 'Привет' }, { english: 'Bye', russian: 'Пока' }],
        updates: []
    }, { interval: 1, sources: ['everyday'], links: [] }, []);
    const phrases = await db.getAllPhrases();
    const initial = reviewGroupState(phrases);
    assert.equal(initial.count, 0);
    assert.equal(initial.legacy, false);
    await db.rescheduleTrackedGroup('phrases', phrases, initial, 'phrase-review', db.reviewDateAfter(5));
    assert.equal(reviewGroupState(await db.getAllPhrases()).count, 1);
});

test('duplicate clicks are rejected until the pending action ends', async () => {
    let finish;
    const pending = runReviewAction(() => new Promise(resolve => { finish = resolve; }));
    await assert.rejects(runReviewAction(() => assert.fail('duplicate action executed')), /already in progress/);
    finish(null);
    assert.equal(await pending, null);
    assert.equal(await approveReviewDate('cards', db.reviewDateAfter(0), [], async () => {}), true);
});
