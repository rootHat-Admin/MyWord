import { DataConflict } from './data-sync.js';
import { onLearningRevoked } from './learning-session.js';
import { runImport } from './import-ui.js';
import { escapeHtml as esc } from './security-render.js';
import { phraseGroupLabel, groupReviewMembers, reviewGroupState, ReviewConflict } from './review-groups.js';
import { appendReviewMetadata } from './review-meta.js';
import { postponeReviewGroup } from './review-scheduler.js';
import { getPreferences } from './preferences.js';
import { lazyLibraryGroup, loadPanel, runDataAction, showToast } from './ui.js';
// phrases.js — модуль фраз для v3.0
import {
    dueRecords, readLearningCollection, updatePhrase, deleteDocsBatch
} from './db.js';
// 🚀 v3.1: прямых обращений к Firestore здесь больше нет — всё через db.js (кэш + обновление кэша при записи)

// ===== TTS (Web Speech API) — бесплатная озвучка, спокойный мужской голос =====
export function speechAvailable() {
    return Boolean(window.speechSynthesis) && typeof SpeechSynthesisUtterance === 'function';
}

export function englishVoices() {
    return window.speechSynthesis?.getVoices().filter(voice => /^en(?:[-_]|$)/i.test(voice.lang)) ?? [];
}

function selectVoice(voiceURI) {
    const voices = englishVoices();
    const maleHints = ['male', 'david', 'daniel', 'george', 'guy', 'mark', 'fred', 'james', 'ryan', 'tom'];
    return voices.find(voice => voice.voiceURI === voiceURI)
        ?? voices.find(voice => maleHints.some(hint => voice.name.toLowerCase().includes(hint)))
        ?? voices[0];
}

export function speakPhrase(text) {
    if (!text) return;
    if (!speechAvailable()) {
        showToast('Pronunciation is unavailable in this browser.', 'warning');
        return;
    }
    speechSynthesis.cancel(); // прерываем предыдущую озвучку, если была
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'en-US';
    const { speechRate, voiceURI } = getPreferences();
    utter.rate = speechRate;
    utter.pitch = 0.40;  // ниже тон → звучит как спокойный мужской голос
    utter.volume = 1;
    const voice = selectVoice(voiceURI);
    if (voice) {
        utter.voice = voice;
        utter.lang = voice.lang;
    }
    utter.onerror = event => {
        if (!['canceled', 'interrupted'].includes(event.error)) {
            showToast('The browser could not play pronunciation.', 'warning');
        }
    };
    speechSynthesis.speak(utter);
}

// ===== ТАБЫ В TODAY =====
const tabTodayWords = document.getElementById('tabTodayWords');
const tabTodayPhrases = document.getElementById('tabTodayPhrases');
const todayWordsContainer = document.getElementById('todayCardsContainer');
const todayPhrasesContainer = document.getElementById('todayPhrasesContainer');
const todayTitle = document.getElementById('todayTitle');

if (tabTodayWords && tabTodayPhrases) {
    tabTodayWords.addEventListener('click', () => {
        tabTodayWords.classList.add('active');
        tabTodayPhrases.classList.remove('active');
        todayWordsContainer.classList.remove('hidden');
        todayPhrasesContainer.classList.add('hidden');
        if (todayTitle) todayTitle.textContent = "📅 Today's Words";

    });
    tabTodayPhrases.addEventListener('click', async () => {
        tabTodayPhrases.classList.add('active');
        tabTodayWords.classList.remove('active');
        todayPhrasesContainer.classList.remove('hidden');
        todayWordsContainer.classList.add('hidden');
        if (todayTitle) todayTitle.textContent = "💬 Today's Phrases";
        await loadTodayPhrases();
    });
}

// ===== ТАБЫ В LIBRARY =====
const tabLibWords = document.getElementById('tabLibWords');
const tabLibPhrases = document.getElementById('tabLibPhrases');
const libWordsContainer = document.getElementById('libWordsContainer');
const libPhrasesContainer = document.getElementById('libPhrasesContainer');

if (tabLibWords && tabLibPhrases) {
    tabLibWords.addEventListener('click', () => {
        tabLibWords.classList.add('active');
        tabLibPhrases.classList.remove('active');
        libWordsContainer.classList.remove('hidden');
        libPhrasesContainer.classList.add('hidden');
    });
    tabLibPhrases.addEventListener('click', () => {
        tabLibPhrases.classList.add('active');
        tabLibWords.classList.remove('active');
        libPhrasesContainer.classList.remove('hidden');
        libWordsContainer.classList.add('hidden');
        loadLibraryPhrases();
    });
}

// ===== ТАБЫ В CREATE =====
const tabCreateWord = document.getElementById('tabCreateWord');
const tabCreatePhrase = document.getElementById('tabCreatePhrase');
const createWordForm = document.getElementById('createWordForm');
const createPhraseForm = document.getElementById('createPhraseForm');
const phraseLimitInfo = document.getElementById('phraseLimitInfo');

if (tabCreateWord && tabCreatePhrase) {
    tabCreateWord.addEventListener('click', () => {
        tabCreateWord.classList.add('active');
        tabCreatePhrase.classList.remove('active');
        createWordForm.classList.remove('hidden');
        createPhraseForm.classList.add('hidden');
    });
    tabCreatePhrase.addEventListener('click', async () => {
        tabCreatePhrase.classList.add('active');
        tabCreateWord.classList.remove('active');
        createPhraseForm.classList.remove('hidden');
        createWordForm.classList.add('hidden');
        // 🚀 v3.7: дневной лимит фраз убран — больше не показываем счётчик
        if (phraseLimitInfo) phraseLimitInfo.textContent = '';
    });
}

// ===== ВЫБОР ИСТОЧНИКОВ ДЛЯ ФРАЗ =====
// ===== ВЫБОР ИСТОЧНИКОВ ДЛЯ ФРАЗ (ТОЛЬКО ОДИН) =====
let selectedPhraseSource = null; // Теперь храним только одну строку, а не Set

document.querySelectorAll('.phrase-source-btn').forEach(btn => {
    btn.addEventListener('click', function() {
        const s = this.dataset.source;
        
        if (selectedPhraseSource === s) {
            // Если кликнули по уже выбранному — снимаем выбор
            selectedPhraseSource = null;
            this.classList.remove('btn-green'); 
            this.classList.add('btn-ghost');
        } else {
            // Снимаем выделение со всех остальных
            document.querySelectorAll('.phrase-source-btn').forEach(b => {
                b.setAttribute('aria-pressed', 'false');
                b.classList.remove('btn-green'); 
                b.classList.add('btn-ghost');
            });
            
            // Выделяем только текущий
            selectedPhraseSource = s;
            this.classList.remove('btn-ghost'); 
            this.classList.add('btn-green');
        }
        document.querySelectorAll('.phrase-source-btn').forEach(button => {
            button.setAttribute('aria-pressed', String(button.dataset.source === selectedPhraseSource));
        });
    });
});

// ===== ДАТА СОЗДАНИЯ ФРАЗ =====
function setPhraseDate() {
    // Возвращает YYYY-MM-DD для <input type="date">
    const n = new Date();
    const day = String(n.getDate()).padStart(2, '0');
    const month = String(n.getMonth() + 1).padStart(2, '0');
    const year = n.getFullYear();
    return `${year}-${month}-${day}`;
}
const createPhraseDate = document.getElementById('createPhraseDate');
if (createPhraseDate) createPhraseDate.value = setPhraseDate();

document.getElementById('savePhraseBtn').addEventListener('click', async function() {
    const input = document.getElementById('phrasesInput');
    const date = document.getElementById('createPhraseDate');
    const result = await runImport('phrases', this, {
        interval: Number(document.getElementById('phraseIntervalSelect').value),
        sources: selectedPhraseSource ? [selectedPhraseSource] : [],
        links: [],
        createDate: date.value
    }, input.value);
    if (!result) return;
    input.value = result.remaining;
    if (result.remaining) return;
    selectedPhraseSource = null;
    document.querySelectorAll('.phrase-source-btn').forEach(button => {
        button.setAttribute('aria-pressed', 'false');
        button.classList.remove('btn-green');
        button.classList.add('btn-ghost');
    });
    date.value = setPhraseDate();
});

// ===== ЗАГРУЗКА ФРАЗ НА СЕГОДНЯ =====
// ===== ЗАГРУЗКА ФРАЗ НА СЕГОДНЯ (С ГРУППИРОВКОЙ ПО ДАТЕ) =====
export async function loadTodayPhrases(force = false) {
    const container = document.getElementById('todayPhrasesContainer');
    if (!container) return;

    const counter = document.getElementById('todayCount');
    if (tabTodayPhrases.classList.contains('active')) counter.textContent = '—';
    const all = await loadPanel(container, 'due phrases',
        () => readLearningCollection('phrases', { force }), () => loadTodayPhrases(true));
    if (!all) return;
    const phrases = dueRecords(all);
    const members = groupReviewMembers('phrases', all);
    const tracking = new Map();

    // Обновляем счётчик в шапке
    const countEl = document.getElementById('todayCount');
    if (countEl && tabTodayPhrases.classList.contains('active')) countEl.textContent = phrases.length;

    if (phrases.length === 0) {
        container.innerHTML = '<div class="bg-[#111111] rounded-xl p-8 text-center text-gray-400 border border-[#303030]">🎉 Нет фраз на сегодня</div>';
        return;
    }

    container.innerHTML = '';

    // ===== ГРУППИРУЕМ ПО ДАТЕ СОЗДАНИЯ (как словари в словах) =====
    const grouped = Object.create(null);
    for (const ph of phrases) {
        // Берём дату из createdAt (формат ДД.ММ.ГГ:ЧЧ.ММ.СС) — первые 8 символов
        const dateKey = ph.createdAt ? ph.createdAt.slice(0, 8) : 'Без даты';
        if (!grouped[dateKey]) grouped[dateKey] = [];
        grouped[dateKey].push(ph);
    }

    // Сортируем даты от новых к старым
    const sortedDates = Object.keys(grouped).sort((a, b) => {
        // Парсим ДД.ММ.ГГ в дату для сортировки
        const parse = (s) => {
            const [d, m, y] = s.split('.');
            return new Date(`20${y}-${m}-${d}`);
        };
        return parse(b) - parse(a);
    });

    // ===== СТРОИМ КАЖДЫЙ БЛОК (по дате) =====
    for (const dateKey of sortedDates) {
        const datePhrases = grouped[dateKey];

        // ===== HEADER BLOCK =====
        const headerDiv = document.createElement('div');
        headerDiv.className = ' bg-[#222222] px-5 py-4 rounded-2xl mb-2 mt-4';
        headerDiv.dataset.phraseDate = dateKey;

        // Собираем все источники этого дня
        const allSources = new Set();
        datePhrases.forEach(p => {
            if (p.sources && p.sources.length) {
                p.sources.forEach(s => allSources.add(s));
            }
        });
        const sourceLabels = {
            'everyday': '💬 Everyday English',
            'university': '🎓 University & Lectures',
            'discussion': '🗣️ Communication & Discussions',
            'it': '💻 IT & Programming',
            'ai-cyber': '🤖 AI & Cybersecurity',
            'academic': '📚 Academic English'
        };
        const sourcesDisplay = Array.from(allSources).map(s => sourceLabels[s] || s).join(' ');

        const topRow = document.createElement('div');
        topRow.className = 'flex flex-wrap justify-between items-center gap-2 mb-2';
        topRow.innerHTML = `
            <div>
                <span class="text-white font-bold text-lg">📘 ${esc(dateKey)}</span>
                <span class="text-white/70 text-sm ml-2">(${datePhrases.length})</span>
                <span class="text-white/50 text-sm ml-2">✅ <span class="phrase-checked-count">0</span></span>
                ${sourcesDisplay ? `<div class="text-white/50 text-[10px] mt-1 flex flex-wrap gap-1" data-phrase-sources></div>` : ''}
            </div>
            <div class="flex gap-2 flex-wrap">
                <button class="copy-phrases-btn bg-[#222222] hover:bg-[#393939] text-white font-bold py-1.5 px-3 rounded-lg transition text-sm" data-date="${esc(dateKey)}">📋 Copy Phrases</button>
                <button class="study-phrases-btn bg-[#222222] hover:bg-[#393939] text-white font-bold py-1.5 px-3 rounded-lg transition text-sm" data-date="${esc(dateKey)}">📖 To Study</button>
                <button class="close-phrases-btn bg-green-500 hover:bg-green-600 text-white font-bold py-1.5 px-4 rounded-lg transition text-sm" data-date="${esc(dateKey)}">Delete selected phrases</button>
            </div>
        `;
        const sourceSummary = topRow.querySelector('[data-phrase-sources]');
        if (sourceSummary) sourceSummary.textContent = '📌 ' + sourcesDisplay;
        const groupMembers = members.get(dateKey) ?? datePhrases;
        const state = reviewGroupState(groupMembers);
        tracking.set(dateKey, state);
        const sources = new Set(groupMembers.flatMap(record => Array.isArray(record.sources) ? record.sources : [])
            .filter(source => typeof source === 'string'));
        appendReviewMetadata(topRow.firstElementChild.firstElementChild, groupMembers, phraseGroupLabel(dateKey, sources), state);
        headerDiv.appendChild(topRow);

        // ===== INTERVALS ROW =====
        const bottomRow = document.createElement('div');
        bottomRow.className = 'flex items-center gap-1 flex-wrap bg-white/10 rounded-lg p-2';
        bottomRow.innerHTML = `
            <span class="text-white text-xs font-medium mr-1">📌</span>
            <button data-interval="1" data-date="${esc(dateKey)}" class="phrase-interval-btn bg-white/20 hover:bg-white/40 text-white font-medium py-0.5 px-2 rounded text-xs transition">1d</button>
            <button data-interval="3" data-date="${esc(dateKey)}" class="phrase-interval-btn bg-white/20 hover:bg-white/40 text-white font-medium py-0.5 px-2 rounded text-xs transition">3d</button>
            <button data-interval="7" data-date="${esc(dateKey)}" class="phrase-interval-btn bg-white/20 hover:bg-white/40 text-white font-medium py-0.5 px-2 rounded text-xs transition">7d</button>
            <button data-interval="14" data-date="${esc(dateKey)}" class="phrase-interval-btn bg-white/20 hover:bg-white/40 text-white font-medium py-0.5 px-2 rounded text-xs transition">14d</button>
            <button data-interval="30" data-date="${esc(dateKey)}" class="phrase-interval-btn bg-white/20 hover:bg-white/40 text-white font-medium py-0.5 px-2 rounded text-xs transition">30d</button>
            <button data-interval="60" data-date="${esc(dateKey)}" class="phrase-interval-btn bg-white/20 hover:bg-white/40 text-white font-medium py-0.5 px-2 rounded text-xs transition">60d</button>
            <div class="flex items-center gap-0.5 bg-white/10 rounded px-1.5 py-0.5">
                <span class="text-white/80 text-xs">⚡</span>
                <input type="number" class="phrase-custom-interval w-10 bg-white/20 text-white placeholder-white/50 rounded px-1 py-0.5 text-xs text-center border-0 focus:outline-none" min="1" value="7">
                <button data-date="${esc(dateKey)}" class="phrase-custom-btn bg-[#222222] hover:bg-[#393939] text-white font-bold py-0.5 px-2 rounded text-xs transition">OK</button>
            </div>
        `;
        headerDiv.appendChild(bottomRow);
        container.appendChild(headerDiv);

        // ===== LIST OF PHRASES (для этой даты) =====
        const listDiv = document.createElement('div');
        listDiv.className = 'bg-[#111111] border border-[#303030] rounded-2xl p-2 space-y-1 mb-4';
        listDiv.dataset.dateList = dateKey;

        const truncate = (str, max = 22) => {
            if (!str) return '—';
            return str.length > max ? str.slice(0, max) + '…' : str;
        };

        datePhrases.forEach((ph, i) => {
            const row = document.createElement('div');
            row.className = 'grid grid-cols-12 gap-2 items-center px-3 py-2 rounded hover:bg-[#1a1a1a] transition border-b border-[#303030] last:border-0';
            row.dataset.phraseId = ph.id;
            row.dataset.date = dateKey;
            row.innerHTML = `
                <div class="col-span-1 text-center text-[11px] font-bold text-[#e5e5e5]">${i + 1}</div>
                <div class="col-span-1 text-center">
                    <input type="checkbox" aria-label="Select ${esc(ph.english)}" class="phrase-cb w-4 h-4 accent-green rounded" data-id="${esc(ph.id)}" data-date="${esc(dateKey)}">
                </div>
                <div class="col-span-4 text-[#e5e5e5] text-sm truncate phrase-clickable cursor-pointer hover:text-[#e5e5e5] transition" 
                     data-phrase-id="${esc(ph.id)}"
                     data-english="${esc(ph.english)}" 
                     data-russian="${esc(ph.russian)}"
                     title="Click to see full phrase">${esc(truncate(ph.english, 22))}</div>
                <div class="col-span-4 text-gray-300 text-sm truncate phrase-clickable cursor-pointer hover:text-white transition"
                     data-phrase-id="${esc(ph.id)}"
                     data-english="${esc(ph.english)}" 
                     data-russian="${esc(ph.russian)}"
                     title="Click to see full translation">${esc(truncate(ph.russian, 22))}</div>
                <div class="col-span-2 text-right">
                    <button class="copy-phrase-btn text-gray-400 hover:text-white transition text-sm" 
                            data-text="${esc(ph.english)} — ${esc(ph.russian)}"
                            title="Copy phrase">📋</button>
                </div>
            `;
            listDiv.appendChild(row);
        });
        container.appendChild(listDiv);
    }

    // ===== СОБЫТИЯ =====

    // Обновление счётчика галочек (в своём блоке)
    container.querySelectorAll('.phrase-cb').forEach(cb => {
        cb.addEventListener('change', function() {
            const date = this.dataset.date;
            const listEl = container.querySelector(`[data-date-list="${CSS.escape(date)}"]`);
            const count = listEl ? listEl.querySelectorAll('.phrase-cb:checked').length : 0;
            const countSpan = container.querySelector(`[data-phrase-date="${CSS.escape(date)}"] .phrase-checked-count`);
            if (countSpan) countSpan.textContent = count;
        });
    });

    // КЛИК ПО ФРАЗЕ → модалка
    container.querySelectorAll('.phrase-clickable').forEach(el => {
        el.addEventListener('click', function() {
            showPhraseModal(
                this.dataset.english,
                this.dataset.russian,
                this.dataset.phraseId
            );
        });
    });

    // КОПИРОВАНИЕ одной фразы
    container.querySelectorAll('.copy-phrase-btn').forEach(btn => {
        btn.addEventListener('click', async function(e) {
            e.stopPropagation();
            const text = this.dataset.text;
            const ok = await copyToClipboard(text);
            if (ok) {
                const orig = this.textContent;
                this.textContent = '✅';
                setTimeout(() => this.textContent = orig, 1500);
                showToast('Phrase copied to clipboard', 'success');
            } else {
                showToast('Failed to copy', 'error');
            }
        });
    });

    // КОПИРОВАТЬ ВСЕ фразы в блоке (по дате)
    container.querySelectorAll('.copy-phrases-btn').forEach(btn => {
        btn.addEventListener('click', async function() {
            const date = this.dataset.date;
            const listEl = container.querySelector(`[data-date-list="${CSS.escape(date)}"]`);
            const rows = listEl.querySelectorAll('.phrase-clickable[data-english]');
            const seen = new Set();
            const lines = [];
            rows.forEach(r => {
                const en = r.dataset.english;
                const ru = r.dataset.russian;
                const key = en + '|' + ru;
                if (!seen.has(key)) {
                    seen.add(key);
                    lines.push(`${en} — ${ru}`);
                }
            });
            const ok = await copyToClipboard(lines.join('\n'));
            if (ok) {
                const orig = this.textContent;
                this.textContent = '✅ Copied!';
                setTimeout(() => this.textContent = orig, 1500);
                showToast(`${lines.length} phrase(s) copied to clipboard`, 'success');
            } else {
                showToast('Failed to copy', 'error');
            }
        });
    });

    // TO STUDY — открыть модалку изучения фраз блока (по одной, с перелистыванием)
    container.querySelectorAll('.study-phrases-btn').forEach(btn => {
        btn.addEventListener('click', function() {
            const date = this.dataset.date;
            const listEl = container.querySelector(`[data-date-list="${CSS.escape(date)}"]`);
            const rows = listEl.querySelectorAll('.phrase-clickable[data-english]');
            const seen = new Set();
            const list = [];
            rows.forEach(r => {
                const en = r.dataset.english;
                const ru = r.dataset.russian;
                const key = en + '|' + ru;
                if (!seen.has(key)) {
                    seen.add(key);
                    list.push({ english: en, russian: ru });
                }
            });
            if (list.length === 0) { showToast('No phrases to study', 'warning'); return; }
            showStudyModal(list, date);
        });
    });

    // DONE — удалить выученные в блоке
    container.querySelectorAll('.close-phrases-btn').forEach(btn => {
        btn.addEventListener('click', async function() {
            const date = this.dataset.date;
            const listEl = container.querySelector(`[data-date-list="${CSS.escape(date)}"]`);
            const checked = listEl.querySelectorAll('.phrase-cb:checked');
            if (checked.length === 0) { alert('⚠️ Ничего не отмечено в этом блоке'); return; }
            if (!confirm(`✅ Выучено ${checked.length} фраз за ${date} — удалить навсегда?`)) return;
            await runDataAction(this, async () => {
                const ids = new Set([...checked].map(box => box.dataset.id));
                const count = await deleteDocsBatch(phrases.filter(record => ids.has(record.id))
                    .map(({ id, ...expected }) => ({ coll: 'phrases', id, expected })));
                showToast(`Removed ${count} selected phrase(s).`, 'success');
                loadTodayPhrases();
            });
        });
    });

    container.querySelectorAll('.phrase-interval-btn, .phrase-custom-btn').forEach(button => {
        button.addEventListener('click', async () => {
            const date = button.dataset.date;
            const input = button.classList.contains('phrase-custom-btn')
                ? button.closest('[data-phrase-date]').querySelector('.phrase-custom-interval') : null;
            const days = parseInt(input ? input.value : button.dataset.interval, 10);
            if (!days || days < 1 || days > 365) {
                showToast('Enter an interval from 1 to 365 days.', 'warning');
                input?.focus();
                return;
            }
            const records = grouped[date];
            try {
                const result = await postponeReviewGroup('phrases', records, days, tracking.get(date));
                if (!result) return;
                const complete = result.changed === records.length;
                showToast(`Postponed ${result.changed} of ${records.length} phrases to ${result.dateLabel}.`, complete ? 'success' : 'warning');
                loadTodayPhrases();
            } catch (error) {
                showToast(error.message, 'error');
                if (error instanceof ReviewConflict || error instanceof DataConflict) loadTodayPhrases(true);
            }
        });
    });
}

function showStudyModal(phrasesList, dateKey) {
    if (!phrasesList || phrasesList.length === 0) {
        showToast('No phrases to study', 'warning');
        return;
    }

    const old = document.getElementById('studyModal');
    if (old) old.remove();

    let idx = 0;

    const modal = document.createElement('div');
    modal.id = 'studyModal';
    modal.className = 'fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/90 ';
    modal.innerHTML = `
        <div class="relative bg-[#111111] rounded-2xl max-w-md w-full p-6 border border-[#303030] shadow-2xl min-h-[320px] flex flex-col">
            <button aria-label="Close phrase study" class="close-study-modal absolute top-3 right-3 text-gray-400 hover:text-white text-2xl leading-none" title="Close">&times;</button>
            <div class="text-center text-[#e5e5e5] text-xs font-bold uppercase tracking-wider mb-6">📖 To Study ${dateKey ? '— ' + esc(dateKey) : ''}</div>

            <div class="flex-1 flex flex-col items-center justify-center text-center gap-4 px-2">
                <div class="study-number text-[#e5e5e5] font-bold text-sm"></div>
                <div class="flex items-center justify-center gap-2">
                    <div class="study-en text-white text-xl font-semibold break-words whitespace-pre-wrap"></div>
                    <button class="study-speak-btn text-[#e5e5e5] hover:text-[#e5e5e5] transition text-2xl leading-none" title="Listen">🔊</button>
                </div>
                <div class="study-ru text-gray-300 text-base break-words whitespace-pre-wrap"></div>
            </div>

            <div class="flex justify-between mt-4">
                <button class="study-prev-btn bg-[#222222] hover:bg-[#393939] text-white font-bold w-12 h-12 rounded-full transition text-xl flex items-center justify-center" title="Previous phrase">⬅️</button>
                <button class="study-next-btn bg-[#222222] hover:bg-[#393939] text-white font-bold w-12 h-12 rounded-full transition text-xl flex items-center justify-center" title="Next phrase">➡️</button>
            </div>
        </div>
    `;
    document.body.appendChild(modal);

    const numEl = modal.querySelector('.study-number');
    const enEl = modal.querySelector('.study-en');
    const ruEl = modal.querySelector('.study-ru');
    const nextBtn = modal.querySelector('.study-next-btn');
    const prevBtn = modal.querySelector('.study-prev-btn');
    const speakBtn = modal.querySelector('.study-speak-btn');

    function render() {
        if ('speechSynthesis' in window) speechSynthesis.cancel(); // не даём старой озвучке играть поверх новой фразы
        const ph = phrasesList[idx];
        numEl.textContent = `#${idx + 1} / ${phrasesList.length}`;
        enEl.textContent = ph.english;
        ruEl.textContent = ph.russian;

    }

    render();

    speakBtn.addEventListener('click', () => speakPhrase(phrasesList[idx].english));

    nextBtn.addEventListener('click', () => {
        idx = (idx + 1) % phrasesList.length;
        render();
    });

    prevBtn.addEventListener('click', () => {
        idx = (idx - 1 + phrasesList.length) % phrasesList.length;
        render();
    });

    // ===== ЗАКРЫТИЕ =====
    const closeStudyModal = () => {
        if ('speechSynthesis' in window) speechSynthesis.cancel();
        modal.remove();
    };
    modal.addEventListener('click', e => { if (e.target === modal) closeStudyModal(); });
    modal.querySelectorAll('.close-study-modal').forEach(b => b.addEventListener('click', closeStudyModal));
    modal.addEventListener('keydown', function studyEscHandler(e) {
        if (!document.getElementById('studyModal')) {
            modal.removeEventListener('keydown', studyEscHandler);
            return;
        }
        if (e.key === 'Escape') {
            closeStudyModal();
            modal.removeEventListener('keydown', studyEscHandler);
        } else if (e.key === 'ArrowRight') {
            nextBtn.click();
        } else if (e.key === 'ArrowLeft') {
            prevBtn.click();
        }
    });
}

// ===== МОДАЛКА: ПОЛНАЯ ФРАЗА + ПЕРЕВОД =====
// ===== МОДАЛКА: ПОЛНАЯ ФРАЗА + ПЕРЕВОД + РЕДАКТИРОВАНИЕ =====
function showPhraseModal(english, russian, phraseId) {
    const old = document.getElementById('phraseModal');
    if (old) old.remove();

    const modal = document.createElement('div');
    modal.id = 'phraseModal';
    modal.className = 'fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 ';
    modal.innerHTML = `
        <div class="bg-[#111111] rounded-2xl max-w-md w-full p-6 border border-[#303030] shadow-2xl">
            <div class="flex justify-between items-center mb-4">
                <h3 class="text-lg font-bold text-[#e5e5e5]">💬 Phrase</h3>
                <div class="flex items-center gap-2">
                    <button class="edit-phrase-btn text-gray-400 hover:text-white transition text-sm font-bold" title="Correct phrase">✏️ Correction</button>
                    <button class="close-phrase-modal text-gray-400 hover:text-white text-2xl leading-none">&times;</button>
                </div>
            </div>

            <div class="space-y-3">
                <!-- ENGLISH -->
                <div class="bg-[#0a0a0a] rounded-xl p-4 border border-[#303030]">
                    <div class="text-xs text-gray-500 uppercase tracking-wider mb-1">🇬🇧 English</div>
                    <p class="text-white text-base break-words whitespace-pre-wrap phrase-view-en">${esc(english)}</p>
                    <textarea aria-label="English phrase" class="phrase-edit-en hidden w-full bg-[#0a0a0a] border border-[#303030] rounded-lg p-2 text-base text-white mt-1 focus:outline-none" rows="3">${esc(english)}</textarea>
                </div>

                <!-- RUSSIAN -->
                <div class="bg-[#0a0a0a] rounded-xl p-4 border border-[#303030]">
                    <div class="text-xs text-gray-500 uppercase tracking-wider mb-1">🇷🇺 Русский</div>
                    <p class="text-gray-300 text-base break-words whitespace-pre-wrap phrase-view-ru">${esc(russian)}</p>
                    <textarea aria-label="Russian translation" class="phrase-edit-ru hidden w-full bg-[#0a0a0a] border border-[#303030] rounded-lg p-2 text-base text-green-400 mt-1 focus:outline-none" rows="3">${esc(russian)}</textarea>
                </div>
            </div>

            <!-- SAVE BUTTON (скрыта пока не редактируем) -->
            <button class="save-phrase-modal hidden w-full mt-4 btn-primary font-bold py-2 rounded-lg transition">💾 Save</button>

            <!-- CLOSE -->
            <button class="close-phrase-modal w-full mt-2 btn-ghost py-2 rounded-lg">Close</button>
        </div>
    `;
    document.body.appendChild(modal);

    // ===== ЗАКРЫТИЕ =====
    modal.addEventListener('click', e => { if (e.target === modal) modal.remove(); });
    modal.querySelectorAll('.close-phrase-modal').forEach(b => b.addEventListener('click', () => modal.remove()));
    modal.addEventListener('keydown', function esc(e) {
        if (e.key === 'Escape') {
            const m = document.getElementById('phraseModal');
            if (m) m.remove();
            modal.removeEventListener('keydown', esc);
        }
    });

    // ===== РЕДАКТИРОВАНИЕ =====
    const editBtn = modal.querySelector('.edit-phrase-btn');
    const saveBtn = modal.querySelector('.save-phrase-modal');
    const viewEn = modal.querySelector('.phrase-view-en');
    const viewRu = modal.querySelector('.phrase-view-ru');
    const editEn = modal.querySelector('.phrase-edit-en');
    const editRu = modal.querySelector('.phrase-edit-ru');

    editBtn.addEventListener('click', () => {
        // Переключаем режим: показать textarea, скрыть <p>
        viewEn.classList.add('hidden');
        viewRu.classList.add('hidden');
        editEn.classList.remove('hidden');
        editRu.classList.remove('hidden');
        saveBtn.classList.remove('hidden');
        editBtn.classList.add('hidden'); // прячем кнопку Correction
        editEn.focus();
    });

    // ===== СОХРАНЕНИЕ =====
    saveBtn.addEventListener('click', async () => {
        const newEn = editEn.value.trim();
        const newRu = editRu.value.trim();

        if (!newEn || !newRu) {
            showToast('Both fields required', 'warning');
            return;
        }

        if (!phraseId) {
            showToast('Phrase ID not found', 'error');
            return;
        }

        await runDataAction(saveBtn, async () => {
            await updatePhrase(phraseId, { english: newEn, russian: newRu }, { english, russian });
            showToast('Phrase saved', 'success');
            modal.remove();
            loadTodayPhrases();
        });
    });
}

// ===== КОПИРОВАНИЕ =====
async function copyToClipboard(text) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch (err) {
        // Fallback
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        try {
            document.execCommand('copy');
            document.body.removeChild(ta);
            return true;
        } catch (e) {
            document.body.removeChild(ta);
            return false;
        }
    }
}

// ===== TOAST для слов (единый стиль) =====


// ===== LIBRARY: ФРАЗЫ =====
// ===== LIBRARY: ФРАЗЫ (как словари — по датам) =====
const expandedPhraseGroups = new Set();
onLearningRevoked(() => expandedPhraseGroups.clear());

export async function loadLibraryPhrases(force = false) {
    const container = document.getElementById('phrasesList');
    if (!container) return;
    if (container.querySelector('[data-unsaved]')) return;
    const phrases = await loadPanel(container, 'phrases',
        () => readLearningCollection('phrases', { force }), () => loadLibraryPhrases(true));
    if (!phrases) return;

    if (phrases.length === 0) {
        container.innerHTML = '<div class="bg-[#111111] rounded-xl p-8 text-center text-gray-400 border border-[#303030]">📭 Нет фраз</div>';
        return;
    }

    // 📌 Группировка ПО ДАТЕ СОЗДАНИЯ (не по тегам!)
    const byDate = Object.create(null);
    phrases.forEach(ph => {
        const dateKey = ph.createdAt ? ph.createdAt.slice(0, 8) : 'Unknown';
        if (!byDate[dateKey]) byDate[dateKey] = [];
        byDate[dateKey].push(ph);
    });

    // Сортируем даты от новых к старым
    const sortedDates = Object.keys(byDate).sort((a, b) => {
        const parse = s => {
            const [d, m, y] = s.split('.');
            return new Date(`20${y}-${m}-${d}`);
        };
        return parse(b) - parse(a);
    });

    // Labels для тегов
    const sourceLabels = {
        'everyday': '💬 Everyday English',
        'university': '🎓 University & Lectures',
        'discussion': '🗣️ Communication & Discussions',
        'it': '💻 IT & Programming',
        'ai-cyber': '🤖 AI & Cybersecurity',
        'academic': '📚 Academic English'
    };

    const fragment = document.createDocumentFragment();
    for (const key of expandedPhraseGroups) if (!byDate[key]) expandedPhraseGroups.delete(key);

    for (const dateKey of sortedDates) {
        const datePhrases = byDate[dateKey];

        // 📌 Собираем ВСЕ источники этого дня
        const allSources = new Set();
        datePhrases.forEach(p => {
            if (p.sources && p.sources.length) {
                p.sources.forEach(s => allSources.add(s));
            }
        });
        const sourcesDisplay = Array.from(allSources)
            .map(s => sourceLabels[s] || s)
            .join(' ');

        // ===== ОДИН БЛОК НА ДАТУ =====
        const block = document.createElement('div');
        block.className = 'border border-[#303030] rounded-xl overflow-hidden bg-[#1a1a1a] mb-3';

        block.innerHTML = `
            <div class="flex justify-between items-center p-4 bg-[#111111] hover:bg-[#1a1a1a] cursor-pointer transition phrase-block-toggle">
                <div class="flex items-center gap-3 flex-wrap">
                    <span class="font-bold text-lg text-[#e5e5e5]">📅 ${esc(dateKey)}</span>
                    <span class="text-xs bg-[#222222]/30 text-[#e5e5e5] px-2 py-0.5 rounded-full border border-[#303030]/30">${datePhrases.length} phrase${datePhrases.length > 1 ? 's' : ''}</span>
                </div>
                <span class="toggle-icon text-gray-400">▼</span>
            </div>

            <!-- ТЕГИ СВЕРХУ (видны когда раскрыто) -->
            <div class="tags-row hidden px-4 py-2 border-t border-[#303030] bg-[#0a0a0a]">
                ${sourcesDisplay ? `<div class="text-xs text-gray-400 flex flex-wrap gap-2"><b>Tags:</b> <span data-phrase-sources></span></div>` : '<div class="text-xs text-gray-500">📌 No sources</div>'}
            </div>

            <div class="dict-content hidden border-t border-[#303030] p-3">
                <div class="overflow-x-auto">
                    <table class="w-full text-sm">
                        <thead class="bg-[#111111]">
                            <tr>
                                <th class="p-2 text-left text-gray-400">#</th>
                                <th class="p-2 text-left text-gray-400">English</th>
                                <th class="p-2 text-left text-gray-400">Russian</th>
                                <th class="p-2 text-left text-gray-400">Time</th>
                                <th class="p-2 text-left text-gray-400">Actions</th>
                            </tr>
                        </thead>
                        <tbody></tbody>
                    </table>
                </div>
            </div>
        `;

        const sourceSummary = block.querySelector('[data-phrase-sources]');
        if (sourceSummary) sourceSummary.textContent = sourcesDisplay;
        lazyLibraryGroup(block.querySelector('.phrase-block-toggle'), block.querySelector('.dict-content'), () => {
            const tbody = block.querySelector('tbody');

            datePhrases.forEach((ph, i) => {
                const time = ph.createdAt ? ph.createdAt.slice(9) : '—';
                const row = tbody.insertRow();
                row.className = 'border-b border-[#303030] hover:bg-[#111111] transition';
                row.innerHTML = `
                    <td class="p-2 text-xs text-gray-500">${i + 1}</td>
                    <td class="p-2"><input class="edit-phrase w-full p-1 border border-[#303030] rounded text-sm bg-[#111111] text-[#e5e5e5] focus:border-[#737373] transition" data-field="english" value="${esc(ph.english)}"></td>
                    <td class="p-2"><input class="edit-phrase w-full p-1 border border-[#303030] rounded text-sm bg-[#111111] text-gray-300 focus:border-[#737373] transition" data-field="russian" value="${esc(ph.russian)}"></td>
                    <td class="p-2 text-xs text-gray-500">${esc(time)}</td>
                    <td class="p-2 whitespace-nowrap">
                        <button data-id="${esc(ph.id)}" aria-label="Save phrase edits" class="save-phrase-lib-btn text-white hover:text-gray-300 mr-2 transition">💾</button>
                        <button data-id="${esc(ph.id)}" aria-label="Delete phrase" class="delete-phrase-lib-btn text-red-400 hover:text-red-300 transition">🗑</button>
                    </td>
                `;
            });

            const byId = new Map(datePhrases.map(record => [record.id, record]));
            tbody.querySelectorAll('.edit-phrase').forEach(input => {
                const field = input.dataset.field;
                const id = input.closest('tr').querySelector('.save-phrase-lib-btn').dataset.id;
                input.addEventListener('input', () => input.toggleAttribute('data-unsaved', input.value !== (byId.get(id)[field] ?? '')));
            });

            tbody.querySelectorAll('.save-phrase-lib-btn').forEach(button => button.addEventListener('click', async event => {
                event.stopPropagation();
                const record = byId.get(button.dataset.id);
                const inputs = [...button.closest('tr').querySelectorAll('.edit-phrase')];
                const fields = Object.fromEntries(inputs.filter(input => input.hasAttribute('data-unsaved'))
                    .map(input => [input.dataset.field, input.value]));
                if (!Object.keys(fields).length) return;
                await runDataAction(button, async () => {
                    const expected = Object.fromEntries(Object.keys(fields).map(field => [field, record[field]]));
                    await updatePhrase(button.dataset.id, fields, expected);
                    // Keep the cache snapshot and this rendered baseline independent.
                    byId.set(record.id, { ...record, ...fields });
                    inputs.forEach(input => input.dispatchEvent(new Event('input')));
                    showToast('Phrase saved', 'success');
                });
            }));

            tbody.querySelectorAll('.delete-phrase-lib-btn').forEach(button => button.addEventListener('click', async event => {
                event.stopPropagation();
                if (!confirm('🗑️ Delete phrase permanently?')) return;
                await runDataAction(button, async () => {
                    const { id, ...expected } = byId.get(button.dataset.id);
                    await deleteDocsBatch([{ coll: 'phrases', id, expected }]);
                    button.closest('tr').remove();
                    showToast('Phrase deleted', 'success');
                    loadLibraryPhrases();
                });
            }));

        }, { expanded: expandedPhraseGroups.has(dateKey), tags: block.querySelector('.tags-row'), onToggle: open => {
            if (open) expandedPhraseGroups.add(dateKey);
            else expandedPhraseGroups.delete(dateKey);
        } });
        fragment.append(block);
    }
    container.replaceChildren(fragment);
}


onLearningRevoked(() => { selectedPhraseSource = null; });
