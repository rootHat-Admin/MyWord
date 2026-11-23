import { getPreferences, savePreferences, resetPreferences } from './preferences.js';
import { englishVoices, speechAvailable, speakPhrase } from './phrases.js';

export const APP_VERSION = '3.8.5';

const release = {
    date: '2026-11-23',
    title: 'Settings & Personalization',
    changes: [
        'Choose an English voice, set the pronunciation speed and hear a preview.',
        'Set a vocabulary session size and translation direction. Choose a text size for the app.',
        'Continues the Monochrome Dark redesign with its responsive layout, word pronunciation and updated analytics.'
    ]
};

const rate = document.getElementById('settingsSpeechRate');
const rateLabel = document.getElementById('settingsSpeechRateValue');
const voice = document.getElementById('settingsVoice');
const preview = document.getElementById('settingsPreviewVoice');
const voiceStatus = document.getElementById('settingsVoiceStatus');
const sessionSize = document.getElementById('settingsSessionSize');
const direction = document.getElementById('settingsDirection');
const font = document.getElementById('settingsFontSize');
const status = document.getElementById('settingsStatus');
let statusTimer;

function announce(message) {
    clearTimeout(statusTimer);
    status.textContent = message;
    statusTimer = setTimeout(() => { status.textContent = ''; }, 5500);
}

function syncVoices() {
    const available = speechAvailable();
    const voices = available ? englishVoices() : [];
    const selected = getPreferences().voiceURI;
    voice.replaceChildren(new Option('Automatic English voice', ''));
    for (const item of voices) {
        voice.add(new Option(`${item.name} (${item.lang})`, item.voiceURI));
    }
    voice.value = voices.some(item => item.voiceURI === selected) ? selected : '';
    voice.disabled = voices.length === 0;
    rate.disabled = !available;
    preview.disabled = !available;
    if (!available) voiceStatus.textContent = 'Speech synthesis is unavailable in this browser.';
    else if (selected && voice.value !== selected) {
        voiceStatus.textContent = 'Your saved voice is currently unavailable. Pronunciation uses an automatic voice until it returns.';
    } else if (!voices.length) {
        voiceStatus.textContent = 'No selectable English voices are available yet. Preview uses the browser’s English speech setting.';
    } else voiceStatus.textContent = '';
}

function syncRateLabel() {
    const displayedRate = Number(rate.value).toFixed(1);
    rateLabel.value = `${displayedRate}×`;
    rate.setAttribute('aria-valuetext', `${displayedRate} times normal speed`);
}

function syncSettings() {
    const settings = getPreferences();
    document.documentElement.dataset.fontSize = settings.fontSize;
    rate.value = settings.speechRate;
    syncRateLabel();
    sessionSize.value = settings.cardsPerSession;
    direction.value = settings.direction;
    font.value = settings.fontSize;
    syncVoices();
}

function update(changes) {
    const saved = savePreferences(changes);
    syncSettings();
    announce(saved ? 'Preferences saved on this device.' : 'Preferences applied for this page. Local storage is unavailable.');
}

rate.addEventListener('input', syncRateLabel);
rate.addEventListener('change', () => update({ speechRate: Number(rate.value) }));
voice.addEventListener('change', () => update({ voiceURI: voice.value }));
sessionSize.addEventListener('change', () => update({ cardsPerSession: Number(sessionSize.value) }));
direction.addEventListener('change', () => update({ direction: direction.value }));
font.addEventListener('change', () => update({ fontSize: font.value }));
preview.addEventListener('click', () => {
    syncVoices();
    speakPhrase('Hello! This is a preview of your myWord pronunciation settings.');
});
document.getElementById('settingsReset').addEventListener('click', () => {
    const saved = resetPreferences();
    syncSettings();
    announce(saved ? 'Preferences reset to defaults.' : 'Defaults applied for this page. Local storage is unavailable.');
});
window.speechSynthesis?.addEventListener('voiceschanged', syncVoices);
window.addEventListener('pageshow', syncVoices);
syncSettings();

document.querySelectorAll('[data-app-version]').forEach(element => { element.textContent = `v${APP_VERSION}`; });
document.getElementById('releaseTitle').textContent = release.title;
const releaseDate = document.getElementById('releaseDate');
releaseDate.dateTime = release.date;
releaseDate.textContent = new Intl.DateTimeFormat('en', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(release.date));
const releaseChanges = document.getElementById('releaseChanges');
for (const change of release.changes) {
    const item = document.createElement('li');
    item.textContent = change;
    releaseChanges.appendChild(item);
}
