import { getApp, initializeApp } from 'firebase/app';
import {
    browserSessionPersistence, getAuth, getIdTokenResult, onIdTokenChanged,
    setPersistence, signInWithEmailAndPassword, signOut
} from 'firebase/auth';
import { ownerUid } from './firebase-owner.js';
import { authorizeLearning, onLearningRevoked, purgeLegacyLearningCache, requireLearning, revokeLearning } from './learning-session.js';

const gate = document.getElementById('signInScreen');
const workspace = document.getElementById('privateWorkspace');
const form = gate.querySelector('form');
const status = gate.querySelector('[role="status"]');
const submit = form.querySelector('button');
const logout = document.getElementById('signOut');
const finishLogout = document.getElementById('finishSignOut');
let auth;
let activated = false;
let locked = false;
let expiryTimer;
let revision = 0;
let checkedUid;
let unsubscribeAuth;

function showSignIn(message, canSignIn = true) {
    gate.hidden = false;
    status.textContent = message;
    form.hidden = !canSignIn;
    submit.disabled = !canSignIn;
}

function removeWorkspace() {
    workspace.hidden = true;
    workspace.inert = true;
    workspace.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
    for (const field of workspace.querySelectorAll('input, textarea')) {
        if (field.type === 'checkbox' || field.type === 'radio') field.checked = false;
        else field.value = '';
    }
    // Modules can retain references to detached panels. Clear their rendered
    // content before detaching the workspace.
    for (const panel of workspace.querySelectorAll('.screen, dialog')) panel.replaceChildren();
    for (const id of ['appToast', 'textModal', 'linksPreviewModal', 'learnModal', 'studyModal', 'phraseModal']) {
        document.getElementById(id)?.remove();
    }
    workspace.replaceChildren();
    window.speechSynthesis?.cancel();
}

async function endSession(message = 'Signing out…') {
    locked = true;
    revision++;
    clearTimeout(expiryTimer);
    unsubscribeAuth?.();
    revokeLearning();
    removeWorkspace();
    showSignIn(message, false);
    finishLogout.hidden = true;
    try {
        await signOut(auth);
        window.location.reload();
    } catch {
        status.textContent = 'The workspace is locked. Sign-out could not be completed. Try again.';
        finishLogout.hidden = false;
    }
}

async function handleToken(user) {
    if (locked) return;
    const update = ++revision;
    clearTimeout(expiryTimer);
    if (!user || user.uid !== ownerUid) {
        if (activated) return endSession('Your session ended. Signing out…');
        if (user) {
            try { await signOut(auth); }
            catch { showSignIn('Access is restricted to the owner. Clear this browser session and try again.', false); return; }
        }
        showSignIn(user ? 'Access is restricted to the owner.' : 'Sign in to open your learning workspace.');
        return;
    }
    try {
        const forceRefresh = checkedUid !== user.uid;
        checkedUid = user.uid;
        const result = await getIdTokenResult(user, forceRefresh);
        if (update !== revision || locked) return;
        const expiresAt = Date.parse(result.expirationTime);
        authorizeLearning(user.uid, expiresAt);
        // Revalidate through Firebase before the token expires. While an online
        // refresh is pending, the existing token retains its original expiry.
        expiryTimer = setTimeout(async () => {
            if (update !== revision || locked) return;
            const deadline = setTimeout(() => {
                if (update === revision && !locked) void endSession('Your session expired. Signing out…');
            }, Math.max(expiresAt - Date.now(), 0));
            try {
                await getIdTokenResult(user, true);
                if (update === revision && !locked) await handleToken(user);
            } catch {
                if (update === revision && !locked) await endSession('Your session could not be renewed. Signing out…');
            } finally {
                clearTimeout(deadline);
            }
        }, Math.max(expiresAt - Date.now() - 60000, 1000));

        if (!activated) {
            // Mark startup in progress before importing. A later token event
            // can revoke the session while these modules are loading.
            activated = true;
            await import('./app.js');
            if (locked) return;
            workspace.hidden = false;
            workspace.inert = false;
            gate.hidden = true;
        }
    } catch {
        if (update !== revision || locked) return;
        if (activated) await endSession('The workspace could not be opened. Signing out…');
        else {
            checkedUid = undefined;
            revokeLearning();
            showSignIn('Could not verify this session. Check your connection and try again.');
        }
    }
}

async function start() {
    try { purgeLegacyLearningCache(window.localStorage); }
    catch { /* Storage can be unavailable. Learning snapshots are memory-only. */ }
    if (!ownerUid) {
        showSignIn('Owner access has not been configured.', false);
        return;
    }
    try {
        initializeApp(window.firebaseConfig);
        auth = getAuth(getApp());
        await setPersistence(auth, browserSessionPersistence);
        onLearningRevoked(() => {
            if (activated && !locked) void endSession('Your session ended. Signing out…');
        });
        unsubscribeAuth = onIdTokenChanged(auth, handleToken, () => {
            if (activated) void endSession('Your session could not be verified. Signing out…');
            else showSignIn('Could not verify sign-in. Reload the page to try again.', false);
        });
    } catch {
        showSignIn('Could not initialize sign-in. Reload the page to try again.', false);
    }
}

form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!auth || locked || submit.disabled) return;
    submit.disabled = true;
    status.textContent = 'Signing in…';
    try {
        await signInWithEmailAndPassword(auth, form.elements.email.value.trim(), form.elements.password.value);
    } catch (error) {
        const message = error.code === 'auth/network-request-failed'
            ? 'Could not contact sign-in. Check your connection and try again.'
            : error.code === 'auth/too-many-requests'
                ? 'Too many attempts. Wait before trying again.'
                : 'Could not sign in with those credentials.';
        showSignIn(message);
    } finally {
        form.elements.password.value = '';
    }
});
logout.addEventListener('click', () => void endSession());
finishLogout.addEventListener('click', () => void endSession());
window.addEventListener('pagehide', () => { workspace.hidden = true; });
window.addEventListener('pageshow', event => {
    if (!event.persisted || !activated || locked) return;
    try {
        requireLearning();
        workspace.hidden = false;
    } catch {
        if (!locked) void endSession('Your session ended. Signing out…');
    }
});
void start();
