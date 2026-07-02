# LeetComplete

C++ autocomplete for the LeetCode code editor, as a Chrome extension.

LeetCode's built-in intellisense is limited (and mostly paywalled). This extension
parses your code with tree-sitter and feeds real suggestions into the Monaco editor:
STL container methods, your own variables and functions, struct/class fields, and
common snippets.

## Install

1. Clone this repo.
2. Open `chrome://extensions`, enable Developer mode.
3. Click "Load unpacked" and select the repo folder.
4. Open any problem on leetcode.com and pick C++ as the language.

## What it does

- `v.` / `ptr->` — methods for STL types (`vector`, `map`, `set`, `string`, `priority_queue`, ...)
- `node->` — fields of your own structs/classes (`TreeNode`, `ListNode`, ...)
- `std::` — common std functions and types
- Bare identifiers — your variables, functions, type names, keywords, and snippets
  (`fore` expands to an index for-loop, etc.)

A toggle button sits next to the language selector in the editor toolbar.
Click it to switch autocomplete on or off; the setting persists.

The floating button in the bottom-right corner picks the suggestion mode:
semantic only, prefix-trie only, or both.

## How it works

```
content.js            loads tree-sitter.js + inject.js into the page
inject.js             waits for Monaco, registers everything
parser/               source code -> AST (tree-sitter C++ grammar, WASM)
semantic/             AST -> ProgramState (variables, functions, structs)
completion/           ProgramState + cursor context -> suggestions
monaco/provider.js    Monaco integration, parse pipeline, caching
ui/panel.js           toggle button + settings panel
```

Each layer only talks to the next one: the completion engine never sees the AST,
Monaco code never sees C++ semantics. The parse is incremental and runs on a
debounce, with a synchronous re-parse at completion time if the buffer changed.

## Limitations

No real type inference — `auto`, iterator chains like `mp.begin()->first`, and
templates beyond simple nesting won't resolve. It's a fast heuristic engine,
not a language server.
