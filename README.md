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

Known gaps on `master` (found by a check of 50 documents against a reference Markdown parser, 45 match):
- A blockquote that ends a fenced block inside a list item: links in the quote are missed.
- A fenced block opened on a line with two container markers (compact nested list or list in a quote): links inside the code are reported.

The branches `fix8-codex` and `fix8-grok` are kept for comparison; neither was merged. `revert-finding6` is what `master` took.
