export function reviewGroupKey(category, record) {
    return category === 'cards'
        ? record.dictionaryName || 'No dictionary'
        : record.createdAt?.slice(0, 8) || 'Без даты';
}

const phraseCategories = {
    everyday: 'Everyday English',
    university: 'University & Lectures',
    discussion: 'Communication & Discussions',
    it: 'IT & Programming',
    'ai-cyber': 'AI & Cybersecurity',
    academic: 'Academic English'
};

export function phraseGroupLabel(date, sources) {
    const labels = [...sources].map(source => phraseCategories[source] ?? source).sort();
    return labels.length ? `${date} · ${labels.join(', ')}` : date;
}

export function reviewGroupState(records) {
    let latest;
    for (const record of records) {
        const state = record.reviewTracking;
        if (state && Number.isSafeInteger(state.count) && state.count >= 0 &&
            (!latest || state.count > latest.count)) latest = state;
    }
    return {
        ...latest,
        count: latest?.count ?? 0,
        legacy: Boolean(latest?.legacy || records.some(record => !record.reviewTracking))
    };
}

export class ReviewConflict extends Error {}

export function planReviewWrite(members, targets, expected, operationId, date) {
    const current = reviewGroupState(members);
    const membersById = new Map(members.map(record => [record.id, record]));
    if (current.operationId === operationId) return current;
    if (current.count !== expected.count || current.operationId !== expected.operationId ||
        targets.some(target => {
            const member = membersById.get(target.id);
            return member?.status !== 'active' || member.nextReviewDate !== target.nextReviewDate;
        })) {
        throw new ReviewConflict('This group changed in another session. Reload the queue and try again.');
    }
    return {
        groupId: current.groupId ?? operationId,
        count: current.count + 1,
        legacy: current.legacy,
        operationId,
        scheduledFor: date.toISOString()
    };
}

// Snapshot arrays are immutable by convention. Weak keys let obsolete
// revisions and their derived groups be collected once no screen uses them.
const groupIndexes = { cards: new WeakMap(), phrases: new WeakMap() };

export function groupReviewMembers(category, records) {
    const index = groupIndexes[category];
    const existing = index.get(records);
    if (existing) return existing;
    const groups = new Map();
    for (const record of records) {
        const key = reviewGroupKey(category, record);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(record);
    }
    index.set(records, groups);
    return groups;
}
