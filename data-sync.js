export class DataConflict extends Error {}

export const transientRead = error => ['unavailable', 'deadline-exceeded', 'read-timeout', 'aborted'].includes(error?.code);
export const uncertainWrite = error => ['unavailable', 'deadline-exceeded', 'unknown', 'internal'].includes(error?.code);

export function deadline(operation, milliseconds) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error('The request timed out.'), { code: 'deadline-exceeded' })), milliseconds);
    });
    return Promise.race([operation, timeout]).finally(() => clearTimeout(timer));
}

export function dataMessage(error) {
    if (error?.code === 'permission-denied' || error?.code === 'unauthenticated') return 'Access was denied. Check your sign-in.';
    if (error?.code === 'unavailable') return 'Firestore is unavailable. Check your connection and retry.';
    if (error?.code === 'read-timeout') return 'The app stopped waiting for a server snapshot. Check your connection and retry.';
    if (error?.code === 'deadline-exceeded') return 'Firestore did not respond in time. Check your connection and retry.';
    return error?.message || 'The operation could not be completed.';
}

// One authoritative snapshot and at most one current request per collection.
// Invalidation also detaches older requests. Their callers follow the newest
// snapshot instead of rendering the response they originally requested.
export function createSnapshotStore(read, { ttl = 60000, now = Date.now } = {}) {
    const slots = new Map();
    const slotFor = name => {
        if (!slots.has(name)) slots.set(name, {});
        return slots.get(name);
    };

    async function load(name, { force = false, check = () => {} } = {}) {
        check();
        const slot = slotFor(name);
        if (!slot.pending && !force && slot.snapshot?.state === 'ready' &&
            now() - slot.snapshot.verifiedAt < ttl) return slot.snapshot;
        if (!slot.pending) {
            const request = {};
            slot.pending = request;
            request.promise = Promise.resolve().then(() => { check(); return read(name); }).then(records => {
                check();
                if (slot.pending === request) slot.snapshot = { records, state: 'ready', verifiedAt: now() };
            }, error => {
                check();
                if (slot.pending !== request) return;
                if (!slot.snapshot || !transientRead(error)) throw error;
                slot.snapshot = { ...slot.snapshot, state: 'stale', error };
            }).finally(() => {
                if (slot.pending === request) slot.pending = undefined;
            });
        }
        const pending = slot.pending;
        await pending.promise;
        check();
        if (slots.get(name) !== slot || (slot.pending && slot.pending !== pending) || !slot.snapshot) {
            return load(name, { check });
        }
        return slot.snapshot;
    }

    function invalidate(name, apply) {
        const slot = slotFor(name);
        slot.pending = undefined;
        if (slot.snapshot) {
            slot.snapshot = {
                ...slot.snapshot,
                records: apply ? apply(slot.snapshot.records) : slot.snapshot.records,
                state: apply && slot.snapshot.state === 'ready' ? 'ready' : 'stale'
            };
        }
    }

    return {
        load,
        invalidate,
        clear() {
            for (const slot of slots.values()) slot.pending = undefined;
            slots.clear();
        }
    };
}

// A one-shot server read over the SDK's cancellable listener API. Ignore
// intermediate cache events, including empty ones, and remove the listener
// before retrying or returning a result.
export function serverSnapshot(subscribe, signal, milliseconds) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(new Error('Sign in to access learning records.'));
            return;
        }
        let unsubscribe;
        let settled = false;
        const abort = () => finish(reject, new Error('Sign in to access learning records.'));
        const timer = setTimeout(() => finish(reject, Object.assign(
            new Error('No authoritative snapshot arrived before the local deadline.'), { code: 'read-timeout' })), milliseconds);
        function finish(callback, value) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
            unsubscribe?.();
            callback(value);
        }
        signal?.addEventListener('abort', abort, { once: true });
        try {
            unsubscribe = subscribe(snapshot => {
                if (!snapshot.metadata?.fromCache && !snapshot.metadata?.hasPendingWrites) finish(resolve, snapshot);
            }, error => finish(reject, error));
            if (settled) unsubscribe();
        } catch (error) {
            finish(reject, error);
        }
    });
}

export async function retryRead(read, check, { milliseconds = 8000, pause = 200, cancellable = false } = {}) {
    for (let attempt = 0; ; attempt++) {
        check();
        try {
            const result = await (cancellable ? read(milliseconds) : deadline(read(), milliseconds));
            if (result?.metadata?.fromCache || result?.metadata?.hasPendingWrites) {
                throw Object.assign(new Error('An authoritative snapshot was unavailable.'), { code: 'unavailable' });
            }
            return result;
        } catch (error) {
            if (attempt || !transientRead(error)) throw error;
            await new Promise(resolve => setTimeout(resolve, pause));
        }
    }
}
