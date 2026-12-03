import { onLearningRevoked } from './learning-session.js';
import { persistImport, readImportRecords } from './db.js';
import { classifyImport, importContent, parseImport, resolveImport, validateImportSettings } from './import-plan.js';
import { approveReviewDate, runReviewAction } from './review-scheduler.js';
import { showToast } from './ui.js';

const labels = {
    unique: 'New',
    exact: 'Exact duplicate',
    normalized: 'Normalized duplicate',
    conflict: 'Potential conflict',
    'different-meaning': 'Different meaning',
    invalid: 'Invalid'
};

function addText(parent, tag, text) {
    const element = document.createElement(tag);
    element.textContent = text;
    parent.append(element);
    return element;
}

function previewImport(category, rows, settings) {
    const dialog = document.getElementById('importPreview');
    const output = dialog.querySelector('[data-import-summary]');
    const list = dialog.querySelector('[data-import-rows]');
    const confirm = dialog.querySelector('[data-import-confirm]');
    const decisions = new Map();
    const counts = Object.fromEntries(Object.keys(labels).map(kind => [kind, 0]));
    let plan;
    list.replaceChildren();
    dialog.querySelector('[data-import-destination]').textContent = category === 'cards'
        ? `Vocabulary · ${settings.name}` : `Phrases · ${settings.sources[0]}`;
    for (const row of rows) {
        counts[row.kind]++;
        const entry = document.createElement('li');
        addText(entry, 'strong', `Line ${row.line} · ${labels[row.kind]}`);
        addText(entry, 'p', row.raw);
        if (row.error) addText(entry, 'p', row.reason);
        else {
            if (row.match?.line) addText(entry, 'p', `Matches input line ${row.match.line}.`);
            if (row.match?.record) addText(entry, 'p', `Existing: ${Object.values(importContent(category, row.match.record)).join(' — ')}`);
            const label = document.createElement('label');
            label.textContent = 'Action ';
            const select = document.createElement('select');
            select.setAttribute('aria-label', `Action for line ${row.line}`);
            select.add(new Option('Skip', 'skip'));
            if (!['exact', 'normalized'].includes(row.kind)) select.add(new Option('Create', 'create'));
            for (const record of row.replacementTargets) {
                select.add(new Option(`Replace content: ${Object.values(importContent(category, record)).join(' — ')} [${record.id}]`, `replace:${record.id}`));
            }
            select.value = ['unique', 'different-meaning'].includes(row.kind) ? 'create' : 'skip';
            select.addEventListener('change', () => {
                decisions.set(row.line, select.value);
                update();
            });
            label.append(select);
            entry.append(label);
        }
        list.append(entry);
    }
    const classification = [`Detected: ${rows.length}`, ...Object.entries(counts).map(([kind, count]) => `${labels[kind]}: ${count}`)].join(' · ');
    function update() {
        try {
            plan = resolveImport(category, rows, decisions);
            confirm.disabled = plan.creates.length + plan.updates.length === 0;
            output.textContent = `${classification}. Skip: ${plan.skipped}. Create: ${plan.creates.length}. Update: ${plan.updates.length}.`;
        } catch (error) {
            plan = null;
            confirm.disabled = true;
            output.textContent = `${classification}. ${error.message}`;
        }
    }
    update();
    return new Promise(resolve => {
        const listeners = new AbortController();
        const options = { signal: listeners.signal };
        const dispose = onLearningRevoked(() => finish(null));
        function finish(selection) {
            dispose();
            listeners.abort();
            dialog.close();
            list.replaceChildren();
            resolve(selection);
        }
        dialog.querySelector('[data-import-cancel]').addEventListener('click', () => finish(null), options);
        dialog.addEventListener('cancel', event => {
            event.preventDefault();
            finish(null);
        }, options);
        dialog.addEventListener('close', () => {
            if (!dialog.open) finish(null);
        }, options);
        confirm.addEventListener('click', () => {
            if (!plan || confirm.disabled) return;
            confirm.disabled = true;
            finish(plan);
        }, options);
        dialog.showModal();
    });
}

export async function runImport(category, button, settings, text) {
    if (button.disabled) return null;
    button.disabled = true;
    const originalLabel = button.textContent;
    button.setAttribute('aria-busy', 'true');
    button.textContent = 'Loading preview…';
    try {
        return await runReviewAction(async () => {
            validateImportSettings(category, settings);
            const rows = parseImport(category, text);
            if (!rows.length) throw new Error('Enter at least one record.');
            const existing = rows.some(row => row.content) ? await readImportRecords(category, settings.name) : [];
            const classified = classifyImport(category, rows, existing);
            const plan = await previewImport(category, classified, settings);
            if (!plan) return null;
            button.textContent = 'Import in progress…';
            const result = await persistImport(category, plan, settings, existing,
                (date, records, persist) => approveReviewDate(category, date, records, persist));
            if (!result) return null;
            const invalid = rows.filter(row => row.error);
            showToast(`Created ${result.created}, updated ${result.updated}, skipped ${plan.skipped}, invalid ${invalid.length}.`, 'success');
            return { ...result, remaining: invalid.map(row => row.raw).join('\n') };
        });
    } catch (error) {
        const uncertain = ['unavailable', 'deadline-exceeded', 'unknown', 'internal'].includes(error.code);
        showToast(uncertain ? 'The import could not be confirmed. Check Library or open a fresh preview before retrying.'
            : error.message || 'The import failed.', 'error');
        return null;
    } finally {
        button.disabled = false;
        button.removeAttribute('aria-busy');
        button.textContent = originalLabel;
    }
}
