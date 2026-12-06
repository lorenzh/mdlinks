// Checks that the Rust parser and the JavaScript parser agree.
// Generates random Markdown documents from fragments that the parser treats
// specially, parses each with both, and prints every difference.
//
//   cargo build --release --examples --manifest-path rust/Cargo.toml
//   node bench/compare.mjs [documents=20000] [seed=1]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseMarkdown } from '../src/mdlinks.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const dump = path.join(here, '../rust/target/release/examples/parse_dump');
const count = Number(process.argv[2] ?? 20000);
let state = Number(process.argv[3] ?? 1) >>> 0;

function random(limit) {
  // xorshift32
  state ^= state << 13; state >>>= 0;
  state ^= state >>> 17;
  state ^= state << 5; state >>>= 0;
  return state % limit;
}
const pick = list => list[random(list.length)];

const fragments = [
  '[a](x.md)', '[b](y.md#frag)', '![img](p.png)', '[r][ref]', '[ref]', '[ref][]', '[Ref Two]',
  '[ref]: z.md', '[ref two]:', '[ref]: <a b.md> "t"', '[x]: y.md (title)', '[a]( "title")',
  '[a](<x y.md>)', '[a](<x\\>.md>)', '[a](x.md "ti\\"tle")', "[a](x.md 'title')", '[a](x(y).md)',
  '[a](x\\).md)', '[a]()', '[a](', '[a](x.md', '[![i](i.png)](o.md)', '[a [b] c](n.md)',
  '<https://e.com>', '<me@e.com>', '<x', '[w](https://e.com)', '[m](mailto:a@b.c)', '[p](//h/x)',
  '`', '``', '```', '````', '~~~', '~~~~', '`[c](code.md)`', '``[c](code.md)``', '\\`', '\\[', '\\]',
  '\\', '\\\\', '#', '##', '###', '#######', '# Head', '## Head two ##', '# _em_ head', '# `code` head',
  '# [l](h.md) head', '# Head', 'Setext', '===', '---', '***', '___', '_ _ _', '- ', '* ', '+ ', '1. ',
  '2) ', '1234567890. ', '-', '>', '> ', '>>', '> > ', '    ', '  ', ' ', '   ', '\t', '_', '__', '___',
  '_a_', '__b__', 'a_b_c', 'word', 'Word', 'é', 'ß', 'İ', '日本', '😀', 'é', ' ', ' ',
  '﻿', '　', '(', ')', '[', ']', '!', '![', '<', '>', ':', '"', "'", '%20', '?q=1', '#frag',
  'x.md', '/abs.md', '../up.md', 'dir/',
];
const separators = ['', '', ' ', ' ', '\n', '\n', '\n', '\n\n', '\r\n', '\r', '\n    ', '\n  ', '\n> ', '\n- ', '\n   '];

function document() {
  let text = '';
  const length = 1 + random(40);
  for (let index = 0; index < length; index++) {
    text += pick(fragments) + pick(separators);
  }
  return text;
}

function expected(text) {
  const { links, anchors } = parseMarkdown(text);
  return JSON.stringify({
    links: links.map(link => [link.destination, link.line, link.column]),
    anchors: [...anchors].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))),
  });
}

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'mdlinks-compare-'));
let different = 0;
let links = 0;
let anchors = 0;
try {
  const batch = 500;
  for (let done = 0; done < count; done += batch) {
    const texts = [];
    const files = [];
    for (let index = 0; index < Math.min(batch, count - done); index++) {
      texts.push(document());
      files.push(path.join(folder, `${index}.md`));
      fs.writeFileSync(files[index], texts[index]);
    }
    const actual = execFileSync(dump, files, { encoding: 'utf8', maxBuffer: 1 << 28 }).split('\n');
    texts.forEach((text, index) => {
      const want = expected(text);
      const parsed = JSON.parse(want);
      links += parsed.links.length;
      anchors += parsed.anchors.length;
      if (actual[index] !== want) {
        different++;
        if (different <= 5) {
          console.log(`--- document ${done + index}\n${JSON.stringify(text)}\njs:   ${want}\nrust: ${actual[index]}`);
        }
      }
    });
  }
} finally {
  fs.rmSync(folder, { recursive: true, force: true });
}
console.log(`${count} documents, ${links} links, ${anchors} anchors, ${different} differ`);
process.exitCode = different ? 1 : 0;
