import { onLearningRevoked } from './learning-session.js';
import { showReviewDetails } from './ui.js';
import { earliestCreation, formatTableAge } from './review-calendar.js';

const dateLabel = new Intl.DateTimeFormat('en', { dateStyle: 'long' });
let midnightTimer;

function refreshAges() {
    clearTimeout(midnightTimer);
    const now = new Date();
    for (const age of document.querySelectorAll('[data-review-created]')) {
        const value = formatTableAge(new Date(Number(age.dataset.reviewCreated)), now);
        age.textContent = value ? ` · ${value}` : '';
    }
    const next = new Date(now);
    next.setHours(24, 0, 0, 50);
    midnightTimer = setTimeout(refreshAges, next - now);
}

const lifetime = new AbortController();
window.addEventListener('pageshow', refreshAges, { signal: lifetime.signal });
document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshAges();
}, { signal: lifetime.signal });
onLearningRevoked(() => {
    lifetime.abort();
    clearTimeout(midnightTimer);
});

export function appendReviewMetadata(header, records, name, tracking, showDate = false) {
    // Groups have no separate creation timestamp. Use the earliest valid
    // member creation timestamp, with the legacy date string as a fallback.
    const created = earliestCreation(records);
    const metadata = document.createElement('span');
    metadata.className = 'review-group-meta';
    if (created) {
        if (showDate) metadata.textContent = dateLabel.format(created);
        const age = document.createElement('span');
        age.dataset.reviewCreated = String(+created);
        const value = formatTableAge(created);
        age.textContent = value ? ` · ${value}` : '';
        metadata.append(age);
    }
    const counter = document.createElement('button');
    counter.type = 'button';
    counter.className = 'review-group-counter';
    counter.textContent = `${tracking.count}T`;
    counter.setAttribute('aria-label', `Review history: ${counter.textContent}`);
    counter.addEventListener('click', event => {
        event.stopPropagation();
        showReviewDetails(counter, 'Review history', content => {
            const group = document.createElement('h3');
            group.textContent = name;
            const total = document.createElement('strong');
            total.textContent = counter.textContent;
            const description = document.createElement('p');
            const unit = tracking.count === 1 ? 'repetition' : 'repetitions';
            const times = tracking.count === 1 ? 'time' : 'times';
            description.textContent = tracking.legacy
                ? `${tracking.count} ${unit} recorded since tracking began.`
                : `You have repeated this table ${tracking.count} ${times}.`;
            content.append(group, total, description);
        });
    });
    metadata.append(document.createTextNode(' · '), counter);
    header.after(metadata);
    if (!midnightTimer) refreshAges();
}
