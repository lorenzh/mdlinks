// Compares the JavaScript and the Rust version on one or more folders.
// For each folder it first checks that both print the same bytes and exit
// with the same code, then measures:
//   - wall-clock time of the whole command (process start included)
//   - peak memory of the process (Linux)
//   - parser throughput in one process, without start-up and file system
//
//   cargo build --release --examples --manifest-path rust/Cargo.toml
//   node bench/bench.mjs [--runs=20] <folder>...
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const release = path.join(here, '../rust/target/release');
const versions = {
  js: [process.execPath, path.join(here, '../src/mdlinks.mjs')],
  rust: [path.join(release, 'mdlinks')],
};
const parsers = {
  js: [process.execPath, path.join(here, 'parse-bench.mjs')],
  rust: [path.join(release, 'examples/parse_bench')],
};

const args = process.argv.slice(2);
const runs = Number(args.find(arg => arg.startsWith('--runs='))?.slice(7) ?? 20);
const folders = args.filter(arg => !arg.startsWith('--'));
if (!folders.length) {
  console.error('Usage: node bench/bench.mjs [--runs=20] <folder>...');
  process.exit(2);
}

function capture(command, extra) {
  const result = spawnSync(command[0], [...command.slice(1), ...extra], { maxBuffer: 1 << 30 });
  if (result.error) throw result.error;
  return result;
}

function time(command, extra) {
  const samples = [];
  for (let index = -2; index < runs; index++) {
    const start = process.hrtime.bigint();
    const result = spawnSync(command[0], [...command.slice(1), ...extra], { stdio: 'ignore' });
    const elapsed = Number(process.hrtime.bigint() - start) / 1e6;
    if (result.error) throw result.error;
    if (index >= 0) samples.push(elapsed); // the first two runs warm the file cache
  }
  samples.sort((a, b) => a - b);
  const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length;
  const deviation = Math.sqrt(samples.reduce((sum, value) => sum + (value - mean) ** 2, 0) / samples.length);
  return { mean, deviation, min: samples[0], median: samples[samples.length >> 1] };
}

function peakMemory(command, extra) {
  const result = spawnSync(path.join(release, 'examples/peak_rss'), [...command, ...extra], { encoding: 'utf8' });
  return Number(result.stdout) / 1024; // KiB to MiB
}

const ms = value => (value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2));
const rows = [];
for (const folder of folders) {
  const row = { folder: path.basename(path.resolve(folder)) };
  for (const mode of [[], ['--json']]) {
    const js = capture(versions.js, [...mode, folder]);
    const rust = capture(versions.rust, [...mode, folder]);
    if (js.status !== rust.status || !js.stdout.equals(rust.stdout) || !js.stderr.equals(rust.stderr)) {
      console.error(`${folder} ${mode.join('')}: the two versions print different results`);
      process.exit(1);
    }
    if (!mode.length) row.summary = js.stdout.toString().trim();
  }
  for (const [name, command] of Object.entries(versions)) {
    row[name] = { ...time(command, [folder]), memory: peakMemory(command, [folder]) };
  }
  for (const [name, command] of Object.entries(parsers)) {
    const [, bytes, passes, seconds] = capture(command, [folder, '3']).stdout.toString().split(' ').map(Number);
    row[name].throughput = bytes * passes / seconds / 1e6;
  }
  rows.push(row);
  console.error(`measured ${row.folder}: ${row.summary}`);
}

console.log(`Node ${process.version}, ${runs} runs per command after 2 warm-up runs. Outputs are byte-identical.\n`);
console.log('| Folder | Result | JS time | Rust time | Speed-up | JS memory | Rust memory | JS parser | Rust parser |');
console.log('|---|---|---:|---:|---:|---:|---:|---:|---:|');
for (const { folder, summary, js, rust } of rows) {
  const memory = value => `${value.toFixed(0)} MB`;
  console.log(`| ${folder} | ${summary} | ${ms(js.mean)} ± ${ms(js.deviation)} ms | ${ms(rust.mean)} ± ${ms(rust.deviation)} ms | ` +
    `${(js.mean / rust.mean).toFixed(0)}× | ${memory(js.memory)} | ${memory(rust.memory)} | ` +
    `${js.throughput.toFixed(0)} MB/s | ${rust.throughput.toFixed(0)} MB/s |`);
}
