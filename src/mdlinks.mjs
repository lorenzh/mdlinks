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
  while (/[ \t\n]/.test(line[start] ?? '')) start++;
  const title = String.raw`(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\))`;
  if (inline && start > opening) {
    const emptyWithTitle = new RegExp(`^${title}[ \\t\\n]*\\)`).exec(line.slice(start));
    if (emptyWithTitle) return { destination: '', end: start + emptyWithTitle[0].length };
  }
  let end = start;
  let destination;
  if (line[start] === '<') {
    const angle = /^<((?:\\[<>]|[^<>\n])*)>/.exec(line.slice(start));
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

  const space = inline ? '[ \\t\\n]' : '[ \\t]';
  const tail = new RegExp(`^(?:${space}+${title})?${space}*${inline ? '\\)' : '$'}`);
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
    output += text.slice(cursor, start) + label.replace(/\n[ \t]*/g, ' ');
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
  return output.split('').filter((_, index) => !markers.has(index)).join('')
    .replace(/\n[ \t]*/g, ' ').trim();
}

function quoteContent(raw) {
  let depth = 0;
  let offset = 0;
  let marker;
  while ((marker = /^ {0,3}>[ \t]?/.exec(raw.slice(offset)))) {
    offset += marker[0].length;
    depth++;
  }
  return { raw: raw.slice(offset), depth, offset };
}

function indentation(raw, limit = Infinity) {
  let width = 0;
  let length = 0;
  while (width < limit && /[ \t]/.test(raw[length] ?? '')) {
    width += raw[length] === '\t' ? 4 - width % 4 : 1;
    length++;
  }
  return { width, length };
}

// A closing fence is recognized only in the owning frame's content column,
// in the same band as a fence that is not indented code (0–3 extra spaces).
function closingFenceLine(raw, ownerIndent, marker) {
  const width = indentation(raw).width;
  if (width < ownerIndent || width >= ownerIndent + 4) return false;
  const content = raw.slice(indentation(raw, ownerIndent).length);
  const found = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(content);
  return !!(found && found[1][0] === marker[0] && found[1].length >= marker.length &&
    /^[ \t]*$/.test(found[2]));
}

function findFenceClose(source, from, ownerIndent, ownerDepth, marker) {
  for (let index = from; index < source.length; index++) {
    const line = source[index];
    if (line.depth > ownerDepth) continue;
    if (line.depth !== ownerDepth) return -1;
    if (!line.raw.trim()) continue;
    if (closingFenceLine(line.raw, ownerIndent, marker)) return index;
  }
  return -1;
}

export function parseMarkdown(text) {
  const references = new Map();
  const source = text.split(/\r\n?|\n/).map(quoteContent);
  const blocks = [];
  const headings = [];
  // The root frame is the document. Each list item pushes the column where
  // its content starts and owns the fence opened there. The fence cannot
  // outlive that frame: an under-indented line stays inside only when a
  // closing fence still lies in the frame's content column (close >= index).
  // Otherwise the frame, and its fence, end on that line.
  const frames = [{ indent: 0, fence: undefined, close: -1 }];
  let quoteDepth = 0;
  let paragraph = [];

  function flush() {
    if (paragraph.length) blocks.push(paragraph);
    paragraph = [];
  }

  for (let index = 0; index < source.length; index++) {
    let { raw, depth, offset } = source[index];
    const open = () => frames.at(-1);
    if (open().fence && depth > quoteDepth) {
      // Additional quote markers inside a fence are code, not new containers.
      continue;
    }
    if (depth !== quoteDepth) {
      flush();
      frames.splice(1);
      frames[0].fence = undefined;
      frames[0].close = -1;
      quoteDepth = depth;
    }
    if (!raw.trim()) {
      flush();
      continue;
    }

    const indent = indentation(raw);
    let closedHere = false;
    while (frames.length > 1 && indent.width < open().indent &&
           !(open().fence && open().close >= index)) {
      const ending = open();
      frames.pop();
      flush();
      // A fence marker that ends the item is the closer, even when it sits
      // left of the content column. Leaving it to be parsed would open a
      // new fence and swallow the rest of the file.
      if (ending.fence && closingFenceLine(raw, 0, ending.fence)) closedHere = true;
    }
    if (closedHere) continue;
    let contentIndent = open().indent;
    const indentedCode = indent.width >= contentIndent + 4;
    const prefix = indentation(raw, contentIndent).length;
    raw = raw.slice(prefix);
    offset += prefix;

    const thematicBreak = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(raw);
    const setext = paragraph.length > 0 && /^ {0,3}(?:=+|-+)[ \t]*$/.test(raw);
    if (!open().fence && !indentedCode && !thematicBreak && !setext) {
      const item = /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]+|$)/.exec(raw);
      if (item) {
        flush();
        const markerEnd = item[0].trimEnd().length;
        const padding = item[0].length - markerEnd;
        const itemPrefix = markerEnd + (padding > 4 ? 1 : padding);
        contentIndent += Math.max(markerEnd + 1, itemPrefix);
        frames.push({ indent: contentIndent, fence: undefined, close: -1 });
        raw = raw.slice(itemPrefix);
        offset += itemPrefix;
        if (indentation(raw).width >= 4) continue;
      }
    }

    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(raw);
    if (open().fence) {
      if (index === open().close) {
        open().fence = undefined;
        open().close = -1;
      }
      continue;
    }
    if (indentedCode) {
      flush();
      continue;
    }
    if (marker && (marker[1][0] === '~' || !marker[2].includes('`'))) {
      open().fence = marker[1];
      open().close = findFenceClose(source, index + 1, contentIndent, depth, marker[1]);
      flush();
      continue;
    }

    const masked = maskCode(raw);
    const definition = /^ {0,3}\[/.exec(masked);
    if (definition) {
      const start = definition[0].length - 1;
      const end = readLabel(masked, start);
      if (end !== undefined && masked[end + 1] === ':') {
        const key = referenceKey(raw.slice(start + 1, end));
        let link = key && readDestination(raw, end + 2, false);
        const next = source[index + 1];
        if (key && !link && !raw.slice(end + 2).trim() && next?.depth === depth) {
          const nextIndent = indentation(next.raw).width;
          if (nextIndent >= contentIndent && nextIndent < contentIndent + 4) {
            link = readDestination(next.raw, 0, false);
            if (link) index++;
          }
        }
        if (link) {
          if (!references.has(key)) references.set(key, link.destination);
          flush();
          continue;
        }
      }
    }

    const atx = /^ {0,3}#{1,6}(?:[ \t]+|$)(.*)$/.exec(raw);
    const entry = { raw, line: index + 1, offset };
    if (atx) {
      headings.push(atx[1].replace(/(?:^|[ \t]+)#+[ \t]*$/, ''));
      flush();
      blocks.push([entry]);
    } else if (setext) {
      headings.push(paragraph.map(line => line.raw.trim()).join('\n'));
      flush();
    } else if (thematicBreak) {
      flush();
    } else {
      paragraph.push(entry);
    }
  }
  flush();

  const links = [];
  for (const block of blocks) {
    const buffer = block.map(line => line.raw).join('\n');
    let index = 0;
    let lineStart = 0;
    scanLinks(buffer, maskCode(buffer), references, (destination, start) => {
      if (externalDestination.test(destination)) return;
      while (start >= lineStart + block[index].raw.length + 1) {
        lineStart += block[index].raw.length + 1;
        index++;
      }
      const { line, offset } = block[index];
      links.push({ destination, line, column: offset + start - lineStart + 1 });
    });
  }
  const seen = new Map();
  const anchors = new Set(headings.map(heading => slugify(headingText(heading, references), seen)));
  return { links, anchors };
}

function isMissing(error) {
  return error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'EACCES';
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

    const relative = path.relative(root, target);
    const crossVolume = path.isAbsolute(relative);
    let file = crossVolume ? path.parse(target).root : root;
    const segments = (crossVolume ? target.slice(file.length) : relative).split(path.sep).filter(Boolean);
    try {
      for (const segment of segments) {
        if (segment === '..') {
          file = path.dirname(file);
          continue;
        }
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

export function parseArgs(argv) {
  let json = false;
  let folder;
  let usage = false;
  for (const arg of argv) {
    if (arg === '--json') {
      json = true;
    } else if (arg.startsWith('-') || folder !== undefined) {
      usage = true;
    } else {
      folder = arg;
    }
  }
  return { json, folder: usage ? '.' : folder ?? '.', usage };
}

export function jsonReport({ root, files, issues }) {
  return JSON.stringify({
    version: 1,
    root,
    files,
    brokenLinks: issues.length,
    issues: issues.map(({ file, line, column, destination, reason }) => ({
      file, line, column, destination, reason,
    })),
  }, null, 2) + '\n';
}

export function jsonError(code, message) {
  return JSON.stringify({ version: 1, error: { code, message } }, null, 2) + '\n';
}

async function writeJson(document, exitCode) {
  const stdout = process.stdout;
  let onError;
  try {
    return await new Promise(resolve => {
      onError = () => resolve(2);
      stdout.once('error', onError);
      stdout.write(document, error => {
        // A failed write can emit 'error' after invoking its callback.
        if (error) setImmediate(onError);
        else resolve(exitCode);
      });
    });
  } catch {
    return 2;
  } finally {
    stdout.off('error', onError);
  }
}

export async function main(argv) {
  const { json, folder, usage } = parseArgs(argv);
  if (usage) {
    const message = 'Usage: node src/mdlinks.mjs [--json] [folder]';
    if (json) return writeJson(jsonError('usage', message), 2);
    console.error(message);
    return 2;
  }
  try {
    const root = path.resolve(folder);
    const { issues, files } = await checkFolder(root);
    const exitCode = issues.length ? 1 : 0;
    if (json) return writeJson(jsonReport({ root, files, issues }), exitCode);
    for (const { file, line, column, destination, reason } of issues) {
      console.error(`${file}:${line}:${column} ${reason} ${JSON.stringify(destination)}`);
    }
    console.log(`${issues.length} broken links in ${files} files`);
    return exitCode;
  } catch (error) {
    if (json) return writeJson(jsonError('io-error', error.message), 2);
    console.error(error.message);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
