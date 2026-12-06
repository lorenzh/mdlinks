# mdlinks

Finds broken relative links and heading anchors in Markdown files. Two versions with the same output:

- JavaScript (`src/mdlinks.mjs`): Node 22, no dependencies.
- Rust (`rust/`): a port of the JavaScript version, 11 to 15 times faster and 7 to 20 times lighter on memory. Numbers and method: `docs/benchmark.md`.

```sh
node src/mdlinks.mjs [--json] [folder]
npm test

cargo build --release --manifest-path rust/Cargo.toml
rust/target/release/mdlinks [--json] [folder]
cargo test --manifest-path rust/Cargo.toml
```

This is a test project: it was built by several coding agents that one main agent coordinated through [Taube](https://github.com/lorenzh/taube). `docs/journal.md` records every step, who did what, and what went wrong.

- `docs/contract.md`: the short contract the first version was built from.
- `SPEC-json.md`: the reviewed spec for `--json`.
- Branches `fix8-codex` and `fix8-grok`: two competing fixes for the same parser bug.

Known gaps on `master`, in both versions (found by a check of 50 documents against a reference Markdown parser, 45 match):
- A blockquote that ends a fenced block inside a list item: links in the quote are missed.
- A fenced block opened on a line with two container markers (compact nested list or list in a quote): links inside the code are reported.

The branches `fix8-codex` and `fix8-grok` are kept for comparison; neither was merged. `revert-finding6` is what `master` took.
