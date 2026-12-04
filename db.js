import { createSnapshotStore, DataConflict, deadline, retryRead, serverSnapshot, uncertainWrite } from './data-sync.js';
import { contentKey, importBytes, importContent, MAX_IMPORT_BYTES, MAX_IMPORT_WRITES, validateImportContent, validateImportSettings } from './import-plan.js';
import { getApp } from 'firebase/app';
import * as firestore from 'firebase/firestore';
import { onLearningRevoked, requireLearning, revokeLearning, withLearning } from './learning-session.js';
import { planReviewWrite, reviewGroupKey, reviewGroupState, ReviewConflict } from './review-groups.js';
import { safeLearningUrl } from './security-render.js';

const db = firestore.getFirestore(getApp());
const { collection, query, where, doc } = firestore;
function getDocsFromServer(target) {
    const signal = requireLearning().controller.signal;
    return withLearning(async check => {
        try {
            return await retryRead(milliseconds => serverSnapshot((next, error) =>
                firestore.onSnapshot(target, { includeMetadataChanges: true }, next, error),
            signal, milliseconds), check, { cancellable: true });
        } catch (error) {
            if (error.code === 'permission-denied') {
                check();
                revokeLearning();
            }
            throw error;
        }
    });
}
const maxWrites = 500;
const fieldValue = value => JSON.stringify(value, (_, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
        ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
const pendingWrites = new Map();
const needsReconciliation = new Set();
const dataListeners = new Set();

export function onDataChanged(listener) {
    dataListeners.add(listener);
    return () => dataListeners.delete(listener);
}

function notifyChange(categories) {
    for (const listener of dataListeners) queueMicrotask(() => {
        if (dataListeners.has(listener)) listener(categories);
    });
}

async function transact(categories, action) {
    const session = requireLearning();
    if (categories.some(name => pendingWrites.has(name))) throw new DataConflict('A write is still awaiting confirmation. Check the updated data before retrying.');
    if (categories.some(name => needsReconciliation.has(name))) {
        throw new DataConflict('The previous write outcome is unconfirmed. Refresh the affected data before retrying.');
    }
    const token = {};
    categories.forEach(name => pendingWrites.set(name, token));
    let timedOut = false;
    const check = () => {
        requireLearning(session);
        if (timedOut) throw new DataConflict('The transaction timed out before its next attempt.');
    };
    const operation = Promise.resolve().then(() => {
        check();
        return firestore.runTransaction(db, transaction => {
            check();
            return action(transaction, check);
        });
    }).then(result => {
        requireLearning(session);
        if (timedOut) {
            categories.forEach(name => cache.invalidate(name));
            notifyChange(categories);
        }
        return result;
    }).catch(error => {
        requireLearning(session);
        if (uncertainWrite(error)) {
            categories.forEach(name => {
                cache.invalidate(name);
                needsReconciliation.add(name);
            });
        }
        if (error.code === 'unauthenticated') revokeLearning();
        throw error;
    }).finally(() => {
        for (const name of categories) if (pendingWrites.get(name) === token) pendingWrites.delete(name);
    });
    try {
        return await withLearning(() => deadline(operation, 20000));
    } catch (error) {
        if (uncertainWrite(error)) {
            timedOut = error.code === 'deadline-exceeded';
            if (timedOut) categories.forEach(name => needsReconciliation.add(name));
            throw new DataConflict('Write confirmation was interrupted. Refresh to check the result before retrying. An in-flight write may still finish.');
        }
        throw error;
    }
}

// --- Firestore Timestamp / Date -> ISO-строка (иначе JSON.stringify ломает Timestamp) ---
function normalizeValue(v) {
    if (v && typeof v.toDate === 'function') v = v.toDate();
    if (v instanceof Date) return isNaN(v.getTime()) ? null : v.toISOString();
    return v;
}
function normalizeFields(obj) {
    const out = {};
    for (const [k, v] of Object.entries(obj)) out[k] = normalizeValue(v);
    return out;
}
function normalizeDoc(id, data) { return { ...normalizeFields(data), id }; }

function toJsDate(v) { return v && v.toDate ? v.toDate() : new Date(v); }

function startOfToday() {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
}
const cache = createSnapshotStore(async name => {
    const snapshot = await getDocsFromServer(collection(db, name));
    return snapshot.docs.map(entry => normalizeDoc(entry.id, entry.data()));
});

export async function readLearningCollection(name, options = {}) {
    const session = requireLearning();
    const snapshot = await cache.load(name, {
        force: options.force || needsReconciliation.has(name),
        check: () => requireLearning(session)
    });
    if (snapshot.state === 'ready' && !pendingWrites.has(name)) needsReconciliation.delete(name);
    return snapshot;
}

async function getCollectionCached(name, options) {
    const snapshot = await readLearningCollection(name, options);
    if (snapshot.state === 'stale') throw snapshot.error ?? new DataConflict('Refresh the data before continuing.');
    return snapshot.records.slice();
}

export const getAllCards = options => getCollectionCached('cards', options);
export const getAllPhrases = options => getCollectionCached('phrases', options);

export function clearCache() {
    cache.clear();
}
onLearningRevoked(() => {
    clearCache();
    pendingWrites.clear();
    needsReconciliation.clear();
    dataListeners.clear();
});

function applyConfirmed(name, apply) {
    cache.invalidate(name, apply);
    notifyChange([name]);
}

// Capacity decisions use a fresh, bounded schedule snapshot. Normal view caches are untouched.
export async function readReviewSchedule(start, endExclusive) {
    async function read(name) {
        const snap = await getDocsFromServer(query(
            collection(db, name),
            where('nextReviewDate', '>=', start),
            where('nextReviewDate', '<', endExclusive)
        ));
        return snap.docs.map(record => normalizeDoc(record.id, record.data()));
    }
    const [cards, phrases] = await Promise.all([read('cards'), read('phrases')]);
    return { cards, phrases };
}

export function reviewDateAfter(days, base = new Date()) {
    const date = new Date(base);
    date.setDate(date.getDate() + days);
    date.setHours(0, 0, 0, 0);
    return date;
}

// ===== ДАТА =====
export function formatDate(date) {
    const d = new Date(date);
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = String(d.getFullYear()).slice(-2);
    const hours = String(d.getHours()).padStart(2, '0');
    const minutes = String(d.getMinutes()).padStart(2, '0');
    const seconds = String(d.getSeconds()).padStart(2, '0');
    return `${day}.${month}.${year}:${hours}.${minutes}.${seconds}`;
}

// Preview uses an authoritative snapshot. Cards are scoped to the destination
// dictionary. Phrases preserve their existing collection-wide duplicate scope.
export async function readImportRecords(category, name) {
    if (needsReconciliation.has(category)) {
        const records = await getCollectionCached(category, { force: true });
        return category === 'cards' ? records.filter(record => record.dictionaryName === name) : records;
    }
    const source = collection(db, category);
    const target = category === 'cards' ? query(source, where('dictionaryName', '==', name)) : source;
    const snapshot = await getDocsFromServer(target);
    return snapshot.docs.map(entry => normalizeDoc(entry.id, entry.data()));
}

async function importDocumentId(category, scope, content) {
    const key = JSON.stringify([scope, contentKey(category, content)]);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
    return 'import-' + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function persistImport(category, plan, settings, existing, approveDate) {
    const session = requireLearning();
    const { creates, updates } = plan;
    if (!creates.length && !updates.length) throw new Error('No changes selected.');
    if (creates.length + updates.length > MAX_IMPORT_WRITES ||
        new Set(updates.map(update => update.id)).size !== updates.length) {
        throw new Error('The import must contain at most 500 distinct writes.');
    }
    const createdAtRaw = validateImportSettings(category, settings);
    for (const content of creates) validateImportContent(category, content);
    for (const update of updates) validateImportContent(category, update.content);
    const { name, interval, sources, links } = settings;
    const safeLinks = links.map(safeLearningUrl);
    if (safeLinks.includes(null)) throw new Error('Every link must use HTTP or HTTPS.');
    const createdAt = formatDate(createdAtRaw);
    const requested = reviewDateAfter(interval, createdAtRaw);
    if (!Number.isFinite(+requested) || requested.getFullYear() > 9999) throw new Error('Choose a valid review date.');
    const group = category === 'cards' ? { dictionaryName: name } : {};
    const scope = category === 'cards' ? name : '';
    const occupiedIds = new Set(existing.map(record => record.id));
    const ids = await Promise.all(creates.map(async content => {
        // A content replacement preserves the document ID. Allocate the next
        // deterministic slot if that ID now belongs to different content.
        let attempt = 0;
        let id;
        do {
            id = await importDocumentId(category, [scope, attempt++], content);
        } while (occupiedIds.has(id));
        return id;
    }));
    if (new Set(ids).size !== ids.length || updates.some(update => ids.includes(update.id))) {
        throw new Error('The same record is selected more than once.');
    }
    const key = reviewGroupKey(category, { ...group, createdAt });
    const groupMembers = existing.filter(record => reviewGroupKey(category, record) === key);
    const tracking = reviewGroupState(groupMembers);
    if (creates.length && !tracking.groupId) {
        tracking.groupId = await importDocumentId(category, 'group:' + key, importContent(category, {}));
    }
    const records = creates.map(content => ({
        ...content, ...group, ...(category === 'cards' ? { phrase: content.phraseEn } : {}),
        createdAtRaw, createdAt, nextReviewDate: requested, status: 'active',
        interval, sources, links: safeLinks, reviewTracking: tracking
    }));
    if (importBytes({ records, updates }) > MAX_IMPORT_BYTES) {
        throw new Error('The import is too large for one atomic transaction. Split it into smaller imports.');
    }
    const createRefs = ids.map(id => doc(db, category, id));
    const updateRefs = updates.map(({ id }) => doc(db, category, id));
    const candidate = groupMembers.find(record => record.reviewTracking?.groupId === tracking.groupId &&
        record.reviewTracking.count === tracking.count) ?? groupMembers[0];
    const witness = creates.length && candidate ? doc(db, category, candidate.id) : null;

    async function persist(date) {
        requireLearning(session);
        await transact([category], async (transaction, check) => {
            const entries = await Promise.all([...createRefs, ...updateRefs, ...(witness ? [witness] : [])]
                .map(ref => transaction.get(ref)));
            check();
            const creationsExist = entries.slice(0, creates.length).some(entry => entry.exists());
            const editsChanged = updates.some(({ previous }, index) => {
                const entry = entries[creates.length + index];
                if (!entry.exists()) return true;
                const data = entry.data();
                return (category === 'cards' && data.dictionaryName !== name) ||
                    JSON.stringify(importContent(category, data)) !== JSON.stringify(previous);
            });
            const current = witness ? entries.at(-1) : null;
            const before = candidate?.reviewTracking ?? {};
            const after = current?.data()?.reviewTracking ?? {};
            const trackingChanged = current && (!current.exists() || Object.keys(before).length !== Object.keys(after).length ||
                Object.keys(before).some(field => after[field] !== before[field]));
            if (creationsExist || editsChanged || trackingChanged) {
                throw new Error('Records changed since the preview. Open a fresh preview before importing.');
            }
            records.forEach((record, index) => transaction.set(createRefs[index], { ...record, nextReviewDate: date }));
            updates.forEach(({ content }, index) => transaction.update(updateRefs[index], content));
        });
        requireLearning(session);
        const changes = new Map(updates.map(({ id, content }) => [id, content]));
        applyConfirmed(category, docs => {
            const present = new Set(docs.map(record => record.id));
            const added = records.map((record, index) => normalizeDoc(ids[index], { ...record, nextReviewDate: date }))
                .filter(record => !present.has(record.id));
            return docs.map(record => changes.has(record.id) ? { ...record, ...changes.get(record.id) } : record).concat(added);
        });
    }

    if (records.length && approveDate) {
        if (!await approveDate(requested, records, persist)) return null;
    } else {
        await persist(requested);
    }
    return { created: creates.length, updated: updates.length };
}

const dueBySnapshot = new WeakMap();

export function dueRecords(records) {
    const today = startOfToday();
    const cached = dueBySnapshot.get(records);
    if (cached?.day === +today) return cached.records;
    const due = records.filter(record => record.status === 'active' && record.nextReviewDate != null)
        .map(record => ({ ...record, nextReviewDate: toJsDate(record.nextReviewDate) }))
        .filter(record => record.nextReviewDate <= today);
    dueBySnapshot.set(records, { day: +today, records: due });
    return due;
}

export const getTodayCards = async () => dueRecords(await getAllCards());
export const getTodayPhrases = async () => dueRecords(await getAllPhrases());

function validateWritePlan(items) {
    const distinct = new Set(items.map(item => JSON.stringify([item.coll, item.id])));
    if (items.length > maxWrites || items.length !== distinct.size || importBytes(items) > MAX_IMPORT_BYTES ||
        items.some(item => !['cards', 'phrases'].includes(item.coll) || typeof item.id !== 'string' || !item.id || item.id.includes('/'))) {
        throw new DataConflict('This operation needs at most 500 distinct records and must fit in one transaction.');
    }
}

async function changeRecords(items, { remove = false } = {}) {
    if (!items.length) return 0;
    validateWritePlan(items);
    const categories = [...new Set(items.map(item => item.coll))];
    const refs = items.map(item => doc(db, item.coll, item.id));
    await transact(categories, async (transaction, check) => {
        const entries = await Promise.all(refs.map(ref => transaction.get(ref)));
        check();
        items.forEach((item, index) => {
            const entry = entries[index];
            if (!entry.exists()) {
                if (remove) return;
                throw new DataConflict('A record was deleted in another session. Refresh before continuing.');
            }
            const current = normalizeDoc(entry.id, entry.data());
            if (item.expected && Object.entries(normalizeFields(item.expected)).some(([field, value]) =>
                fieldValue(current[field]) !== fieldValue(value))) {
                throw new DataConflict('A record changed in another session. Preserve your draft and reload before trying again.');
            }
            if (remove) transaction.delete(refs[index]);
            else transaction.update(refs[index], item.fields);
        });
    });
    for (const name of categories) {
        const changes = new Map(items.filter(item => item.coll === name).map(item => [item.id, item]));
        applyConfirmed(name, docs => remove ? docs.filter(record => !changes.has(record.id))
            : docs.map(record => changes.has(record.id) ? { ...record, ...normalizeFields(changes.get(record.id).fields) } : record));
    }
    return items.length;
}

export function completeCards(records) {
    const learnedAt = new Date();
    return changeRecords(records.map(record => ({ coll: 'cards', id: record.id,
        expected: { status: 'active', nextReviewDate: record.nextReviewDate },
        fields: { status: 'finished', learnedAt } })));
}

export function updateCardsBatch(updates) {
    return changeRecords(updates.map(update => ({ ...update, coll: 'cards' })));
}

export function updatePhrase(id, fields, expected) {
    return changeRecords([{ coll: 'phrases', id, fields, expected }]);
}

export function deleteDocsBatch(items) {
    const unique = new Map(items.map(item => [JSON.stringify([item.coll, item.id]), item]));
    return changeRecords([...unique.values()], { remove: true });
}

export const newReviewOperationId = () => doc(collection(db, 'cards')).id;

// The existing documents carry the same group identity and revision. Include
// finished and future members so the next visible subset retains the count.
export async function rescheduleTrackedGroup(category, records, expected, operationId, date) {
    const session = requireLearning();
    const key = reviewGroupKey(category, records[0]);
    const source = collection(db, category);
    const namedCards = category === 'cards' && key !== 'No dictionary';
    const datedPhrases = category === 'phrases' && key !== 'Без даты';
    const candidates = namedCards ? query(source, where('dictionaryName', '==', key))
        : datedPhrases ? query(source, where('createdAt', '>=', key), where('createdAt', '<', key + '\uf8ff'))
        : source;
    try {
        const reads = [getDocsFromServer(candidates)];
        if (expected.groupId) {
            reads.push(getDocsFromServer(query(source, where('reviewTracking.groupId', '==', expected.groupId))));
        }
        const snapshots = await Promise.all(reads);
        const refs = new Map();
        for (const snapshot of snapshots) {
            for (const entry of snapshot.docs) {
                const record = entry.data();
                if (reviewGroupKey(category, record) === key ||
                    (expected.groupId && record.reviewTracking?.groupId === expected.groupId)) refs.set(entry.id, entry.ref);
            }
        }
        // Always read the selected records too, so a deletion or changed date
        // between rendering and committing causes a conflict.
        for (const record of records) refs.set(record.id, doc(db, category, record.id));
        if (refs.size > 500) throw new Error('This study group exceeds the 500-record limit for an atomic review. No records were changed.');
        const targetIds = new Set(records.map(record => record.id));
        const targets = records.map(record => normalizeDoc(record.id, record));
        requireLearning(session);
        const committed = await transact([category], async (transaction, check) => {
            const entries = await Promise.all([...refs.values()].map(ref => transaction.get(ref)));
            const members = entries.filter(entry => entry.exists()).map(entry => normalizeDoc(entry.id, entry.data()));
            check();
            const matching = members.filter(record => reviewGroupKey(category, record) === key ||
                (expected.groupId && record.reviewTracking?.groupId === expected.groupId));
            const state = planReviewWrite(matching, targets, expected, operationId, date);
            if (reviewGroupState(matching).operationId !== operationId) {
                for (const record of matching) {
                    const patch = targetIds.has(record.id) ? { nextReviewDate: date, reviewTracking: state } : { reviewTracking: state };
                    transaction.update(refs.get(record.id), patch);
                }
            }
            return { state, ids: new Set(matching.map(record => record.id)) };
        });
        const apply = docs => docs.map(record => {
            if (!committed.ids.has(record.id)) return record;
            const patch = targetIds.has(record.id) ? { nextReviewDate: committed.state.scheduledFor } : {};
            return { ...record, ...patch, reviewTracking: committed.state };
        });
        applyConfirmed(category, apply);
        return new Date(committed.state.scheduledFor);
    } catch (error) {
        if (error instanceof ReviewConflict) {
            cache.invalidate(category);
        }
        throw error;
    }
}
