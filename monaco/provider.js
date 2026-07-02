// provider.js
// Responsibility: Monaco integration layer.
//
// Rules:
//  - Converts Monaco events into calls to the internal pipeline.
//  - Converts internal suggestions into Monaco completion items.
//  - Never knows about C++, Tree-sitter, or AST internals.
//  - Owns the debounce + parse→analyze→cache pipeline.

import { initParser, parseSource } from '../parser/parser.js';
import { analyzeSemantics } from '../semantic/analyzer.js';
import { analyzeCursor } from '../completion/cursor_analyzer.js';
import { getSuggestions } from '../completion/engine.js';
import { debounce } from '../utils/debounce.js';
import { settings } from '../completion/settings.js';
import { globalTrie } from '../completion/trie.js';

// ---------------------------------------------------------------------------
// Internal state — one ProgramState per active model
// ---------------------------------------------------------------------------

/** @type {Map<string, ProgramState>}  model URI → ProgramState */
const _stateByModel = new Map();

/** @type {Map<string, Function>}  model URI → debounced updater */
const _updaterByModel = new Map();

/** @type {Map<string, number>}  model URI → version id of the last parse */
const _versionByModel = new Map();

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * Called once from inject.js when window.monaco is available.
 * @param {monaco} monaco
 */
export async function registerCompletionProvider(monaco) {
    // Boot the parser (loads Tree-sitter WASM if available, else uses mock)
    await initParser();

    console.log('LeetComplete: C++ Autocomplete active.');

    // Register the completion provider for C++
    monaco.languages.registerCompletionItemProvider('cpp', {
        triggerCharacters: ['.', '>', ':'],

        provideCompletionItems(model, position) {
            if (!settings.enabled) return { suggestions: [] };

            const textBeforeCursor = model.getLineContent(position.lineNumber)
                .substring(0, position.column - 1);

            const cursorCtx = analyzeCursor(textBeforeCursor);

            // The debounced parse may not have run yet for the latest edits
            // (e.g. `TreeNode* node = root;` then immediately `node->`).
            // Tree-sitter re-parses incrementally in well under a millisecond
            // for editor-sized files, so parse synchronously when stale.
            const uri = model.uri.toString();
            if (_versionByModel.get(uri) !== model.getVersionId()) {
                _runPipeline(uri, model.getValue());
                _versionByModel.set(uri, model.getVersionId());
            }
            const programState = _stateByModel.get(uri);

            // Replace exactly the prefix typed after the last operator/word
            // boundary, so Monaco keeps filtering as the user continues typing
            // and the accepted item overwrites the partial word.
            const range = new monaco.Range(
                position.lineNumber,
                position.column - cursorCtx.memberPrefix.length,
                position.lineNumber,
                position.column
            );

            let suggestions = [];

            // 1. Semantic Suggestions
            if (settings.mode === 'semantic' || settings.mode === 'both') {
                suggestions = getSuggestions(programState, cursorCtx).map(s => _toMonacoItem(s, monaco, range));
            }

            // 2. Trie / Prefix Suggestions
            if (settings.mode === 'trie' || settings.mode === 'both') {
                // Bare identifiers (keywords/snippets/STL names), and `std::`
                // scope access — both draw from the trie's seeded STL entries.
                const isStdScope = cursorCtx.expressionType === 'scope' && cursorCtx.object === 'std';
                if (cursorCtx.expressionType === 'identifier' || isStdScope) {
                    const trieResults = globalTrie.search(cursorCtx.memberPrefix);
                    const trieSuggestions = trieResults.map(t => _toMonacoItem(t, monaco, range));
                    suggestions = [...suggestions, ...trieSuggestions];
                }
            }

            // Dedupe by label+kind (semantic + trie can overlap, e.g. STL names)
            const seen = new Set();
            suggestions = suggestions.filter(s => {
                const key = s.label + '|' + s.kind;
                if (seen.has(key)) return false;
                seen.add(key);
                return true;
            });

            return { suggestions };
        }
    });

    // Wire up all existing + future models
    _attachToAllModels(monaco);
    monaco.editor.onDidCreateModel(model => {
        _attachModel(monaco, model);
    });

    // CRITICAL: LeetCode disables quick suggestions for free users — and it
    // re-applies its own editor options asynchronously AFTER editor creation,
    // clobbering a one-shot updateOptions. So we watch each editor's
    // configuration and re-force the options whenever they flip back off.
    const forceEnableSuggestions = (editor) => {
        const apply = () => {
            if (!settings.enabled) return;
            const qs = editor.getOption(monaco.editor.EditorOption.quickSuggestions);
            const st = editor.getOption(monaco.editor.EditorOption.suggestOnTriggerCharacters);
            const qsOff = !qs || qs === 'off' || qs.other === 'off' || qs.other === false;
            if (qsOff || !st) {
                editor.updateOptions({
                    suggestOnTriggerCharacters: true,
                    quickSuggestions: true,
                });
            }
        };
        apply();
        // Re-check on every config change (our own updateOptions also fires
        // this, but `apply` is a no-op once the options are already on).
        editor.onDidChangeConfiguration(apply);
        settings.onEnabledChange(on => { if (on) apply(); });
    };

    monaco.editor.getEditors().forEach(forceEnableSuggestions);
    monaco.editor.onDidCreateEditor(forceEnableSuggestions);
}

// ---------------------------------------------------------------------------
// Model attachment
// ---------------------------------------------------------------------------

function _attachToAllModels(monaco) {
    const models = monaco.editor.getModels();
    models.forEach(model => {
        _attachModel(monaco, model);
    });
}

function _attachModel(monaco, model) {
    const lang = model.getLanguageId();
    if (lang !== 'cpp') return;

    const uri = model.uri.toString();

    // Create a debounced updater for this specific model
    const debouncedUpdate = debounce(() => {
        _runPipeline(uri, model.getValue());
        _versionByModel.set(uri, model.getVersionId());
    }, 300);

    _updaterByModel.set(uri, debouncedUpdate);

    // Listen for content changes
    model.onDidChangeContent(() => {
        debouncedUpdate();
    });

    // Parse the initial content immediately (no debounce on first load)
    _runPipeline(uri, model.getValue());
    _versionByModel.set(uri, model.getVersionId());
}

// ---------------------------------------------------------------------------
// Parse → Analyze → Cache pipeline
// ---------------------------------------------------------------------------

function _runPipeline(modelUri, sourceCode) {
    try {
        // Stage 1: Source → AST  (parser knows nothing about Monaco)
        const ast = parseSource(sourceCode);

        // Stage 2: AST → ProgramState  (analyzer knows nothing about Monaco)
        const programState = analyzeSemantics(ast);

        // Stage 3: Cache the result
        _stateByModel.set(modelUri, programState);
    } catch (err) {
        console.error('LeetComplete: Pipeline error', err);
    }
}

// ---------------------------------------------------------------------------
// Monaco item conversion
// ---------------------------------------------------------------------------

const _kindMap = {
    Method: 'Method',
    Function: 'Function',
    Variable: 'Variable',
    Field: 'Field',
    Class: 'Class',
    Keyword: 'Keyword',
    Snippet: 'Snippet',
};

function _toMonacoItem(suggestion, monaco, range) {
    const kindKey = _kindMap[suggestion.kind] || 'Text';
    const isSnippet = suggestion.kind === 'Snippet' || (suggestion.insertText || '').includes('${');

    return {
        label: suggestion.label,
        kind: monaco.languages.CompletionItemKind[kindKey] ??
            monaco.languages.CompletionItemKind.Text,
        detail: suggestion.detail || '',
        documentation: suggestion.documentation || '',
        insertText: suggestion.insertText || suggestion.label,
        insertTextRules: isSnippet ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : monaco.languages.CompletionItemInsertTextRule.None,
        sortText: suggestion.sortText || suggestion.label,
        filterText: suggestion.label,
        range,
    };
}
