const dialogIds = ['analyzerModal', 'linksModal', 'textModal', 'linksPreviewModal',
    'learnModal', 'duplicatesModal', 'studyModal', 'phraseModal'];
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
        else document.getElementById('workspace').focus();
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

new MutationObserver(records => {
    for (const record of records) {
        for (const node of record.addedNodes) prepareControls(node);
    }
    syncDialog();
}).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });

document.addEventListener('keydown', event => {
    const target = event.target;
    if (event.key === 'Escape' && activeDialog?.matches('#analyzerModal, #linksModal, #duplicatesModal')) {
        activeDialog.querySelector('#closeAnalyzerModal, #closeLinksModal, #dupCancelBtn')?.click();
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

export async function loadPanel(container, label, read) {
    const request = Symbol();
    panelRequests.set(container, request);
    const message = document.createElement('p');
    message.className = 'panel-state';
    message.setAttribute('role', 'status');
    message.textContent = `Loading ${label}…`;
    container.replaceChildren(message);
    try {
        const result = await read();
        return panelRequests.get(container) === request ? result : undefined;
    } catch (error) {
        if (panelRequests.get(container) === request) {
            message.textContent = `Could not load ${label}. Reopen this view to try again.`;
            console.error(`Could not load ${label}:`, error);
        }
    }
}
