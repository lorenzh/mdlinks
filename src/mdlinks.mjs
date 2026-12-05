import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const escapedPunctuation = /\\([!-/:-@\[-`{-~])/g;
const externalDestination = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i;

export function slugify(text, seen = new Map()) {
  const base = text.toLowerCase().replace(/[^\p{L}\p{M}\p{N} _-]/gu, '').replace(/ /g, '-');
  let slug = base;
  let suffix = seen.get(base) ?? 0;
  while (seen.has(slug)) {
    slug = `${base}-${++suffix}`;
  }
  seen.set(base, suffix);
  seen.set(slug, 0);
  return slug;
}

function maskCode(line) {
  let masked = '';
  let start = 0;
  const ticks = /\\[!-~]|`+/g;
  for (const match of line.matchAll(ticks)) {
    const run = match[0];
    if (match.index < start || run[0] !== '`') continue;

    const closing = /`+/g;
    closing.lastIndex = match.index + run.length;
    let end;
    while ((end = closing.exec(line)) && end[0].length !== run.length) {
      // Only a run of the same length can close the span.
    }
    if (!end) continue;

    masked += line.slice(start, match.index) + '\0'.repeat(closing.lastIndex - match.index);
    start = closing.lastIndex;
  }
  return masked + line.slice(start);
}

function readLabel(line, start, nested = false) {
  let depth = 1;
  for (let index = start + 1; index < line.length; index++) {
    if (line[index] === '\\' && /[!-/:-@\[-`{-~]/.test(line[index + 1] ?? '')) {
      index++;
    } else if (line[index] === '[') {
      if (!nested) return;
      depth++;
    } else if (line[index] === ']' && --depth === 0) {
      return index;
    }
  }
}

function referenceKey(label) {
  return label.trim().replace(/\s+/g, ' ').toUpperCase().toLowerCase();
}

function readDestination(line, start, inline) {
  const opening = start;
  while (/[ \t]/.test(line[start] ?? '')) start++;
  const title = String.raw`(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\))`;
  if (inline && start > opening) {
    const emptyWithTitle = new RegExp(`^${title}[ \\t]*\\)`).exec(line.slice(start));
    if (emptyWithTitle) return { destination: '', end: start + emptyWithTitle[0].length };
  }
  let end = start;
  let destination;
  if (line[start] === '<') {
    const angle = /^<((?:\\[<>]|[^<>])*)>/.exec(line.slice(start));
    if (!angle) return;
    destination = angle[1];
    end += angle[0].length;
  } else {
    let depth = 0;
    for (; end < line.length && !/\s/.test(line[end]); end++) {
      const char = line[end];
      if (char === '\\' && /[!-/:-@\[-`{-~]/.test(line[end + 1] ?? '')) {
        end++;
      } else if (char === '(') {
        depth++;
      } else if (char === ')') {
        if (depth === 0) break;
        depth--;
      }
    }
    if (depth !== 0 || (!inline && end === start)) return;
    destination = line.slice(start, end);
  }

  const tail = new RegExp(`^(?:[ \\t]+${title})?[ \\t]*${inline ? '\\)' : '$'}`);
  const closing = tail.exec(line.slice(end));
  if (closing) {
    return { destination: destination.replace(escapedPunctuation, '$1'), end: end + closing[0].length };
  }
}

function scanLinks(line, masked, references, onLink, from = 0, to = masked.length) {
  const tokens = /\\[!-/:-@\[-`{-~]|<(?:[a-z][a-z\d+.-]*:[^<>\s]*|[^<>\s@]+@[^<>\s@]+)>|!?\[/gi;
  tokens.lastIndex = from;
  let match;
  while ((match = tokens.exec(masked)) && match.index < to) {
    if (!match[0].endsWith('[') || match[0][0] === '\\') continue;
    const start = match.index;
    const labelStart = tokens.lastIndex;
    const close = readLabel(masked, labelStart - 1, true);
    if (close === undefined || close >= to) continue;

    let link;
    if (masked[close + 1] === '(') {
      link = readDestination(line, close + 2, true);
    }
    if (!link) {
      const explicit = masked[close + 1] === '[';
      const referenceEnd = explicit ? readLabel(masked, close + 1) : undefined;
      if (explicit && referenceEnd === undefined) continue;
      const label = explicit && referenceEnd > close + 2
        ? line.slice(close + 2, referenceEnd)
        : line.slice(labelStart, close);
      const key = referenceKey(label);
      if (references.has(key)) {
        link = { destination: references.get(key), end: (referenceEnd ?? close) + 1 };
      }
    }
    if (!link || link.end > to) continue;
    onLink(link.destination, start, link.end, line.slice(labelStart, close));
    if (match[0] === '[' && masked.slice(labelStart, close).includes('![')) {
      scanLinks(line, masked, references, onLink, labelStart, close);
    }
    tokens.lastIndex = link.end;
  }
}

function headingText(text, references) {
  let output = '';
  let cursor = 0;
  scanLinks(text, maskCode(text), references, (_, start, end, label) => {
    if (start < cursor) return;
    output += text.slice(cursor, start) + label;
    cursor = end;
  });
  output += text.slice(cursor);
  const emphasis = /(?<![\p{L}\p{N}_\\])(_{1,3})(?=\S)(.*?)\1(?![\p{L}\p{N}_])/gu;
  const markers = new Set();
  for (const match of maskCode(output).matchAll(emphasis)) {
    for (let offset = 0; offset < match[1].length; offset++) {
      markers.add(match.index + offset);
      markers.add(match.index + match[0].length - 1 - offset);
    }
  }
  return output.split('').filter((_, index) => !markers.has(index)).join('').trim();
}

export function parseMarkdown(text) {
  const references = new Map();
  const lines = [];
  const headings = [];
  let fence;
  let paragraph = [];
  for (const [index, raw] of text.split(/\r\n?|\n/).entries()) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(raw);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length &&
          /^[ \t]*$/.test(marker[2])) {
        fence = undefined;
      }
      continue;
    }
    if (marker && (marker[1][0] === '~' || !marker[2].includes('`'))) {
      fence = marker[1];
      paragraph = [];
      continue;
    }
    if (/^(?: {4}| {0,3}\t)/.test(raw) || !raw.trim()) {
      paragraph = [];
      continue;
    }

    const masked = maskCode(raw);
    const definition = /^ {0,3}\[/.exec(masked);
    if (definition) {
      const start = definition[0].length - 1;
      const end = readLabel(masked, start);
      if (end !== undefined && masked[end + 1] === ':') {
        const key = referenceKey(raw.slice(start + 1, end));
        const link = key && readDestination(raw, end + 2, false);
        if (link) {
          if (!references.has(key)) references.set(key, link.destination);
          paragraph = [];
          continue;
        }
      }
    }

    const atx = /^ {0,3}#{1,6}(?:[ \t]+|$)(.*)$/.exec(raw);
    if (atx) {
      headings.push(atx[1].replace(/(?:^|[ \t]+)#+[ \t]*$/, ''));
      paragraph = [];
    } else if (paragraph.length && /^ {0,3}(?:=+|-+)[ \t]*$/.test(raw)) {
      headings.push(paragraph.join(' '));
      paragraph = [];
    } else if (/^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(raw) ||
               /^ {0,3}(?:>|[-+*][ \t]+|\d{1,9}[.)][ \t]+)/.test(raw)) {
      paragraph = [];
    } else {
      paragraph.push(raw.trim());
    }
    lines.push({ raw, masked, line: index + 1 });
  }

  const links = [];
  for (const { raw, masked, line } of lines) {
    scanLinks(raw, masked, references, (destination, start) => {
      if (!externalDestination.test(destination)) {
        links.push({ destination, line, column: start + 1 });
      }
    });
  }
  const seen = new Map();
  const anchors = new Set(headings.map(heading => slugify(headingText(heading, references), seen)));
  return { links, anchors };
}

function isMissing(error) {
  return error.code === 'ENOENT' || error.code === 'ENOTDIR';
}

export async function checkFolder(root) {
  root = path.resolve(root);
  const documents = new Map();
  const directories = new Map();

  function readDirectory(folder) {
    if (!directories.has(folder)) {
      directories.set(folder, readdir(folder, { withFileTypes: true }));
    }
    return directories.get(folder);
  }

  function readDocument(file) {
    if (!documents.has(file)) {
      documents.set(file, readFile(file, 'utf8').then(parseMarkdown));
    }
    return documents.get(file);
  }

  async function walk(folder) {
    const files = [];
    for (const entry of await readDirectory(folder)) {
      const file = path.join(folder, entry.name);
      if (entry.isDirectory() && entry.name !== 'node_modules' && !entry.name.startsWith('.')) {
        files.push(...await walk(file));
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        files.push(file);
      }
    }
    return files;
  }

  async function findTarget(target) {
    try {
      return { file: target, info: await stat(target) };
    } catch (error) {
      if (!isMissing(error)) throw error;
    }

    const volume = path.parse(target).root;
    let file = volume;
    try {
      for (const segment of target.slice(volume.length).split(path.sep).filter(Boolean)) {
        const entries = await readDirectory(file);
        const exact = entries.find(entry => entry.name === segment);
        const match = exact ?? entries.find(entry => entry.name.toLowerCase() === segment.toLowerCase());
        if (!match) return;
        file = path.join(file, match.name);
      }
      return { file, info: await stat(file) };
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }

  async function issueReason(file, destination, parsed) {
    const hash = destination.indexOf('#');
    const beforeHash = hash < 0 ? destination : destination.slice(0, hash);
    const pathname = beforeHash.split('?', 1)[0].replace(/%20/g, ' ');
    const fragment = hash < 0 ? '' : destination.slice(hash + 1).replace(/%20/g, ' ');
    if (!pathname) {
      if (fragment && !parsed.anchors.has(fragment)) return 'missing-anchor';
      return;
    }

    const target = pathname.startsWith('/')
      ? path.resolve(root, `.${pathname}`)
      : path.resolve(path.dirname(file), pathname);
    const found = await findTarget(target);
    if (!found || (pathname.endsWith('/') && !found.info.isDirectory())) return 'missing-file';
    if (found.file !== target) return 'case-mismatch';
    if (fragment && found.info.isFile() && path.extname(target).toLowerCase() === '.md') {
      if (!(await readDocument(target)).anchors.has(fragment)) return 'missing-anchor';
    }
  }

  const files = await walk(root);
  const issues = [];
  for (const file of files) {
    const parsed = await readDocument(file);
    const relative = path.relative(root, file).split(path.sep).join('/');
    for (const link of parsed.links) {
      const reason = await issueReason(file, link.destination, parsed);
      if (reason) issues.push({ file: relative, ...link, reason });
    }
  }
  issues.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) ||
    a.line - b.line || a.column - b.column);
  return { issues, files: files.length };
}

export async function main(argv) {
  if (argv.length > 1) {
    console.error('Usage: node src/mdlinks.mjs [folder]');
    return 2;
  }
  try {
    const { issues, files } = await checkFolder(argv[0] ?? '.');
    for (const { file, line, column, destination, reason } of issues) {
      console.error(`${file}:${line}:${column} ${reason} ${JSON.stringify(destination)}`);
    }
    console.log(`${issues.length} broken links in ${files} files`);
    return issues.length ? 1 : 0;
  } catch (error) {
    console.error(error.message);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
