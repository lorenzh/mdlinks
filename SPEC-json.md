# mdlinks `--json` (spec)

## Goal and non-goals
Goal: `--json` prints one machine-readable JSON document for CI and editors instead of the human lines; exit codes stay 0/1/2.

Non-goals: new reasons, changed scanning, `--format`, NDJSON, `--quiet`, colour, config or schema files, library-export changes.

## CLI
`node src/mdlinks.mjs [--json] [folder]`, default folder `.`.

- `--json` may stand before or after the folder and may repeat; repeats change nothing.
- Only the exact token `--json` is the flag; `--json=1`, `--JSON`, `-j`, `--`, `-` and anything else starting with `-` are usage errors in both modes. Break: `-docs` scans today, write `./-docs`.
- At most one non-flag argument; two are a usage error even when a path is missing, and `checkFolder` never runs.
- Exit codes ignore `--json`: `0` no issues, `1` issues, `2` usage or I/O error.
- Runs exiting 0 or 1 without `--json` keep today's bytes; usage diagnostics are exempt, the message now `Usage: node src/mdlinks.mjs [--json] [folder]`.

## Output
JSON mode writes one document with a single `process.stdout.write`, no stderr, no summary or issue line. The text is `JSON.stringify(value, null, 2)` plus one `\n`, fixing the bytes: UTF-8, no BOM, LF, non-ASCII literal (`é` is `C3 A9`), only `JSON.stringify` escaping. A failed write (`EPIPE`) gives exit 2, no second document.

Success value, in key order: `version` (always `1`); `root` (absolute path, resolved before the first `await`, also scanned); `files` (from the same `checkFolder` call: `*.md` outside `node_modules` and dot folders); `brokenLinks` (= `issues.length`); `issues`. Issue keys in this order: `file` (relative to root, forward slashes), `line`, `column` (1-based), `destination` (exactly `checkFolder`'s string: unescaped, `<>` removed, query and fragment kept, not percent-decoded), `reason` (`missing-file`, `missing-anchor`, `case-mismatch`). Order: `file` by `<` on UTF-16 code units, then `line`, then `column`; ties keep `checkFolder`'s order, already this order.

**Doc-B** (fixture B):

```json
{
  "version": 1,
  "root": "/tmp/t",
  "files": 3,
  "brokenLinks": 2,
  "issues": [
    {
      "file": "a.md",
      "line": 3,
      "column": 1,
      "destination": "nope.md",
      "reason": "missing-file"
    },
    {
      "file": "docs/start.md",
      "line": 8,
      "column": 12,
      "destination": "guide.md#setup",
      "reason": "missing-anchor"
    }
  ]
}
```

**Doc-C** (fixture C):

```json
{
  "version": 1,
  "root": "/tmp/t",
  "files": 2,
  "brokenLinks": 0,
  "issues": []
}
```

## Library changes
Exports keep their behaviour. `main(argv)` keeps signature and input and serves both modes through `parseArgs`, so `await main(['--json','docs'])` yields the document. New exports:

- `parseArgs(argv) -> { json: boolean, folder: string, usage: boolean }`, pure, no I/O. `folder` is `'.'` when absent. On `usage: true`, `folder` is `'.'` and `json` still records the token, also after a bad one: `parseArgs(['-x','--json'])` → `{json:true,folder:'.',usage:true}`; `parseArgs(['--json=1'])` → `{json:false,folder:'.',usage:true}`.
- `jsonReport({ root, files, issues }) -> string`: `root` absolute, used verbatim; `issues` in report order, never reordered; only the five issue fields, in schema order, extras ignored; trailing `\n` included.
- `jsonError(code, message) -> string`: `code` is `'usage'` or `'io-error'`; returns `JSON.stringify({version:1,error:{code,message}},null,2) + '\n'`.

## Errors
Text mode: a usage error writes exactly `Usage: node src/mdlinks.mjs [--json] [folder]\n` to stderr, an I/O error exactly `error.message + '\n'`; stdout empty, exit 2.

JSON mode (`--json` present, even in an invalid argument list): error document on stdout, stderr empty, exit 2. `code` is `usage` for bad arguments, `io-error` for anything `checkFolder` throws, missing folder included, `message` = `error.message`. **Doc-U**:

```json
{
  "version": 1,
  "error": {
    "code": "usage",
    "message": "Usage: node src/mdlinks.mjs [--json] [folder]"
  }
}
```

## Fixtures
Each a fresh `/tmp/t` (`$T`); `M` = `node <checkout>/src/mdlinks.mjs`.

- **C**: `a.md` = `# Hi\n\n[b](b.md#hi)\n`; `b.md` = `# Hi\n`.
- **B**: `a.md` = `# Title\n\n[missing](nope.md)\n`; `docs/guide.md` = `# Guide\n`; `docs/start.md` lines 1-8 = `# Start`, ``, `Intro one.`, ``, `Intro two.`, ``, `## Usage`, `Start here [guide](guide.md#setup).`.
- **E**: `readme.txt`; `node_modules/a.md` and `.git/x.md` = `[x](gone.md)\n`.
- **O**: `B.md` = `[x](gone.md)\n`; `a.md` = `[x](gone.md)\n`.
- **K**: `a.md` = `[x](Foo.md)\n`; `foo.md` = `# Foo\n`.
- **N**: `café.md` (NFC) = `[x](<say "hi".md>)\n\n[y](a%20b.md)\n`.
- **D**: `-name/a.md` = `[x](gone.md)\n`.

## Acceptance criteria
One command each; check exit code and both streams. `∅` = empty; issues read `file:line:column destination reason`.

1. C, `M --json $T` → 0, Doc-C, ∅.
2. B, `M --json $T` → 1, Doc-B, ∅.
3. B, `M $T --json` → 1, Doc-B, ∅.
4. B, `M --json --json $T` → 1, Doc-B, ∅.
5. E, `M --json $T` → 0, Doc-C with `"files": 0`, ∅.
6. C, `M --json` in `$T` → 0, Doc-C, ∅.
7. O, `M --json $T` → 1, `files` 2, `B.md:1:1 gone.md missing-file` before `a.md:1:1 gone.md missing-file`, ∅.
8. K, `M --json $T` → 1, `files` 2, `a.md:1:1 Foo.md case-mismatch`, ∅.
9. N, `M --json $T` → 1, `files` 1, `café.md:1:1 say "hi".md missing-file`, `café.md:3:1 a%20b.md missing-file`, ∅.
10. C, `M --json -x $T` → 2, Doc-U, ∅.
11. C, `M -x --json $T` → 2, Doc-U, ∅.
12. C, `M --json /tmp/no-such $T` → 2, Doc-U, not `io-error`, ∅.
13. `M --json /tmp/no-such` → 2, Doc-U with `"code": "io-error"`, non-empty `message`, no other key, ∅.
14. C, `M --json=1 $T` → 2, stdout ∅, stderr the usage line plus `\n`.
15. B, `M $T` → 1, stdout `2 broken links in 3 files\n`, stderr `a.md:3:1 missing-file "nope.md"\ndocs/start.md:8:12 missing-anchor "guide.md#setup"\n`.
16. `M /tmp/no-such` → 2, stdout ∅, stderr one non-empty line, `error.message + '\n'`.
17. D, `M --json ./-name` in `$T` → 1, `a.md:1:1 gone.md missing-file`, `root` = `path.resolve('./-name')`, ∅.
18. `node --test test/mdlinks.test.mjs` passes units for the three `parseArgs` values, `jsonReport` of Doc-B's value (one issue with an extra property) and of Doc-C's, and `jsonError('io-error','disk')`.

## Out of scope
Streaming, a stderr summary in JSON mode, warnings, timing or `package.json` metadata, any `version` but `1`.

## Review decisions
- impl 1, dash folders: adopted, `./-docs` documented.
- impl 2, usage message: adopted, compatibility covers exits 0 and 1.
- impl 3, destination: adopted, no parser change implied.
- impl 4, `main`: adopted, both modes via `parseArgs`.
- impl 5, `root` race: adopted, resolved before awaiting.
- impl 6, serializers: adopted, inputs and fields pinned.
- impl 7, `files`: adopted, one call counts.
- impl 8, write failure: adopted, exit 2, nothing appended.
- test 1, text streams: adopted, newlines pinned, criteria 14-16.
- test 2, fixtures: adopted, B yields Doc-B exactly.
- test 3, flag grammar: adopted, usage beats I/O.
- test 4, one command each: adopted, streams named.
- test 5, issue order: changed: `checkFolder` already sorts this way, so the report must not re-sort; criterion 7 checks it, `case-mismatch` added.
- test 6, error document: adopted, bytes fixed, criteria 13, 18.
- test 7, empty tree: adopted, fixture E pins `files: 0`.
- test 8, unicode and quotes: changed: `[x](say "hi".md)` is no link (destination stops at whitespace, then the title tail fails), so fixture N uses the angle form; rest adopted.
