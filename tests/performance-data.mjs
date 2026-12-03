export function fixtures(size, now = new Date()) {
    const date = offset => new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    const cards = [], phrases = [];
    for (let i = 0; i < size; i++) {
        const phrase = i % 5 === 0;
        const group = Math.floor(i / 100);
        const created = date(-group - 1);
        const createdAt = [created.getDate(), created.getMonth() + 1, created.getFullYear() % 100]
            .map(value => String(value).padStart(2, '0')).join('.') + ':00.00.00';
        const nextReviewDate = date(group % 12 === 0 ? 0 : group % 30 + 1);
        const reviewTracking = { groupId: 'group-' + group, count: group % 8, legacy: false };
        if (reviewTracking.count) Object.assign(reviewTracking, { operationId: 'review-' + group, scheduledFor: nextReviewDate.toISOString() });
        const common = { id: 'synthetic-' + i, createdAt, createdAtRaw: created.toISOString(),
            nextReviewDate: nextReviewDate.toISOString(), interval: 7, status: i % 11 ? 'active' : 'finished',
            sources: [phrase ? 'everyday' : 'book'], links: ['https://example.test/learning'], reviewTracking };
        if (phrase) phrases.push({ ...common, english: 'Practice phrase ' + i, russian: 'Учебная фраза ' + i });
        else cards.push({ ...common, dictionaryName: 'Dictionary ' + group, word: 'word ' + i,
            translation: 'слово ' + i, phraseEn: 'Example ' + i, phraseRu: 'Пример ' + i, learnedAt: created.toISOString() });
    }
    return { cards, phrases };
}
