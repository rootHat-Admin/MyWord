// In-memory SDK substitute. Bare Firebase imports resolve here in tests.
export const store = { cards: new Map(), phrases: new Map() };
export const requests = [];
let serial = Promise.resolve();
let nextId = 0;
let failWrite = false;
const readFailures = [];
export const rejectNextReads = (...errors) => readFailures.push(...errors);
export const rejectNextWrite = (error = new Error('Simulated commit failure')) => { failWrite = error; };
export const initializeApp = () => ({});
export const getApp = () => ({});
export const getFirestore = () => ({});
export const collection = (_, name) => name;
export const doc = (dbOrCollection, collectionName, id) => id === undefined
    ? { name: dbOrCollection, id: 'generated-' + ++nextId }
    : { name: collectionName, id };
export const where = (...args) => args;
export const query = (name, ...filters) => ({ name, filters });
const snapshot = (ref, value) => ({ id: ref.id, ref, exists: () => value !== undefined, data: () => structuredClone(value) });
export async function getDocs(target) {
    const { name, filters } = typeof target === 'string' ? { name: target, filters: [] } : target;
    const request = { name, filters, documents: 0 };
    requests.push(request);
    if (readFailures.length) throw readFailures.shift();
    const docs = [...store[name]].filter(([, record]) => filters.every(([key, op, expected]) => {
        const value = key.split('.').reduce((result, field) => result?.[field], record);
        switch (op) {
            case '==': return value === expected;
            case '>=': return value >= expected;
            case '<': return value < expected;
            case '<=': return value <= expected;
            default: throw new Error('Unexpected query operator');
        }
    })).map(([id, value]) => snapshot({ name, id }, value));
    request.documents = docs.length;
    return { docs, forEach: action => docs.forEach(action) };
}
export const getDocsFromServer = getDocs;
export async function getCountFromServer(target) {
    const count = (await getDocs(target)).docs.length;
    return { data: () => ({ count }) };
}
export const updateDoc = async (ref, fields) => Object.assign(store[ref.name].get(ref.id), structuredClone(fields));
export const deleteDoc = async ref => store[ref.name].delete(ref.id);
export function writeBatch() {
    const writes = [];
    return {
        set: (ref, value) => writes.push(() => store[ref.name].set(ref.id, structuredClone(value))),
        commit: async () => writes.forEach(write => write())
    };
}
export function runTransaction(_, action) {
    const result = serial.then(async () => {
        const writes = [];
        const value = await action({
            get: async ref => snapshot(ref, store[ref.name].get(ref.id)),
            set: (ref, fields) => writes.push(() => store[ref.name].set(ref.id, structuredClone(fields))),
            update: (ref, fields) => writes.push(() => updateDoc(ref, fields)),
            delete: ref => writes.push(() => deleteDoc(ref))
        });
        if (failWrite) {
            const error = failWrite;
            failWrite = false;
            throw error;
        }
        for (const write of writes) await write();
        return value;
    });
    serial = result.catch(() => {});
    return result;
}

export const cacheOnlyReads = new Map();
export const activeSnapshots = new Map();
export function onSnapshot(target, _, next, error) {
    const name = typeof target === 'string' ? target : target.name;
    activeSnapshots.set(name, (activeSnapshots.get(name) ?? 0) + 1);
    let active = true;
    const cacheOnly = cacheOnlyReads.get(name) ?? 0;
    if (cacheOnly) cacheOnlyReads.set(name, cacheOnly - 1);
    getDocs(target).then(value => {
        if (active) next(cacheOnly ? { docs: [], metadata: { fromCache: true } } : value);
    }, cause => { if (active) error(cause); });
    return () => {
        if (!active) return;
        active = false;
        activeSnapshots.set(name, activeSnapshots.get(name) - 1);
    };
}
