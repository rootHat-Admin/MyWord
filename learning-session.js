let session;
const listeners = new Set();

export function authorizeLearning(uid, expiresAt) {
    if (!uid || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
        throw new Error('Learning session is unavailable.');
    }
    if (session?.uid === uid) session.expiresAt = expiresAt;
    else {
        revokeLearning();
        session = { uid, expiresAt, controller: new AbortController() };
    }
}

export function revokeLearning() {
    if (!session) return;
    const previous = session;
    session = undefined;
    previous.controller.abort();
    for (const listener of listeners) listener();
}

export function onLearningRevoked(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function requireLearning(expected = session) {
    if (!expected || expected !== session || expected.expiresAt <= Date.now()) {
        if (expected && expected === session) revokeLearning();
        throw new Error('Sign in to access learning records.');
    }
    return expected;
}

export async function withLearning(operation) {
    const current = requireLearning();
    const signal = current.controller.signal;
    let cancel;
    const ended = new Promise((_, reject) => {
        cancel = () => reject(new Error('Sign in to access learning records.'));
        signal.addEventListener('abort', cancel, { once: true });
    });
    try {
        const result = await Promise.race([operation(() => requireLearning(current)), ended]);
        requireLearning(current);
        return result;
    } catch (error) {
        if (session === current && error?.code === 'unauthenticated') revokeLearning();
        throw error;
    } finally {
        signal.removeEventListener('abort', cancel);
    }
}

// Purge only legacy learning snapshots. Interface preferences remain untouched.
export function purgeLegacyLearningCache(storage) {
    for (const key of Object.keys(storage)) {
        if (key.startsWith('myword_cache_v1:')) storage.removeItem(key);
    }
}
