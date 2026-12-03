import { dataMessage } from './data-sync.js';
import { onLearningRevoked, requireLearning } from './learning-session.js';
const dialogIds = ['analyzerModal', 'linksModal', 'textModal', 'linksPreviewModal',
    'learnModal', 'studyModal', 'phraseModal'];
const dialogSelector = dialogIds.map(id => '#' + id).join(', ');
const focusableSelector = 'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]';
let activeDialog;
let returnFocus;

function syncDialog() {
    const dialogs = [...document.querySelectorAll(dialogSelector)].filter(el => !el.classList.contains('hidden'));
    const next = dialogs.at(-1);
    if (next === activeDialog) return;

    if (activeDialog && !next) {
        if (returnFocus?.isConnected) returnFocus.focus();
        else document.getElementById('workspace')?.focus();
    }
    if (!activeDialog && next) returnFocus = document.activeElement;
    activeDialog = next;
    document.body.classList.toggle('dialog-open', Boolean(next));
    if (!next) return;
    next.classList.add('app-dialog');
    next.setAttribute('role', 'dialog');
    next.setAttribute('aria-modal', 'true');
    next.setAttribute('aria-label', next.querySelector('h2, h3, h4')?.textContent.trim() || 'Study and review');
    next.tabIndex = -1;
    if (!next.contains(document.activeElement)) {
        (next.querySelector(focusableSelector) || next).focus();
    }
}

function prepareControls(root) {
    if (!(root instanceof Element)) return;
    const selector = '.word-clickable, .translate-clickable, .phrase-clickable, .forecast-header, [data-expand-control]';
    const controls = [...root.querySelectorAll(selector)];
    if (root.matches(selector)) controls.push(root);
    for (const control of controls) {
        if (control.tagName === 'BUTTON') continue;
        control.setAttribute('role', 'button');
        control.tabIndex = 0;
    }
}

const observer = new MutationObserver(records => {
    for (const record of records) {
        for (const node of record.addedNodes) prepareControls(node);
    }
    syncDialog();
});
observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
onLearningRevoked(() => {
    observer.disconnect();
    activeDialog = returnFocus = undefined;
});

document.addEventListener('keydown', event => {
    const target = event.target;
    if (event.key === 'Escape' && activeDialog?.matches('#analyzerModal, #linksModal')) {
        activeDialog.querySelector('#closeAnalyzerModal, #closeLinksModal')?.click();
        return;
    }
    if (event.key === 'Tab' && activeDialog) {
        const controls = [...activeDialog.querySelectorAll(focusableSelector)].filter(el => el.getClientRects().length);
        const first = controls[0];
        const last = controls.at(-1);
        if (!first || !activeDialog.contains(target) || (event.shiftKey ? target === first : target === last)) {
            event.preventDefault();
            ((event.shiftKey ? last : first) || activeDialog).focus();
        }
        return;
    }
    if (target instanceof Element && target.matches('[role="button"]:not(button)') && ['Enter', ' '].includes(event.key)) {
        event.preventDefault();
        target.click();
    }
});

for (const group of document.querySelectorAll('[role="tablist"]')) {
    const tabs = [...group.querySelectorAll('[role="tab"]')];
    const sync = () => tabs.forEach(tab => {
        const active = tab.classList.contains('active');
        tab.setAttribute('aria-selected', String(active));
        tab.tabIndex = active ? 0 : -1;
    });
    group.addEventListener('click', sync);
    group.addEventListener('keydown', event => {
        const index = tabs.indexOf(event.target);
        if (index === -1) return;
        const indices = { ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1 };
        if (!(event.key in indices)) return;
        event.preventDefault();
        const tab = tabs[indices[event.key]];
        tab.focus();
        tab.click();
    });
    sync();
}

export function showToast(message, type = 'success') {
    try { requireLearning(); } catch { return; }
    document.getElementById('appToast')?.remove();
    const toast = document.createElement('div');
    toast.id = 'appToast';
    toast.className = 'app-toast';
    toast.dataset.tone = type;
    toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
    const labels = { success: 'Success', error: 'Error', warning: 'Warning', info: 'Info' };
    toast.textContent = `${labels[type] || 'Info'} · ${message}`;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 6500);
}

const panelRequests = new WeakMap();

export async function loadPanel(container, label, read, retry) {
    const request = Symbol();
    panelRequests.set(container, request);
    const message = document.createElement('p');
    message.className = 'panel-state';
    message.setAttribute('role', 'status');
    message.textContent = container.childElementCount ? `Refreshing ${label}…` : `Loading ${label}…`;
    container.dataset.loadState = 'loading';
    container.setAttribute('aria-busy', 'true');
    container.replaceChildren(message);
    const active = () => container.isConnected && panelRequests.get(container) === request;
    function showRetry(text, target) {
        target.textContent = text + ' ';
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn-ghost';
        button.textContent = 'Retry';
        button.addEventListener('click', retry);
        target.append(button);
    }
    try {
        const snapshot = await read();
        if (!active()) return;
        container.dataset.loadState = snapshot.state === 'stale' ? 'stale' : snapshot.records.length ? 'ready' : 'empty';
        if (snapshot.state === 'stale') {
            const notice = message;
            showRetry(`Showing the last confirmed snapshot. ${dataMessage(snapshot.error)}`, notice);
            // Rendering runs in the awaiting caller, then places this status
            // above the result on the next task.
            setTimeout(() => { if (active()) container.prepend(notice); }, 0);
        }
        return snapshot.records;
    } catch (error) {
        if (!active()) return;
        container.dataset.loadState = navigator.onLine === false ? 'offline' : 'error';
        showRetry(`Could not load ${label}. ${dataMessage(error)}`, message);
    } finally {
        if (active()) container.removeAttribute('aria-busy');
    }
}

export async function runDataAction(button, action) {
    if (button.disabled) return;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    try {
        await action();
    } catch (error) {
        showToast(dataMessage(error), 'error');
    } finally {
        button.disabled = false;
        button.removeAttribute('aria-busy');
    }
}

// A native secondary dialog leaves the underlying dialog and its selection intact.
export function showReviewDetails(trigger, title, render) {
    const dialog = document.getElementById('reviewDetailsDialog');
    if (dialog.open) return;
    dialog.querySelector('h2').textContent = title;
    const content = dialog.querySelector('[data-review-details]');
    content.replaceChildren();
    render(content);
    const scroller = trigger.closest('[data-review-options]');
    const scrollTop = scroller?.scrollTop;
    dialog.addEventListener('close', () => {
        if (trigger.isConnected) trigger.focus({ preventScroll: true });
        if (scroller) scroller.scrollTop = scrollTop;
    }, { once: true });
    dialog.showModal();
}

// Keep the header available while allocating editable rows only on expansion.
export function lazyLibraryGroup(header, content, render, { expanded = false, tags, onToggle } = {}) {
    const icon = header.querySelector('.toggle-icon');
    let rendered = false;
    function toggle(open) {
        if (open && !rendered) {
            render();
            rendered = true;
        }
        content.classList.toggle('hidden', !open);
        tags?.classList.toggle('hidden', !open);
        header.setAttribute('aria-expanded', String(open));
        icon.textContent = open ? '▲' : '▼';
        onToggle?.(open);
    }
    header.setAttribute('data-expand-control', '');
    header.addEventListener('click', () => toggle(header.getAttribute('aria-expanded') !== 'true'));
    toggle(expanded);
}
