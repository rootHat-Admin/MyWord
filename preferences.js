export const SETTINGS_KEY = 'myword:settings:v1';

const defaults = Object.freeze({
    speechRate: 0.6,
    voiceURI: '',
    cardsPerSession: 30,
    direction: 'mixed',
    fontSize: 'medium'
});

function validate(value) {
    const { speechRate, voiceURI, cardsPerSession, direction, fontSize } = value ?? {};
    return Object.freeze({
        speechRate: Number.isFinite(speechRate) && speechRate >= 0.5 && speechRate <= 1.5
            ? Math.round(speechRate * 10) / 10 : defaults.speechRate,
        voiceURI: typeof voiceURI === 'string' && voiceURI.length <= 2048 ? voiceURI : defaults.voiceURI,
        cardsPerSession: [10, 20, 30].includes(cardsPerSession) ? cardsPerSession : defaults.cardsPerSession,
        direction: ['mixed', 'en-ru', 'ru-en'].includes(direction) ? direction : defaults.direction,
        fontSize: ['small', 'medium', 'large'].includes(fontSize) ? fontSize : defaults.fontSize
    });
}

function load() {
    try {
        return validate(JSON.parse(localStorage.getItem(SETTINGS_KEY)));
    } catch {
        return defaults;
    }
}

let preferences = load();

export function getPreferences() {
    return preferences;
}

export function savePreferences(changes) {
    preferences = validate({ ...preferences, ...changes });
    try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(preferences));
        return true;
    } catch {
        return false;
    }
}

export function resetPreferences() {
    preferences = defaults;
    try {
        localStorage.removeItem(SETTINGS_KEY);
        return true;
    } catch {
        return false;
    }
}
