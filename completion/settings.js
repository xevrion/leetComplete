// settings.js
// Shared singleton for user-controlled completion settings.
// Persisted to localStorage so preferences survive page refreshes.

const STORAGE_KEY = 'leetcomplete_mode';
const ENABLED_KEY = 'leetcomplete_enabled';

// Valid modes:
//  'semantic' — only trigger-character suggestions (., ->, ::)
//  'trie'     — only prefix/keystroke trie suggestions
//  'both'     — both systems active simultaneously
const VALID_MODES = new Set(['semantic', 'trie', 'both']);

function _readMode() {
    try {
        const v = localStorage.getItem(STORAGE_KEY);
        return VALID_MODES.has(v) ? v : 'both';
    } catch {
        return 'both';
    }
}

function _writeMode(mode) {
    try { localStorage.setItem(STORAGE_KEY, mode); } catch { /* quota */ }
}

function _readEnabled() {
    try {
        return localStorage.getItem(ENABLED_KEY) !== 'false'; // default: on
    } catch {
        return true;
    }
}

function _writeEnabled(on) {
    try { localStorage.setItem(ENABLED_KEY, String(on)); } catch { /* quota */ }
}

let _mode = _readMode();
let _enabled = _readEnabled();

const _listeners = new Set();
const _enabledListeners = new Set();

export const settings = {
    get mode() { return _mode; },

    set mode(v) {
        if (!VALID_MODES.has(v)) return;
        _mode = v;
        _writeMode(v);
        _listeners.forEach(fn => fn(v));
    },

    /** Master on/off switch for all completions. */
    get enabled() { return _enabled; },

    set enabled(v) {
        _enabled = !!v;
        _writeEnabled(_enabled);
        _enabledListeners.forEach(fn => fn(_enabled));
    },

    /** Subscribe to mode changes. Returns an unsubscribe function. */
    onChange(fn) {
        _listeners.add(fn);
        return () => _listeners.delete(fn);
    },

    /** Subscribe to enabled/disabled changes. Returns an unsubscribe function. */
    onEnabledChange(fn) {
        _enabledListeners.add(fn);
        return () => _enabledListeners.delete(fn);
    },
};
