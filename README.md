# mdlinks

Finds broken relative links and heading anchors in Markdown files. Node 22, no dependencies.

```sh
node src/mdlinks.mjs [--json] [folder]
npm test
```

This is a test project: it was built by several coding agents that one main agent coordinated through [Taube](https://github.com/lorenzh/taube). `docs/journal.md` records every step, who did what, and what went wrong.

- `docs/contract.md`: the short contract the first version was built from.
- `SPEC-json.md`: the reviewed spec for `--json`.
- Branches `fix8-codex` and `fix8-grok`: two competing fixes for the same parser bug.

Known gap on `master`: an unclosed code fence in a list item hides the rest of the file (the test "finding 8" fails).
