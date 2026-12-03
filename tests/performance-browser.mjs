import { requests, store } from './firestore-mock.mjs';
import { fixtures } from './performance-data.mjs';

const syntheticNow = new Date(2026, 11, 3);
const longTasks = [];
const observer = PerformanceObserver.supportedEntryTypes.includes('longtask')
    ? new PerformanceObserver(list => longTasks.push(...list.getEntries())) : null;
observer?.observe({ type: 'longtask' });
const schema = [100, 1000, 5000, 10000];
const find = selector => document.querySelector(selector);
const click = selector => find(selector).click();
const realClock = () => performance.now();
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const p95 = values => [...values].sort((a, b) => a - b)[Math.ceil(values.length * .95) - 1];
const frame = () => new Promise(resolve => setTimeout(resolve, 15));
const wait = async predicate => {
    for (let i = 0; i < 200; i++) {
        if (predicate()) return;
        await frame();
    }
    throw new Error('Benchmark view did not become ready.');
};
const output = document.createElement('output');
output.id = 'browser-result';
document.body.append(output);
try {
    const form = find('#signInScreen form');
    await wait(() => !form.hidden);
    const authStart = realClock();
    form.elements.email.value = 'owner@example.test';
    form.elements.password.value = 'test-only';
    form.requestSubmit();
    await wait(() => !find('#privateWorkspace').hidden);
    const mockStartupMs = realClock() - authStart;
    const { clearCache, dueRecords } = await import('../db.js');
    const { buildAnalytics } = await import('../analytics-extra.js');
    const { groupReviewMembers } = await import('../review-groups.js');
    const { buildReviewWorkload, recommendReviewDates } = await import('../review-scheduler.js');
    const { classifyImport, parseImport } = await import('../import-plan.js');
    const results = [];
    async function screen(name, selector, ready) {
        const begin = realClock();
        click(`[data-nav="${name}"]`);
        await wait(ready);
        const view = find(selector);
        view.getBoundingClientRect();
        return { ms: realClock() - begin, dom: view.querySelectorAll('*').length };
    }
    for (const size of schema) {
        const data = fixtures(size);
        const samples = [];
        for (let attempt = 0; attempt < 3; attempt++) {
            click('[data-nav="create"]');
            clearCache();
            requests.length = 0;
            for (const category of ['cards', 'phrases']) {
                store[category].clear();
                for (const { id, ...record } of data[category]) {
                    store[category].set(id, { ...record, nextReviewDate: new Date(record.nextReviewDate) });
                }
            }
            const sampleStart = realClock();
            const today = await screen('today', '#todayScreen', () => !find('#todayCardsContainer').hasAttribute('aria-busy'));
            const library = await screen('dictionaries', '#librariesScreen', () => !find('#dictList').hasAttribute('aria-busy'));
            const analytics = await screen('analytics', '#analyticsScreen', () => find('#analyticsStatus').dataset.state === 'ready');
            const coldQueries = requests.length;
            const coldDocuments = requests.reduce((sum, query) => sum + query.documents, 0);
            const warmToday = await screen('today', '#todayScreen', () => !find('#todayCardsContainer').hasAttribute('aria-busy'));
            const warmLibrary = await screen('dictionaries', '#librariesScreen', () => !find('#dictList').hasAttribute('aria-busy'));
            const warmAnalytics = await screen('analytics', '#analyticsScreen', () => find('#analyticsStatus').dataset.state === 'ready');
            const filterStart = realClock();
            click('[data-filter="all"]');
            click('[data-filter="week"]');
            const filterMs = realClock() - filterStart;
            await frame();
            const tasks = longTasks.filter(task => task.startTime >= sampleStart);
            samples.push({ today, library, analytics, warmToday, warmLibrary, warmAnalytics, filterMs,
                coldQueries, coldDocuments, warmQueries: requests.length - coldQueries,
                warmDocuments: requests.reduce((sum, query) => sum + query.documents, 0) - coldDocuments,
                longTasks: observer ? tasks.length : null, longestTaskMs: observer ? Math.max(0, ...tasks.map(task => task.duration)) : null,
                heap: performance.memory?.usedJSHeapSize ?? null });
        }
        const measure = action => {
            const times = [];
            for (let i = 0; i < 7; i++) { const start = realClock(); action(); times.push(realClock() - start); }
            return { median: median(times), p95: p95(times) };
        };
        const input = parseImport('cards', data.cards.slice(0, 500).map(card => [card.phraseEn, card.phraseRu, card.word, card.translation].join('\t')).join('\n'));
        const workload = buildReviewWorkload(data);
        // Benchmark the full advertised size even though the mixed UI fixture
        // allocates one fifth of its records to phrases.
        const existing = data.cards.concat(data.phrases.map(({ english, russian, ...record }) => ({
            ...record, dictionaryName: 'Dictionary 0', word: english, translation: russian,
            phraseEn: english, phraseRu: russian
        })));
        results.push({ size, samples,
            grouping: measure(() => groupReviewMembers('cards', data.cards)),
            due: measure(() => dueRecords(data.cards)),
            calculation: measure(() => buildAnalytics(data.cards, data.phrases, 'week', syntheticNow)),
            classification: measure(() => classifyImport('cards', input, existing)),
            calendar: measure(() => recommendReviewDates(workload, 'cards', new Date(2026, 11, 15), data.cards.slice(0, 500),
                new Date(2026, 11, 4), new Date(2027, 2, 25))) });
    }
    observer?.disconnect();
    await fetch('/benchmark-result', { method: 'POST', body: JSON.stringify({ mockStartupMs, results }) });
} catch (error) {
    await fetch('/benchmark-result', { method: 'POST', body: JSON.stringify({ error: error.message }) });
}
