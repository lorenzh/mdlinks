// JavaScript side of rust/examples/parse_bench.rs: same input, same output line.
import fs from 'node:fs';
import path from 'node:path';

import { parseMarkdown } from '../src/mdlinks.mjs';

const folder = process.argv[2];
const seconds = Number(process.argv[3] ?? 3);
const texts = [];
(function collect(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collect(full);
    else if (entry.name.endsWith('.md')) texts.push(fs.readFileSync(full, 'utf8'));
  }
})(folder);
const bytes = texts.reduce((sum, text) => sum + Buffer.byteLength(text), 0);

function pass() {
  let links = 0;
  for (const text of texts) links += parseMarkdown(text).links.length;
  return links;
}
// Warm-up, so that the measured passes run optimized code.
for (let index = 0; index < 3; index++) pass();
const start = performance.now();
let passes = 0;
let links = 0;
while (performance.now() - start < seconds * 1000) {
  links = pass();
  passes++;
}
console.log(`${texts.length} ${bytes} ${passes} ${(performance.now() - start) / 1000} ${links}`);
