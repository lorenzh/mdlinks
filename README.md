# mdlinks

mdlinks finds broken local links and heading anchors in Markdown files.

## Example

Save this line as `/tmp/mdlinks-demo/example.md` in a new folder.

```markdown
[Guide](guide.md)
```

Run mdlinks from the checkout.

```sh
node src/mdlinks.mjs /tmp/mdlinks-demo
```

```text
example.md:1:1 missing-file "guide.md"
1 broken links in 1 files
```

Add `--json` for JSON output. The `root` field shows the absolute path of the folder you scanned.

```sh
node src/mdlinks.mjs --json /tmp/mdlinks-demo
```

```json
{
  "version": 1,
  "root": "/tmp/mdlinks-demo",
  "files": 1,
  "brokenLinks": 1,
  "issues": [
    {
      "file": "example.md",
      "line": 1,
      "column": 1,
      "destination": "guide.md",
      "reason": "missing-file"
    }
  ]
}
```

## Requirements

Use Node.js 22. mdlinks has no dependencies or npm package. Clone the repo and run the script.

```sh
git clone https://github.com/lorenzh/mdlinks.git
cd mdlinks
node src/mdlinks.mjs
```

## Usage

Pass one folder to scan it. With no folder argument, mdlinks scans the current directory. For a folder name that starts with a dash, prefix it with `./`.

Text mode writes each broken link to stderr and the summary to stdout. Pass `--json` before or after the folder to write one JSON report or error to stdout. mdlinks rejects other flags and extra folder arguments.

| Exit code | Meaning |
| --- | --- |
| `0` | No broken links |
| `1` | Broken links found |
| `2` | Invalid arguments or an I/O error, including a failed JSON write |

## What it checks

mdlinks scans `.md` files in the chosen folder and its subfolders. It skips `node_modules` and folders whose names start with a dot.

It checks local file and directory targets in inline links, image links and reference links. It can detect path case mismatches. It checks heading anchors in Markdown files, including links within the same file. It skips external URLs and fragments on non-Markdown files. It normally skips links in code.

On `master`, mdlinks matched a reference Markdown parser on 45 of 50 documents. Two known gaps remain.

- If a blockquote ends a fenced code block inside a list item, mdlinks can miss links in the quote.
- If a fence opens after two container markers on one line, mdlinks can report links inside the code. A compact nested list or a list inside a quote can trigger this.

## How it was built

Several coding agents built this demo as a test project. The demo comes without a maintenance commitment. One agent coordinated the work through [Taube](https://github.com/lorenzh/taube).

The [journal](docs/journal.md) records the work and what went wrong. The [original contract](docs/contract.md) covers the first version. The [reviewed JSON spec](SPEC-json.md) covers `--json`.

The [fix8-codex](https://github.com/lorenzh/mdlinks/tree/fix8-codex) and [fix8-grok](https://github.com/lorenzh/mdlinks/tree/fix8-grok) branches hold competing fixes for the same parser bug. The repo keeps both branches unmerged for comparison. The `master` branch took [revert-finding6](https://github.com/lorenzh/mdlinks/tree/revert-finding6).

## Contributing

Run the tests from the checkout.

```sh
npm test
```

Issues and small pull requests are welcome. Include the Markdown input that reproduces the problem in your bug report.

## License

[MIT](LICENSE)
