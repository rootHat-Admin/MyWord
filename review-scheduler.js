import { onLearningRevoked } from './learning-session.js';
import { DataConflict } from './data-sync.js';
import { showReviewDetails } from './ui.js';
import { phraseGroupLabel, reviewGroupKey, ReviewConflict } from './review-groups.js';
import { addCalendarMonths, calendarDay } from './review-calendar.js';
import { newReviewOperationId, readReviewSchedule, rescheduleTrackedGroup, reviewDateAfter } from './db.js';

const categories = {
    cards: { label: 'Vocabulary', limit: 2 },
    phrases: { label: 'Phrases', limit: 2 }
};
const reviewDateFormat = new Intl.DateTimeFormat('en', { dateStyle: 'full' });
const reviewMonthFormat = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric' });
const formatReviewDate = date => reviewDateFormat.format(date);
const dayStart = date => reviewDateAfter(0, date).getTime();

export function buildReviewWorkload(snapshot) {
    return Object.fromEntries(Object.keys(categories).map(category => {
        const days = new Map();
        for (const record of snapshot[category]) {
            if (record.status !== 'active' || record.nextReviewDate == null) continue;
            const date = record.nextReviewDate?.toDate?.() ?? new Date(record.nextReviewDate);
            const day = dayStart(date);
            if (!Number.isFinite(day)) continue;
            if (!days.has(day)) days.set(day, new Map());
            const groups = days.get(day);
            const name = reviewGroupKey(category, record);
            if (!groups.has(name)) groups.set(name, new Set());
            if (category === 'phrases' && Array.isArray(record.sources)) {
                for (const source of record.sources) if (typeof source === 'string') groups.get(name).add(source);
            }
        }
        return [category, days];
    }));
}

function activeGroupNames(category, records) {
    return new Set(records.filter(record => record.status === 'active').map(record => reviewGroupKey(category, record)));
}

function assessDay(workload, category, day, incoming) {
    const current = Object.fromEntries(Object.keys(categories).map(key => [key, workload[key].get(day) ?? new Map()]));
    const projected = new Set(current[category].keys());
    for (const name of incoming) projected.add(name);
    return { current, projected, exceedsLimit: projected.size > categories[category].limit };
}

export function assessReviewDate(workload, category, date, records) {
    return assessDay(workload, category, dayStart(date), activeGroupNames(category, records));
}

export function recommendReviewDates(workload, category, requested, records, start, end) {
    const dates = [];
    const { limit } = categories[category];
    const requestedDay = dayStart(requested);
    const incoming = activeGroupNames(category, records);
    for (let date = start; date <= end; date = reviewDateAfter(1, date)) {
        const day = dayStart(date);
        const occupied = workload[category].get(day)?.size ?? 0;
        if (day === requestedDay || occupied >= limit) continue;
        const assessment = assessDay(workload, category, day, incoming);
        if (!assessment.exceedsLimit) dates.push({ date, assessment, occupied });
    }
    return dates;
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
        if (assessment.exceedsLimit) return resolveConflict(category, requested, records, persist, addCalendarMonths(lastAllowed, 3), assessment);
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
    warning.querySelector('[data-review-tables]').replaceChildren(...[...assessment.current[category].keys()].sort().map(name => {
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
            for (const button of dialog.querySelectorAll('button:not(.review-date-eye)')) button.disabled = busy;
        }
        options.disabled = busy;
        schedule.disabled = busy || !selected;
        refresh.disabled = busy;
        overrideAction.disabled = busy;
        override.querySelector('[data-override-no]').disabled = busy;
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

    function previewDate(button, item) {
        showReviewDetails(button, 'Scheduled reviews', content => {
            const date = document.createElement('p');
            date.textContent = formatReviewDate(item.date);
            content.append(date);
            for (const [key, config] of Object.entries(categories)) {
                const groups = item.assessment.current[key];
                const heading = document.createElement('h3');
                heading.textContent = config.label;
                const counts = document.createElement('p');
                counts.textContent = `${groups.size}/${config.limit} occupied · ${Math.max(0, config.limit - groups.size)} available`;
                content.append(heading, counts);
                if (!groups.size) continue;
                const list = document.createElement('ul');
                for (const [name, sources] of groups) {
                    const entry = document.createElement('li');
                    entry.textContent = key === 'phrases' ? phraseGroupLabel(name, sources) : name;
                    list.append(entry);
                }
                content.append(list);
            }
        });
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
            if (busy || !input.checked) return;
            selected = item;
            renderSummary();
            syncControls();
        });
        card.append(input, date, timing, workload, indicator);
        const wrapper = document.createElement('div');
        wrapper.className = 'review-date-option';
        const eye = document.createElement('button');
        eye.type = 'button';
        eye.className = 'review-date-eye';
        eye.title = 'View scheduled reviews';
        eye.setAttribute('aria-label', eye.title);
        eye.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z"/><circle cx="12" cy="12" r="2.5"/></svg>';
        eye.disabled = !Object.values(item.assessment.current).some(groups => groups.size);
        listen(eye, 'click', () => previewDate(eye, item));
        wrapper.append(card, eye);
        return wrapper;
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
            const months = new Map();
            for (const item of dates) {
                const month = reviewMonthFormat.format(item.date);
                if (!months.has(month)) months.set(month, []);
                months.get(month).push(makeDateCard(item));
            }
            grid.replaceChildren(...Array.from(months, ([month, cards]) => {
                const section = document.createElement('section');
                const heading = document.createElement('h3');
                heading.textContent = month;
                const monthGrid = document.createElement('div');
                monthGrid.className = 'review-date-grid';
                monthGrid.append(...cards);
                section.append(heading, monthGrid);
                return section;
            }));
            options.scrollTop = 0;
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
                    await refreshDates('Availability changed. Choose another date. ');
                    return;
                }
                setStatus(dialog, 'Saving your review…');
            }
            await persist(date);
            finish(true);
        } catch (error) {
            if (error instanceof ReviewConflict || error instanceof DataConflict) {
                finish(false, error);
                return;
            }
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

    return new Promise((resolve, reject) => {
        const dispose = onLearningRevoked(() => finish(false));
        function finish(saved, error) {
            dispose();
            listeners.abort();
            active?.close();
            if (error) reject(error);
            else resolve(saved);
        }
        for (const dialog of [warning, recommendations, override]) {
            listen(dialog, 'cancel', event => {
                event.preventDefault();
                if (busy) return;
                if (dialog === override) openRecommendations();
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

export async function postponeReviewGroup(category, records, days, expected) {
    if (!records.length) return null;
    return runReviewAction(async () => {
        const base = new Date();
        const requested = reviewDateAfter(days, base);
        const operationId = newReviewOperationId();
        let savedDate;
        const saved = await approveReviewDate(category, requested, records, async date => {
            savedDate = await rescheduleTrackedGroup(category, records, expected, operationId, date);
        }, reviewDateAfter(365, base));
        return saved ? { dateLabel: formatReviewDate(savedDate), changed: records.length } : null;
    });
}
