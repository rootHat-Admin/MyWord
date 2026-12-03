export const browserSessionPersistence = {};
export const getAuth = () => ({});
export const setPersistence = async () => {};
let observer;
export function onIdTokenChanged(_, callback) {
    observer = callback;
    queueMicrotask(() => callback(null));
}
export const getIdTokenResult = async () => ({
    expirationTime: new Date(Date.now() + 3600000).toISOString()
});
export async function signInWithEmailAndPassword(_, email, password) {
    if (password !== 'test-only') throw Object.assign(new Error('Invalid login'), { code: 'auth/invalid-credential' });
    await observer({ uid: email === 'owner@example.test' ? 'test-owner' : 'test-other' });
}
let prevented = false;
export const blockReload = () => { prevented = true; };
export async function signOut() {
    if (prevented) throw new Error('Keep the result visible after verifying workspace lock');
}
