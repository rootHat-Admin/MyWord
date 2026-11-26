import { postponeCard, postponePhrase, readReviewSchedule, reviewDateAfter } from './db.js';

const categories = {
    cards: { label: 'Vocabulary', limit: 2 },
    phrases: { label: 'Phrases', limit: 2 }
};
const formatReviewDate = date => date.toLocaleDateString('en', { dateStyle: 'full' });
const dayStart = date => reviewDateAfter(0, date).getTime();

function tableName(category, record) {
    return category === 'cards'
        ? record.dictionaryName || 'No dictionary'
        : record.createdAt?.slice(0, 8) || 'Без даты';
}

export function buildReviewWorkload(snapshot) {
    return Object.fromEntries(Object.keys(categories).map(category => {
        const days = new Map();
        for (const record of snapshot[category]) {
            if (record.status !== 'active' || record.nextReviewDate == null) continue;
            const date = record.nextReviewDate?.toDate?.() ?? new Date(record.nextReviewDate);
            const day = dayStart(date);
            if (!Number.isFinite(day)) continue;
            if (!days.has(day)) days.set(day, new Set());
            days.get(day).add(tableName(category, record));
        }
        return [category, days];
    }));
}

export function assessReviewDate(workload, category, date, records) {
    const day = dayStart(date);
    const current = Object.fromEntries(Object.keys(categories).map(key => [key, workload[key].get(day) ?? new Set()]));
    const projected = new Set(current[category]);
    for (const record of records) {
        if (record.status === 'active') projected.add(tableName(category, record));
    }
    return { current, projected, exceedsLimit: projected.size > categories[category].limit };
}

const calendarDay = date => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;

export function recommendReviewDates(workload, category, requested, records, start, end) {
    const dates = [];
    const { limit } = categories[category];
    for (let date = start; date <= end; date = reviewDateAfter(1, date)) {
        if (dayStart(date) === dayStart(requested)) continue;
        const assessment = assessReviewDate(workload, category, date, records);
        const occupied = assessment.current[category].size;
        if (occupied >= limit || assessment.exceedsLimit) continue;
        dates.push({ date, assessment, occupied, distance: Math.abs(calendarDay(date) - calendarDay(requested)) });
    }
    return dates.sort((a, b) => a.distance - b.distance || b.occupied - a.occupied || a.date - b.date).slice(0, 5);
}

async function loadWorkload(start, end) {
    try {
        return buildReviewWorkload(await readReviewSchedule(start, reviewDateAfter(1, end)));
    } catch (error) {
        throw new Error('Could not check the review schedule. Try again when Firestore is available.', { cause: error });
    }
}

export async function approveReviewDate(category, requested, records, persist, lastAllowed = reviewDateAfter(30, requested)) {
    if (!Number.isFinite(requested.getTime())) throw new Error('Choose a valid review date.');
    if (requested > reviewDateAfter(0)) {
        const assessment = assessReviewDate(await loadWorkload(requested, requested), category, requested, records);
        if (assessment.exceedsLimit) return resolveConflict(category, requested, records, persist, lastAllowed, assessment);
    }
    await persist(requested);
    return true;
}

function setText(root, selector, value) {
    root.querySelector(selector).textContent = value;
}

function populateConflict(warning, override, category, requested, assessment) {
    const { label, limit } = categories[category];
    setText(warning, '[data-review-date]', formatReviewDate(requested));
    setText(warning, '[data-review-category]', label);
    setText(warning, '[data-review-explanation]',
        `This change would schedule ${assessment.projected.size} ${label.toLowerCase()} tables, above the recommended limit of ${limit}.`);
    for (const key of Object.keys(categories)) {
        setText(warning, `[data-review-count="${key}"]`, `${assessment.current[key].size} of ${categories[key].limit}`);
    }
    setText(warning, '[data-review-projected]', `${assessment.projected.size} of ${limit} ${label.toLowerCase()} tables`);
    warning.querySelector('[data-review-tables]').replaceChildren(...[...assessment.current[category]].sort().map(name => {
        const item = document.createElement('li');
        item.textContent = name;
        return item;
    }));
    setText(override, '[data-override-date]', formatReviewDate(requested));
    setText(override, '[data-override-category]', label);
    setText(override, '[data-override-current]', `${assessment.current[category].size}/${limit}`);
    setText(override, '[data-override-projected]', `${assessment.projected.size}/${limit}`);
}

function resolveConflict(category, requested, records, persist, lastAllowed, assessment) {
    const warning = document.getElementById('reviewLimitDialog');
    const recommendations = document.getElementById('reviewRecommendationsDialog');
    const override = document.getElementById('reviewOverrideDialog');
    const { label, limit } = categories[category];
    const schedule = recommendations.querySelector('[data-recommendation-schedule]');
    const refresh = recommendations.querySelector('[data-recommendation-refresh]');
    const overrideAction = recommendations.querySelector('[data-recommendation-override]');
    const options = recommendations.querySelector('[data-review-options]');
    const grid = recommendations.querySelector('[data-review-date-grid]');
    const summary = recommendations.querySelector('[data-review-summary]');
    const listeners = new AbortController();
    const listen = (node, event, action) => node.addEventListener(event, action, { signal: listeners.signal });
    let active;
    let selected = null;
    let busy = false;
    let loaded = false;
    let retryDate = null;

    function show(dialog) {
        if (active === dialog) return;
        active?.close();
        active = dialog;
        dialog.showModal();
    }

    function setStatus(dialog, message, tone = '') {
        const status = dialog.querySelector('[data-review-status]');
        status.textContent = message;
        status.dataset.tone = tone;
    }

    function syncControls() {
        for (const dialog of [recommendations, override]) {
            dialog.setAttribute('aria-busy', String(busy));
            for (const button of dialog.querySelectorAll('button')) button.disabled = busy;
        }
        options.disabled = busy || Boolean(retryDate);
        schedule.disabled = busy || !selected;
        refresh.disabled = busy || Boolean(retryDate);
        overrideAction.disabled = busy || Boolean(retryDate);
        override.querySelector('[data-override-no]').disabled = busy || Boolean(retryDate);
    }

    function renderSummary() {
        summary.replaceChildren();
        if (!selected) {
            summary.textContent = 'Select a date to see the projected workload.';
            return;
        }
        const details = document.createElement('dl');
        details.className = 'review-limit-metrics';
        for (const [name, value] of [
            ['Selected date', formatReviewDate(selected.date)],
            ['Category', label],
            ['Current workload', `${selected.occupied}/${limit}`],
            ['After scheduling', `${selected.assessment.projected.size}/${limit}`],
            ['Remaining slots', limit - selected.assessment.projected.size]
        ]) {
            const entry = document.createElement('div');
            const term = document.createElement('dt');
            const description = document.createElement('dd');
            term.textContent = name;
            description.textContent = value;
            entry.append(term, description);
            details.append(entry);
        }
        summary.append(details);
    }

    function makeDateCard(item) {
        const card = document.createElement('label');
        card.className = 'review-date-card';
        const input = document.createElement('input');
        input.type = 'radio';
        input.name = 'recommended-review-date';
        const date = document.createElement('strong');
        date.textContent = formatReviewDate(item.date);
        const days = calendarDay(item.date) - calendarDay(new Date());
        const timing = document.createElement('span');
        timing.textContent = `In ${days} ${days === 1 ? 'day' : 'days'}`;
        const workload = document.createElement('span');
        workload.textContent = `${item.occupied}/${limit} scheduled · ${limit - item.occupied} available`;
        const indicator = document.createElement('span');
        indicator.className = 'review-capacity-indicator';
        indicator.setAttribute('aria-hidden', 'true');
        for (let i = 0; i < limit; i++) {
            const slot = document.createElement('span');
            if (i < item.occupied) slot.className = 'occupied';
            indicator.append(slot);
        }
        listen(input, 'change', () => {
            if (busy || retryDate || !input.checked) return;
            selected = item;
            renderSummary();
            syncControls();
        });
        card.append(input, date, timing, workload, indicator);
        return card;
    }

    async function refreshDates(prefix = '') {
        selected = null;
        grid.replaceChildren();
        renderSummary();
        refresh.hidden = true;
        setStatus(recommendations, prefix + 'Checking the schedule…');
        try {
            const start = new Date(Math.max(+reviewDateAfter(-30, requested), +reviewDateAfter(1)));
            const dates = start <= lastAllowed
                ? recommendReviewDates(await loadWorkload(start, lastAllowed), category, requested, records, start, lastAllowed)
                : [];
            grid.replaceChildren(...dates.map(makeDateCard));
            loaded = true;
            refresh.hidden = dates.length > 0;
            setStatus(recommendations, prefix + (dates.length ? '' : 'No suitable dates were found in the search range.'), prefix ? 'warning' : '');
        } catch (error) {
            loaded = false;
            refresh.hidden = false;
            setStatus(recommendations, prefix + error.message, 'error');
        }
    }

    async function run(action) {
        if (busy) return;
        busy = true;
        syncControls();
        try {
            await action();
        } finally {
            busy = false;
            syncControls();
        }
    }

    function openRecommendations() {
        show(recommendations);
        if (!loaded) return run(() => refreshDates());
        const checked = grid.querySelector('input:checked');
        (checked ?? grid.querySelector('input') ?? refresh).focus();
    }

    async function save(date, checkCapacity, finish) {
        const dialog = active;
        setStatus(dialog, checkCapacity ? 'Checking the selected date…' : 'Saving the requested date…');
        try {
            if (checkCapacity) {
                if (date <= reviewDateAfter(0) ||
                    assessReviewDate(await loadWorkload(date, date), category, date, records).exceedsLimit) {
                    if (retryDate) {
                        setStatus(dialog, 'Availability changed after part of the group was saved. The remaining records could not be scheduled.', 'error');
                    } else {
                        await refreshDates('Availability changed. Choose another date. ');
                    }
                    return;
                }
                setStatus(dialog, 'Saving your review…');
            }
            await persist(date);
            finish(true);
        } catch (error) {
            if (error.partialReviewWrite) retryDate = date;
            setStatus(dialog, error.message, 'error');
        }
    }

    populateConflict(warning, override, category, requested, assessment);
    setText(recommendations, '[data-recommendations-intro]', `${label} · originally requested ${formatReviewDate(requested)}`);
    grid.replaceChildren();
    refresh.hidden = true;
    setStatus(recommendations, '');
    setStatus(override, '');
    renderSummary();
    syncControls();

    return new Promise(resolve => {
        function finish(saved) {
            listeners.abort();
            active.close();
            resolve(saved);
        }
        for (const dialog of [warning, recommendations, override]) {
            listen(dialog, 'cancel', event => {
                event.preventDefault();
                if (busy) return;
                if (dialog === override && !retryDate) openRecommendations();
                else finish(false);
            });
        }
        listen(warning, 'submit', event => {
            event.preventDefault();
            const value = event.submitter?.value;
            if (value === 'recommendations') openRecommendations();
            else if (value === 'override') show(override);
            else finish(false);
        });
        listen(refresh, 'click', () => run(() => refreshDates()));
        listen(overrideAction, 'click', () => show(override));
        listen(recommendations.querySelector('[data-recommendation-cancel]'), 'click', () => finish(false));
        listen(override.querySelector('[data-override-no]'), 'click', openRecommendations);
        listen(schedule, 'click', () => {
            if (selected) run(() => save(selected.date, true, finish));
        });
        listen(override.querySelector('[data-override-yes]'), 'click', () => run(() => save(requested, false, finish)));
        show(warning);
    });
}

let inProgress = false;

export async function runReviewAction(action) {
    if (inProgress) throw new Error('Finish the review scheduling action already in progress.');
    inProgress = true;
    try {
        return await action();
    } finally {
        inProgress = false;
    }
}

export async function postponeReviewGroup(category, records, days) {
    if (!records.length) return null;
    return runReviewAction(async () => {
        const base = new Date();
        const requested = reviewDateAfter(days, base);
        const postpone = category === 'cards' ? postponeCard : postponePhrase;
        let remaining = records;
        let savedDate;
        async function persist(date) {
            savedDate = date;
            const results = await Promise.allSettled(remaining.map(record => postpone(record.id, days, date)));
            remaining = remaining.filter((_, index) => results[index].status === 'rejected');
            if (remaining.length) {
                const changed = records.length - remaining.length;
                const error = new Error(changed
                    ? `Scheduled ${changed} of ${records.length}. Retry to save the remaining records to the same date.`
                    : 'Could not save the review. Try again.');
                error.partialReviewWrite = changed > 0;
                throw error;
            }
        }
        let saved;
        try {
            saved = await approveReviewDate(category, requested, records, persist, reviewDateAfter(365, base));
        } catch (error) {
            if (!error.partialReviewWrite) throw error;
        }
        const changed = records.length - remaining.length;
        return saved || changed ? { dateLabel: formatReviewDate(savedDate), changed } : null;
    });
}
