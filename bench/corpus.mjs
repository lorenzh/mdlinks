// Writes a synthetic documentation tree for the benchmark. The same
// arguments always give the same tree.
//
//   node bench/corpus.mjs <folder> <files> [seed=1]
import fs from 'node:fs';
import path from 'node:path';

const [folder, fileArg, seedArg] = process.argv.slice(2);
if (!folder || !fileArg) {
  console.error('Usage: node bench/corpus.mjs <folder> <files> [seed]');
  process.exit(2);
}
const total = Number(fileArg);
let state = Number(seedArg ?? 1) >>> 0;

function random(limit) {
  state ^= state << 13; state >>>= 0;
  state ^= state >>> 17;
  state ^= state << 5; state >>>= 0;
  return state % limit;
}
const pick = list => list[random(list.length)];
const chance = percent => random(100) < percent;

const words = `the a link parser checks every file for broken anchors and reports them with line
column numbers so that editors can jump to the place where documentation went stale after a rename
build release config install usage option server client request token cache index table Übersicht
résumé naïve 日本語 module export default value error warning`.split(/\s+/);
const sentence = (min, max) => {
  const length = min + random(max - min);
  let text = '';
  for (let index = 0; index < length; index++) text += (index ? ' ' : '') + pick(words);
  return text;
};
const title = () => sentence(1, 5).replace(/^./, c => c.toUpperCase());
const slug = text => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N} _-]/gu, '').replace(/ /g, '-');

// Lay the files out first, so that links can point at real files and headings.
const files = [];
for (let index = 0; index < total; index++) {
  const depth = random(4);
  const parts = [];
  for (let level = 0; level < depth; level++) parts.push(`${pick(['guide', 'api', 'ops', 'ref', 'notes'])}${random(12)}`);
  const headings = [];
  for (let count = 3 + random(8); count > 0; count--) headings.push(title());
  files.push({ rel: [...parts, `page-${index}.md`].join('/'), headings });
}

function destination(from) {
  const target = pick(files);
  let rel = path.posix.relative(path.posix.dirname(from.rel), target.rel);
  if (chance(10)) rel = `/${target.rel}`;
  if (chance(2)) rel = rel.replace('page-', 'missing-');       // missing-file
  else if (chance(1)) rel = rel.replace('page-', 'Page-');     // case-mismatch
  if (chance(40)) {
    // Duplicate headings get a suffix, so only the first of each is a safe target.
    const heading = pick(target.headings);
    rel += `#${chance(3) ? 'no-such-heading' : slug(heading)}`; // missing-anchor
  }
  if (chance(3)) rel += '?raw=1';
  return rel;
}

function inline(from) {
  const kind = random(100);
  if (kind < 45) return `[${sentence(1, 4)}](${destination(from)})`;
  if (kind < 55) return `[${sentence(1, 3)}](https://example.com/${pick(words)})`;
  if (kind < 62) return `![${sentence(1, 3)}](${destination(from)} "${sentence(1, 3)}")`;
  if (kind < 72) return `[${sentence(1, 3)}][ref${random(4)}]`;
  if (kind < 82) return `\`${pick(words)}(${pick(words)})\``;
  if (kind < 90) return `_${sentence(1, 3)}_`;
  if (kind < 95) return `<https://example.com/${pick(words)}>`;
  return `[${pick(words)}](#${slug(pick(from.headings))})`;
}

function paragraph(from) {
  const lines = [];
  for (let count = 1 + random(5); count > 0; count--) {
    lines.push(`${sentence(4, 10)} ${chance(60) ? `${inline(from)} ` : ''}${sentence(3, 9)}.`);
  }
  return lines.join('\n');
}

function page(from) {
  const out = [];
  from.headings.forEach((heading, index) => {
    const level = index === 0 ? 1 : 2 + random(2);
    out.push(chance(8) && level <= 2 ? `${heading}\n${(level === 1 ? '=' : '-').repeat(heading.length)}` : `${'#'.repeat(level)} ${heading}`);
    for (let blocks = 1 + random(4); blocks > 0; blocks--) {
      const kind = random(100);
      if (kind < 50) out.push(paragraph(from));
      else if (kind < 65) {
        const items = [];
        for (let count = 2 + random(5); count > 0; count--) {
          items.push(`- ${sentence(2, 6)} ${inline(from)}`);
          if (chance(25)) items.push(`  - ${sentence(2, 5)} ${inline(from)}`);
        }
        out.push(items.join('\n'));
      } else if (kind < 80) {
        const code = [];
        for (let count = 2 + random(8); count > 0; count--) code.push(`const ${pick(words)} = links[${random(9)}]; // [not a link](gone.md)`);
        out.push(`\`\`\`js\n${code.join('\n')}\n\`\`\``);
      } else if (kind < 88) out.push(`> ${sentence(5, 12)} ${inline(from)}\n> ${sentence(4, 9)}`);
      else if (kind < 94) {
        const rows = [`| ${title()} | ${title()} |`, '| --- | --- |'];
        for (let count = 2 + random(4); count > 0; count--) rows.push(`| ${inline(from)} | ${sentence(2, 5)} |`);
        out.push(rows.join('\n'));
      } else out.push(`1. ${sentence(3, 7)}\n\n   ${paragraph(from).replace(/\n/g, '\n   ')}\n2. ${sentence(3, 7)} ${inline(from)}`);
    }
  });
  for (let index = 0; index < 4; index++) out.push(`[ref${index}]: ${destination(from)}`);
  return `${out.join('\n\n')}\n`;
}

let bytes = 0;
fs.rmSync(folder, { recursive: true, force: true });
for (const file of files) {
  const full = path.join(folder, file.rel);
  const text = page(file);
  bytes += Buffer.byteLength(text);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
}
console.log(`${total} files, ${(bytes / 1e6).toFixed(1)} MB in ${folder}`);
