import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fixtures } from './performance-data.mjs';
import { groupReviewMembers, reviewGroupState } from '../review-groups.js';
import { earliestCreation } from '../review-calendar.js';
import { buildAnalytics } from '../analytics-extra.js';
import { classifyImport, resolveImport } from '../import-plan.js';

registerHooks({
    resolve(name, context, next) {
        return name === 'firebase/app' || name === 'firebase/firestore'
            ? { shortCircuit: true, url: new URL('./firestore-mock.mjs', import.meta.url).href }
            : next(name, context);
    }
});
globalThis.window = {};
globalThis.document = { body: {}, addEventListener() {}, querySelectorAll: () => [] };
globalThis.MutationObserver = class { observe() {} disconnect() {} };
const { dueRecords } = await import('../db.js');
const { assessReviewDate, buildReviewWorkload, recommendReviewDates } = await import('../review-scheduler.js');
const now = new Date();
const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());

for (const size of [100, 1000, 5000, 10000]) {
    test(`${size} records: due results, full-group metadata, exact classification and analytics`, () => {
        const { cards, phrases } = fixtures(size, now);
        for (const [category, records] of Object.entries({ cards, phrases })) {
            const due = dueRecords(records);
            assert.equal(due.length, records.filter(record => record.status === 'active' && new Date(record.nextReviewDate) <= midnight).length);
            assert.equal(dueRecords(records), due);
            assert.notEqual(dueRecords(records.slice()), due);
            const groups = groupReviewMembers(category, records);
            assert.equal(groupReviewMembers(category, records), groups);
            assert.equal([...groups.values()].reduce((sum, group) => sum + group.length, 0), records.length);
            for (const group of groups.values()) {
                assert.equal(+earliestCreation(group), Math.min(...group.map(record => +new Date(record.createdAtRaw))));
                assert.equal(reviewGroupState(group).count, group[0].reviewTracking.count);
            }
        }
        const analytics = buildAnalytics(cards, phrases, 'all', now);
        assert.equal(analytics.totalWords + analytics.totalPhrases, size);
        assert.equal(analytics.wordsAdded + analytics.phrasesAdded, size);
        const rows = cards.slice(0, 500).map((content, index) => ({ content, line: index + 1 }));
        const matches = classifyImport('cards', rows, cards);
        assert.ok(matches.every(row => row.kind === 'exact'));
        assert.equal(resolveImport('cards', matches).skipped, rows.length);
    });
}

test('precomputed incoming groups produce the same dates as individual assessments', () => {
    const data = fixtures(10000, now);
    const workload = buildReviewWorkload(data);
    const requested = new Date(midnight);
    const end = new Date(midnight);
    end.setDate(end.getDate() + 120);
    for (const category of ['cards', 'phrases']) {
        const members = data[category].slice(0, 20);
        const dates = recommendReviewDates(workload, category, requested, members, midnight, end);
        assert.ok(dates.length);
        for (const item of dates) {
            const expected = assessReviewDate(workload, category, item.date, members);
            assert.deepEqual(item.assessment, expected);
            assert.ok(!expected.exceedsLimit);
        }
    }
});
