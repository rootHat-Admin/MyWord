const DAY = 86400000;
const formatDate = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const shortDate = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' });

function localDay(value) {
    if (value == null || value === '') return null;
    const date = typeof value.toDate === 'function' ? value.toDate() : new Date(value);
    if (!Number.isFinite(date.getTime())) return null;
    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY;
}

function periodStart(filter, now) {
    const today = localDay(now);
    const days = { day: 1, week: 7, month: 30 };
    if (days[filter]) return today - days[filter] + 1;
    if (filter === 'all') return null;

    const months = filter === '6months' ? 6 : 12;
    const target = new Date(now.getFullYear(), now.getMonth() - months, 1, 12);
    const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
    target.setDate(Math.min(lastDay, now.getDate()));
    return localDay(target) + 1;
}

function tallyTags(records) {
    const tags = new Map();
    for (const record of records) {
        if (!Array.isArray(record.sources)) continue;
        for (const tag of new Set(record.sources)) {
            tags.set(tag, (tags.get(tag) || 0) + 1);
        }
    }
    return [...tags.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(b[0]));
}

export function buildAnalytics(cards, phrases, filter, now = new Date()) {
    const today = localDay(now);
    const lower = periodStart(filter, now);
    const byDay = new Map();
    const inPeriod = day => day !== null && day <= today && (lower === null || day >= lower);
    const count = (value, kind) => {
        const day = localDay(value);
        if (!inPeriod(day)) return false;
        if (!byDay.has(day)) byDay.set(day, { day, words: 0, phrases: 0, completions: 0 });
        byDay.get(day)[kind]++;
        return true;
    };
    const workload = {
        overdue: { words: 0, phrases: 0 },
        today: { words: 0, phrases: 0 },
        upcoming: { words: 0, phrases: 0 },
        unscheduled: { words: 0, phrases: 0 }
    };
    const schedule = (record, kind) => {
        if (record.status !== 'active') return;
        const day = localDay(record.nextReviewDate);
        const bucket = day === null ? 'unscheduled' : day < today ? 'overdue' : day === today ? 'today' : 'upcoming';
        workload[bucket][kind]++;
    };
    let completed = 0;
    let remaining = 0;
    let missingLearnedAt = 0;
    let datedCompletions = 0;
    const dictionaries = new Map();
    const addedWords = [];
    const addedPhrases = [];
    for (const card of cards) {
        const name = card.dictionaryName || 'No dictionary';
        if (!dictionaries.has(name)) dictionaries.set(name, { name, total: 0, completed: 0 });
        const dictionary = dictionaries.get(name);
        dictionary.total++;
        if (card.status === 'finished') {
            completed++;
            dictionary.completed++;
            const learnedDay = localDay(card.learnedAt);
            if (learnedDay === null) missingLearnedAt++;
            else if (count(card.learnedAt, 'completions')) datedCompletions++;
        } else if (card.status === 'active') {
            remaining++;
        }
        if (count(card.createdAtRaw, 'words')) addedWords.push(card);
        schedule(card, 'words');
    }
    let activePhrases = 0;
    let finishedPhrases = 0;
    for (const phrase of phrases) {
        if (phrase.status === 'active') activePhrases++;
        if (phrase.status === 'finished') finishedPhrases++;
        if (count(phrase.createdAtRaw, 'phrases')) addedPhrases.push(phrase);
        schedule(phrase, 'phrases');
    }

    const rows = [...byDay.values()].sort((a, b) => a.day - b.day);
    const start = lower ?? rows[0]?.day ?? null;
    const days = start === null ? 0 : today - start + 1;
    return {
        start, today, days, rows, completed, remaining, missingLearnedAt, datedCompletions,
        totalWords: cards.length, totalPhrases: phrases.length, activePhrases, finishedPhrases,
        wordsAdded: addedWords.length, phrasesAdded: addedPhrases.length,
        average: days ? addedWords.length / days : null,
        dictionaries: [...dictionaries.values()].sort((a, b) => String(a.name).localeCompare(b.name)),
        wordSources: tallyTags(addedWords), phraseSources: tallyTags(addedPhrases), workload
    };
}

const element = id => document.getElementById(id);
const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const percent = (part, total) => total ? Math.round(part / total * 100) : 0;
const averageLabel = value => value === null ? 'Unavailable' : value.toFixed(2);
const completionLabel = (part, total) => total ? `${part} / ${total} · ${percent(part, total)}%` : 'No vocabulary';
const dateLabel = day => formatDate.format(day * DAY);
const rangeLabel = (start, end) => start === end ? dateLabel(start) : dateLabel(start) + ' – ' + dateLabel(end);
const series = [
    { key: 'words', label: 'Words added', color: '#ffffff', dash: '', marker: 'circle' },
    { key: 'phrases', label: 'Phrases added', color: '#b5b5b5', dash: '8 5', marker: 'square' },
    { key: 'completions', label: 'Dated word completions', color: '#909090', dash: '2 4', marker: 'diamond' }
];

function chartBuckets(model) {
    const step = Math.max(1, Math.ceil(model.days / 28));
    const buckets = Array.from({ length: Math.ceil(model.days / step) }, (_, index) => {
        const start = model.start + index * step;
        return { start, end: Math.min(start + step - 1, model.today), words: 0, phrases: 0, completions: 0 };
    });
    for (const row of model.rows) {
        const bucket = buckets[Math.floor((row.day - model.start) / step)];
        for (const { key } of series) bucket[key] += row[key];
    }
    return buckets;
}

function renderChart(model) {
    const container = element('chartContainer');
    if (!model.rows.length) {
        container.innerHTML = '<p class="panel-state">No dated activity in this period in the available snapshot.</p>';
        return;
    }
    const buckets = chartBuckets(model);
    const highest = Math.max(1, ...buckets.flatMap(bucket => series.map(({ key }) => bucket[key])));
    const unit = Math.ceil(highest / 4);
    const limit = unit * 4;
    const x = index => buckets.length === 1 ? 360 : 59 + 645 * index / (buckets.length - 1);
    const y = value => 182 - 147 * value / limit;
    const axis = Array.from({ length: 5 }, (_, index) => {
        const value = index * unit;
        return `<path d="M54 ${y(value)}H707" stroke="#303030"/><text x="45" y="${y(value) + 4}" text-anchor="end">${value}</text>`;
    }).join('');
    const labelIndices = new Set([0, Math.floor((buckets.length - 1) / 2), buckets.length - 1]);
    const dates = [...labelIndices].map(index => {
        const anchor = buckets.length === 1 || index > 0 && index < buckets.length - 1 ? 'middle' : index === 0 ? 'start' : 'end';
        return `<text x="${x(index)}" y="205" text-anchor="${anchor}">${shortDate.format(buckets[index].start * DAY)}</text>`;
    }).join('');
    const lines = series.map(({ key, color, dash, marker }) => {
        const points = buckets.map((bucket, index) => [x(index), y(bucket[key])]);
        const markers = points.map(([cx, cy]) => {
            if (marker === 'square') return `<rect x="${cx - 3}" y="${cy - 3}" width="6" height="6" fill="${color}"/>`;
            if (marker === 'diamond') return `<path d="M${cx} ${cy - 4}l4 4-4 4-4-4Z" fill="${color}"/>`;
            return `<circle cx="${cx}" cy="${cy}" r="2.8" fill="${color}"/>`;
        }).join('');
        return `<polyline points="${points.map(point => point.join(',')).join(' ')}" stroke="${color}" stroke-dasharray="${dash}" stroke-width="2" fill="none"/>${markers}`;
    }).join('');
    container.innerHTML = `
        <ul class="chart-legend">${series.map(({ label, marker }) => `<li><span class="legend-${marker}" aria-hidden="true"></span>${label}</li>`).join('')}</ul>
        <div class="chart-scroll" tabindex="0" aria-label="Activity plot">
            <svg viewBox="0 0 730 238" role="img" aria-label="Activity counts by local date. Exact values follow in the chart data table.">
                <text x="9" y="19">Count</text>${axis}${lines}${dates}
                <text x="380" y="229" text-anchor="middle">Local date · ${buckets[0].start === buckets[0].end ? 'daily totals' : 'bucket start'}</text>
            </svg>
        </div>
        <details><summary>View chart data</summary>
            ${table('Activity chart data', ['Date or range', ...series.map(item => item.label)],
                buckets.map(bucket => [rangeLabel(bucket.start, bucket.end), ...series.map(({ key }) => bucket[key])]))}
        </details>`;
}

function table(caption, headings, rows) {
    return `<div class="analytics-table"><table><caption class="sr-only">${escapeHtml(caption)}</caption>
        <thead><tr>${headings.map(label => `<th scope="col">${escapeHtml(label)}</th>`).join('')}</tr></thead>
        <tbody>${rows.map(([first, ...rest]) => `<tr><th scope="row">${escapeHtml(first)}</th>${rest.map(value => `<td>${escapeHtml(value)}</td>`).join('')}</tr>`).join('')}</tbody>
    </table></div>`;
}

const workloadLabels = { overdue: 'Overdue', today: 'Due today', upcoming: 'Upcoming', unscheduled: 'Missing review date' };
const categoryLabels = {
    everyday: 'Everyday English', university: 'University', discussion: 'Discussions',
    it: 'IT & programming', 'ai-cyber': 'AI & cybersecurity', academic: 'Academic'
};

function renderTags(id, tags, labels = {}) {
    element(id).innerHTML = tags.length ? tags.map(([tag, count]) =>
        `<span class="analytics-tag">${escapeHtml(Object.hasOwn(labels, tag) ? labels[tag] : tag)} <strong>${count}</strong></span>`).join('') :
        '<p class="muted">No tags in the selected period.</p>';
}

export function renderDashboard(model) {
    const {
        totalWords, totalPhrases, completed, remaining, activePhrases, finishedPhrases,
        dictionaries, wordsAdded, phrasesAdded, average, datedCompletions, missingLearnedAt, workload
    } = model;
    const metrics = {
        totalDicts: dictionaries.length, totalWords, learnedWords: completed, remainingWords: remaining,
        totalPhrases, activePhrases, learnedPhrases: finishedPhrases, wordsAdded, phrasesAdded, datedCompletions,
        averageWords: averageLabel(average)
    };
    for (const [id, value] of Object.entries(metrics)) element(id).textContent = value;
    element('analyticsRange').textContent = model.days
        ? `${rangeLabel(model.start, model.today)} · ${model.days} calendar day${model.days === 1 ? '' : 's'}`
        : 'All time · No dated activity';
    element('completionCoverage').textContent = `${missingLearnedAt} of ${completed} completed words have no usable completion date.`;
    element('progressPercent').textContent = completionLabel(completed, totalWords);
    element('progressBar').style.width = percent(completed, totalWords) + '%';
    renderTags('sourcesStats', model.wordSources, { ai: 'AI', youtube: 'YouTube', self: 'Self', practice: 'Practice', social: 'Social media' });
    renderTags('phrasesCategoryStats', model.phraseSources, categoryLabels);
    renderChart(model);
    element('createdByDate').innerHTML = model.rows.some(row => row.words || row.phrases) ?
        table('Additions by date', ['Date', 'Words', 'Phrases'], model.rows.filter(row => row.words || row.phrases).slice().reverse().map(row => [dateLabel(row.day), row.words, row.phrases])) :
        '<p class="muted">No dated additions in this period.</p>';
    element('dictionariesOverview').innerHTML = table('Inventory by content type', ['Type', 'Total', 'Active', 'Saved as finished'], [
        ['Vocabulary', totalWords, remaining, completed], ['Phrases', totalPhrases, activePhrases, finishedPhrases]
    ]);
    element('dictStatsContainer').innerHTML = dictionaries.length ? dictionaries.map(({ name, completed, total }) => `
        <div class="dictionary-metric">
            <div><strong>${escapeHtml(name)}</strong><span>${completed} of ${total}</span></div>
            <progress aria-label="${escapeHtml(name)} vocabulary completion" max="${total}" value="${completed}"></progress>
        </div>`).join('') : '<p class="muted">No dictionaries in the available snapshot.</p>';
    element('workloadSummary').innerHTML = table('Scheduled review workload', ['Status', 'Words', 'Phrases'],
        Object.entries(workload).map(([key, counts]) => [workloadLabels[key], counts.words, counts.phrases]));
}

export function buildReport(model, sourceStatus) {
    const lines = [
        'myWord · Analytics report', sourceStatus,
        model.days ? `Period · ${rangeLabel(model.start, model.today)} (${model.days} local calendar days)` : 'Period · All time, no dated activity',
        '', 'SELECTED PERIOD',
        `Words added · ${model.wordsAdded}`, `Phrases added · ${model.phrasesAdded}`,
        `Dated word completions · ${model.datedCompletions}`, `Average words added per calendar day · ${averageLabel(model.average)}`,
        '', 'CURRENT INVENTORY',
        `Dictionaries · ${model.dictionaries.length}`, `Vocabulary · ${model.totalWords}`,
        `Vocabulary completed · ${completionLabel(model.completed, model.totalWords)}`,
        `Active words · ${model.remaining}`,
        `Completed words missing a usable completion date · ${model.missingLearnedAt} of ${model.completed}`,
        `Phrases · ${model.totalPhrases}`, `Active phrases · ${model.activePhrases}`,
        `Saved phrases marked finished · ${model.finishedPhrases}`,
        '', 'DICTIONARY COMPLETION',
        ...model.dictionaries.map(({ name, completed, total }) => `${name} · ${completed} of ${total}`),
        '', 'CURRENT REVIEW WORKLOAD',
        ...Object.entries(model.workload).map(([key, count]) => `${workloadLabels[key]} · ${count.words} words, ${count.phrases} phrases`),
        '', 'WORD SOURCES', ...model.wordSources.map(([tag, count]) => `${tag} · ${count}`),
        '', 'PHRASE CATEGORIES', ...model.phraseSources.map(([tag, count]) => `${tag} · ${count}`),
        '', 'DAILY ACTIVITY · DATE / WORDS ADDED / PHRASES ADDED / DATED WORD COMPLETIONS',
        ...model.rows.map(row => `${dateLabel(row.day)} · ${row.words} / ${row.phrases} / ${row.completions}`),
        '', 'Additions use saved creation dates. Dated completions use learnedAt on currently finished words.',
        'Phrase completion normally deletes the phrase. Saved finished phrases are a current inventory count.'
    ];
    return lines.join('\n');
}
