import { fixtures } from './performance-data.mjs';
import { activeSnapshots, cacheOnlyReads, rejectNextReads, requests, store } from './firestore-mock.mjs';

const result = document.createElement('output');
result.id = 'browser-result';
document.body.append(result);
const check = (condition, message) => { if (!condition) throw new Error(message); };
const find = selector => document.querySelector(selector);
const click = selector => find(selector).click();
const nextFrame = () => new Promise(resolve => setTimeout(resolve, 25));

try {
    result.textContent = 'Pending auth initialization';
    const workspace = find('#privateWorkspace');
    const login = find('#signInScreen form');
    check(workspace.hidden && workspace.inert && requests.length === 0, 'Learning data exposed before sign-in');
    await nextFrame();
    const submit = (email, password) => {
        login.elements.email.value = email;
        login.elements.password.value = password;
        login.requestSubmit();
    };
    submit('other@example.test', 'test-only');
    await nextFrame();
    check(workspace.hidden && requests.length === 0, 'Non-owner reached the workspace');
    submit('owner@example.test', 'wrong-password');
    await nextFrame();
    check(workspace.hidden && find('#signInScreen [role=status]').textContent.includes('credentials'), 'Login failure exposed content');
    submit('owner@example.test', 'test-only');
    for (let i = 0; workspace.hidden && i < 30; i++) await nextFrame();
    check(!workspace.hidden && !workspace.inert, 'Owner could not open the workspace');
    result.textContent = 'Pending load learning modules';
    const { clearCache, reviewDateAfter, getAllCards } = await import('../db.js');
    const { appendReviewMetadata } = await import('../review-meta.js');
    const { postponeReviewGroup } = await import('../review-scheduler.js');
    clearCache();
    localStorage.removeItem('todayViewMode');
    const now = reviewDateAfter(0);
    const requested = reviewDateAfter(1);
    const occupied = reviewDateAfter(4);
    const base = { word: 'test', translation: 'тест', status: 'active', createdAtRaw: now };
    const due = { ...base, dictionaryName: 'Today table', nextReviewDate: now };
    store.cards.set('today', { ...due, links: ['javascript:void(0)', 'https://example.test/dictionary'],
        word: '<test-marker>word</test-marker>', sources: ['<test-marker>source</test-marker>'] });
    store.cards.set('full-1', { ...base, dictionaryName: 'First scheduled', nextReviewDate: requested });
    store.cards.set('full-2', { ...base, dictionaryName: 'Second scheduled', nextReviewDate: requested });
    store.cards.set('occupied', { ...base, dictionaryName: 'Preview table', nextReviewDate: occupied });
    store.phrases.set('due-phrase', { ...base, english: 'Review me', russian: 'Повтори меня',
        createdAt: '24.11.26', nextReviewDate: now });
    store.phrases.set('phrase', { status: 'active', createdAt: '25.11.26', sources: ['everyday'], nextReviewDate: occupied });

    result.textContent = 'Pending Today rendering';
    click('[data-nav="today"]');
    await nextFrame();
    check(find('#todayCardsContainer [data-review-created]')?.textContent.includes('0d'), 'Vocabulary age missing');
    check(find('#todayCardsContainer .review-group-counter')?.textContent === '0T', 'Vocabulary counter missing');
    check(!find('test-marker') && find('#todayCardsContainer').textContent.includes('<test-marker>source</test-marker>'), 'Untrusted learning text was parsed as HTML');
    click('.show-links-btn');
    const links = [...document.querySelectorAll('#linksPreviewModal a')];
    check(links.length === 1 && links[0].protocol === 'https:' && links[0].rel.includes('noopener'), 'Unsafe source link remained clickable');
    click('#linksPreviewModal .close-modal');
    click('#viewModeVertical');
    await new Promise(resolve => setTimeout(resolve, 250));
    check(find('#viewModeVertical').getAttribute('aria-pressed') === 'true' &&
        find('#todayCardsContainer .review-group-counter')?.textContent === '0T', 'Counter missing in card view');
    result.textContent = 'Pending phrase timeout and retry';
    cacheOnlyReads.set('phrases', 2);
    const firstPhraseRequest = requests.length;
    click('#tabTodayPhrases');
    await new Promise(resolve => setTimeout(resolve, 16400));
    check(find('#todayPhrasesContainer').textContent.includes('app stopped waiting'), 'Local deadline was reported as a Firestore error');
    check(find('#todayCount').textContent === '—' && activeSnapshots.get('phrases') === 0, 'Timed-out reads remained active');
    check(requests.slice(firstPhraseRequest).filter(request => request.name === 'phrases').length === 2, 'Phrase retry issued extra reads');
    click('#todayPhrasesContainer .panel-state button');
    await nextFrame();
    check(find('#todayCount').textContent === '1' && find('#todayPhrasesContainer .phrase-cb'), 'Retry did not restore the scheduled phrase');
    rejectNextReads(...Array.from({ length: 2 }, () => Object.assign(new Error('offline'), { code: 'unavailable' })));
    click('#refreshToday');
    await new Promise(resolve => setTimeout(resolve, 300));
    check(find('#todayPhrasesContainer').dataset.loadState === 'stale' &&
        find('#todayCount').textContent === '1', 'Failed refresh lost cached phrases or their count');
    click('#refreshToday');
    await nextFrame();
    check(find('#todayPhrasesContainer').dataset.loadState === 'ready' &&
        find('#todayCount').textContent === '1', 'Refresh did not restore ready state');
    check(find('#todayPhrasesContainer [data-review-created]')?.textContent.includes('0d'), 'Phrase age missing');
    check(find('#todayPhrasesContainer .review-group-counter')?.textContent === '0T', 'Phrase counter missing');

    result.textContent = 'Pending recommendations and preview';
    const records = [{ id: 'today', ...due }];
    const expected = { count: 0, legacy: true };
    let action = postponeReviewGroup('cards', records, 1, expected);
    await nextFrame();
    click('#reviewLimitDialog button[value="recommendations"]');
    await nextFrame();
    const dialog = find('#reviewRecommendationsDialog');
    const options = find('[data-review-options]');
    check(dialog.open && options.scrollHeight > options.clientHeight, 'Recommendations do not scroll');
    const scheduleButton = find('[data-recommendation-schedule]');
    check(scheduleButton.getBoundingClientRect().bottom <= window.innerHeight, 'Schedule button is outside viewport');
    check(dialog.querySelectorAll('section').length > 3, 'Recommendations missing month sections');
    const eyes = [...dialog.querySelectorAll('.review-date-eye')];
    check(eyes.some(button => button.disabled), 'No disabled empty-date icon');
    const eye = eyes.find(button => !button.disabled);
    check(eye, 'No active occupied-date icon');
    const radio = dialog.querySelector('input[type=radio]');
    radio.click();
    options.scrollTop = 45;
    const scrollTop = options.scrollTop;
    const reads = requests.length;
    eye.click();
    const details = find('#reviewDetailsDialog');
    check(details.open && details.textContent.includes('Preview table') && details.textContent.includes('Everyday English'), 'Preview group names missing');
    check(details.textContent.includes('1/2 occupied · 1 available'), 'Preview capacity missing');
    check(details.textContent.includes('Vocabulary') && details.textContent.includes('Phrases'), 'Preview content types missing');
    check(requests.length === reads, 'Preview issued a query');
    details.querySelector('[autofocus]').click();
    await nextFrame();
    check(dialog.open && radio.checked && options.scrollTop === scrollTop && document.activeElement === eye, 'Preview lost selection, scroll or focus');
    click('[data-recommendation-cancel]');
    check(await action === null && !store.cards.get('today').reviewTracking, 'Cancel counted a review');
    result.textContent = 'Pending schedule confirmation';
    action = postponeReviewGroup('cards', records, 1, expected);
    await nextFrame();
    click('#reviewLimitDialog button[value="recommendations"]');
    await nextFrame();
    dialog.querySelector('input[type=radio]').click();
    click('[data-recommendation-schedule]');
    check((await action)?.changed === 1 && store.cards.get('today').reviewTracking.count === 1, 'Selected date did not count once');

    result.textContent = 'Pending override confirmation';
    const updated = store.cards.get('today');
    action = postponeReviewGroup('cards', [{ id: 'today', ...updated }], 1, updated.reviewTracking);
    await nextFrame();
    click('#reviewLimitDialog button[value="override"]');
    click('[data-override-yes]');
    check((await action)?.changed === 1 && store.cards.get('today').reviewTracking.count === 2, 'Add anyway did not count once');

    result.textContent = 'Pending history preview';
    const header = document.createElement('span');
    document.body.append(header);
    appendReviewMetadata(header, [due], 'Today table', store.cards.get('today').reviewTracking, true);
    const counter = header.nextElementSibling.querySelector('button');
    counter.focus();
    counter.click();
    check(details.open && details.textContent.includes('2 repetitions recorded since tracking began.'), 'History details incorrect');
    let cancelled = false;
    details.addEventListener('cancel', () => { cancelled = true; }, { once: true });
    details.requestClose();
    check(cancelled && !details.open, 'Native cancel did not close history');
    check(store.cards.get('today').reviewTracking.count === 2, 'History changed count');
    check(document.activeElement === counter, `History lost focus to ${document.activeElement?.tagName}`);
    // Keep this test page available after the real logout action.
    result.textContent = 'Pending import preview and persistence';
    click('[data-nav="create"]');
    const importDialog = find('#importPreview');
    async function waitForImport(button) {
        for (let attempt = 0; find(button).disabled && attempt < 120; attempt++) await nextFrame();
        check(!find(button).disabled, 'Import did not finish: ' + (find('#appToast')?.textContent ?? 'no message'));
    }
    const wordInput = find('#wordsInput');
    find('#dictName').value = 'Browser import';
    find('#createDate').value = '2020-01-01';
    wordInput.value = 'Old example — Старый пример — bank — банк';
    click('#saveDictBtn');
    await nextFrame();
    check(importDialog.open && ![...store.cards.values()].some(card => card.dictionaryName === 'Browser import'), 'Vocabulary wrote before confirmation');
    importDialog.requestClose();
    await nextFrame();
    check(wordInput.value.includes('Old example'), 'Cancel removed the import draft');
    click('#saveDictBtn');
    await nextFrame();
    click('[data-import-confirm]');
    click('[data-import-confirm]');
    await waitForImport('#saveDictBtn');
    const imported = [...store.cards.entries()].filter(([, card]) => card.dictionaryName === 'Browser import');
    check(imported.length === 1, 'First confirmation did not create exactly one card: ' + (find('#appToast')?.textContent ?? ''));

    click('[data-nav="create"]');
    find('#dictName').value = 'Browser import';
    find('#createDate').value = '2020-01-01';
    wordInput.value = 'New example — Новый пример — bank — банк\nRiver bank — Берег реки — bank — берег реки\nUnfinished';
    click('#saveDictBtn');
    await nextFrame();
    let actionSelect = find('#importPreview select');
    check(importDialog.open && actionSelect.options.length === 3, 'Missing duplicate choices');
    actionSelect.value = `replace:${imported[0][0]}`;
    actionSelect.dispatchEvent(new Event('change'));
    click('[data-import-cancel]');
    await nextFrame();
    check(store.cards.get(imported[0][0]).phraseEn === 'Old example', 'Cancelling duplicate resolution modified a card');

    click('#saveDictBtn');
    await nextFrame();
    actionSelect = find('#importPreview select');
    actionSelect.value = `replace:${imported[0][0]}`;
    actionSelect.dispatchEvent(new Event('change'));
    check(find('[data-import-summary]').textContent.includes('Create: 1. Update: 1'), 'Final preview does not match choices');
    click('[data-import-confirm]');
    await waitForImport('#saveDictBtn');
    check(store.cards.get(imported[0][0]).phraseEn === 'New example' && wordInput.value === 'Unfinished' &&
        [...store.cards.values()].some(card => card.dictionaryName === 'Browser import' && card.translation === 'берег реки'),
    'Mixed import did not match the confirmed plan');

    click('#tabCreatePhrase');
    click('.phrase-source-btn[data-source="everyday"]');
    find('#createPhraseDate').value = '2020-01-01';
    find('#phrasesInput').value = 'Well-known — Хорошо известный';
    click('#savePhraseBtn');
    await nextFrame();
    check(importDialog.open && ![...store.phrases.values()].some(phrase => phrase.english === 'Well-known'), 'Phrases wrote before confirmation');
    click('[data-import-confirm]');
    await waitForImport('#savePhraseBtn');
    check([...store.phrases.values()].some(phrase => phrase.english === 'Well-known'), 'Phrase import was not persisted');

    result.textContent = 'Pending data synchronization';
    click('[data-nav="dictionaries"]');
    click('#tabLibPhrases');
    await nextFrame();
    check(find('#phrasesList').dataset.loadState === 'ready', 'Phrase Library did not load');
    click('#tabLibWords');
    await nextFrame();
    check(find('#dictList').dataset.loadState === 'ready', 'Vocabulary Library did not load on tab switch');
    check(!find('#dictList .edit-input'), 'Collapsed dictionary allocated rows');
    click('#dictList [data-expand-control]');
    const draft = find('#dictList .edit-input');
    const initialDraftValue = draft.value;
    draft.value = 'Unsaved draft';
    draft.dispatchEvent(new Event('input'));
    click('#tabLibPhrases');
    click('#tabLibWords');
    check(draft.isConnected && draft.value === 'Unsaved draft', 'Tab switch lost unsaved edits');
    click('[data-nav="analytics"]');
    await nextFrame();
    check(find('#analyticsStatus').dataset.state === 'ready', 'Analytics did not load from confirmed data');
    const unavailable = () => Object.assign(new Error('offline'), { code: 'unavailable' });
    rejectNextReads(unavailable(), unavailable(), unavailable(), unavailable());
    click('#refreshAnalyticsBtn');
    await new Promise(resolve => setTimeout(resolve, 300));
    check(find('#analyticsStatus').dataset.state === 'stale', 'Failed refresh did not label stale analytics');
    store.cards.clear();
    store.phrases.clear();
    click('#refreshAnalyticsBtn');
    await nextFrame();
    check(find('#analyticsStatus').dataset.state === 'ready' && !find('#dictStatsContainer').textContent.includes('Browser import'),
        'An authoritative empty snapshot did not replace old analytics');
    click('[data-nav="today"]');
    await nextFrame();
    check(find('#todayPhrasesContainer').dataset.loadState === 'empty', 'Empty snapshot did not clear Today');
    result.textContent = 'Pending large Library rendering';
    const large = fixtures(10000);
    for (const category of ['cards', 'phrases']) {
        for (const { id, ...record } of large[category]) store[category].set(id, record);
    }
    // Restore the synthetic draft so an explicit refresh may replace this
    // panel. The earlier checks already covered keeping an active draft.
    draft.value = initialDraftValue;
    draft.dispatchEvent(new Event('input'));
    clearCache();
    click('[data-nav="dictionaries"]');
    await nextFrame();
    const dictionaryHeaders = [...document.querySelectorAll('#dictList [data-expand-control]')];
    check(dictionaryHeaders.length === 100, 'Large Library hid dictionaries');
    check(!find('#dictList .edit-input'), 'Closed dictionaries rendered their rows');
    dictionaryHeaders.at(-1).focus();
    dictionaryHeaders.at(-1).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    check(dictionaryHeaders.at(-1).getAttribute('aria-expanded') === 'true' &&
        dictionaryHeaders.at(-1).parentElement.querySelectorAll('tbody tr').length === 80,
    'The last dictionary did not expose all 80 editable rows');
    click('#tabLibPhrases');
    await nextFrame();
    const phraseHeaders = [...document.querySelectorAll('#phrasesList [data-expand-control]')];
    check(phraseHeaders.length === 100 && !find('#phrasesList .edit-phrase'), 'Phrase groups did not render lazily');
    phraseHeaders.at(-1).click();
    check(phraseHeaders.at(-1).parentElement.querySelectorAll('tbody tr').length === 20, 'The last phrase group was truncated');
    click('#tabLibWords');
    await nextFrame();
    check(find('#dictList [aria-expanded="true"]')?.parentElement.querySelectorAll('tbody tr').length === 80,
        'Expanded dictionary was not restored when switching tabs');
    result.textContent = 'Pending logout';
    const mockLogout = await import('./auth-mock.mjs');
    mockLogout.blockReload();
    click('#signOut');
    await nextFrame();
    check(workspace.hidden && workspace.inert && !find('#todayCardsContainer'), 'Revocation retained the workspace DOM');
    let rejected = false;
    try { await getAllCards(); } catch { rejected = true; }
    check(rejected, 'Revoked session could read its cache');
    result.textContent = 'PASS';
} catch (error) {
    result.textContent = error.message;
}
