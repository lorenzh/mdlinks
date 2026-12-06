# JavaScript and Rust: performance

`rust/` holds a Rust port of `src/mdlinks.mjs`. Both versions print the same bytes and exit with the same code, so the numbers below compare the same work.

## Result

| Folder | Result | JS time | Rust time | Speed-up | JS memory | Rust memory | JS parser | Rust parser |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| corpus-10 | 8 broken links in 10 files | 59.8 ± 8.90 ms | 3.92 ± 1.63 ms | 15× | 45 MB | 2 MB | 31 MB/s | 184 MB/s |
| npm-docs | 731 broken links in 160 files | 219 ± 16.5 ms | 17.2 ± 3.28 ms | 13× | 64 MB | 3 MB | 28 MB/s | 131 MB/s |
| corpus-1000 | 1090 broken links in 1000 files | 1373 ± 76.0 ms | 92.9 ± 12.9 ms | 15× | 99 MB | 6 MB | 37 MB/s | 161 MB/s |
| corpus-10000 | 11052 broken links in 10000 files | 12826 ± 372 ms | 1155 ± 161 ms | 11× | 259 MB | 39 MB | 33 MB/s | 163 MB/s |

- **Time** is the wall-clock time of the whole command, process start included: mean ± standard deviation of 20 runs after 2 warm-up runs, output discarded.
- **Memory** is the peak resident memory of the process.
- **Parser** is the throughput of `parseMarkdown` alone, in one process, with the files already in memory and the JavaScript engine warmed up.

What the numbers say:

- The Rust version is 11 to 15 times faster end to end and uses 7 to 20 times less memory.
- The parser alone is 4 to 6 times faster. The rest of the gap is not parsing: Node needs about 45 ms to start, and the JavaScript version awaits one `stat` call per link, each a round trip through Node's thread pool. On the 10,000-file tree, parsing accounts for about 1.5 s of the 12.8 s.
- Both versions run on one thread. Neither was tuned for this comparison; the Rust code follows the JavaScript code function by function.

Measured on a 4-core Intel Xeon at 2.1 GHz, Linux, Node 22.23.5, rustc 1.97.0 (`--release` with LTO). The standard deviation shows the noise of a shared machine: read the speed-up as "about 10 to 15 times", not as an exact figure.

## Folders

- `corpus-N`: synthetic documentation trees from `bench/corpus.mjs`, N files of about 5 kB each with headings, lists, tables, code blocks, quotes, inline and reference links. About 3 % of the links are broken.
- `npm-docs`: the 160 Markdown files that ship with npm (its docs and the READMEs of its dependencies), copied out of `node_modules`. Real files, 1.7 MB.

## Same behaviour

- `cargo test` runs a port of all 51 JavaScript tests plus 4 new ones: 55 pass.
- `bench/compare.mjs` generates random documents from the fragments the parser treats specially and compares links, lines, columns and anchors of both parsers: 0 differences in 250,000 documents (about 537,000 links and 264,000 anchors).
- `bench/bench.mjs` refuses to measure a folder unless both versions print identical stdout and stderr and exit with the same code, in text mode and with `--json`.

Known differences:

- The usage message names the binary: `Usage: mdlinks [--json] [folder]`.
- The Rust version handles POSIX paths only; Windows is not supported.
- Heading slugs use the letter classes of Unicode 18 (Node 22: Unicode 17). They differ only for characters added in between.
- Messages for I/O errors other than the common ones (`ENOENT`, `ENOTDIR`, `EACCES`, `EISDIR`, `EPERM`, `EIO`, `EMFILE`) are worded by Rust, not by Node.
- One dependency, `unicode-properties`, for the Unicode letter, mark and number classes that the standard library lacks.

## Reproduce

```sh
cargo build --release --examples --manifest-path rust/Cargo.toml
cargo test --manifest-path rust/Cargo.toml
node bench/compare.mjs 50000 1
node bench/corpus.mjs /tmp/corpus-1000 1000
node bench/bench.mjs /tmp/corpus-1000
```
