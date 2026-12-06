import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { checkFolder, main, parseMarkdown, slugify } from '../src/mdlinks.mjs';

// Pins for choices the contract text leaves open:
// - column is the 1-based index of the use-site marker (`[` or `!`)
// - each U+0020 becomes one `-`, with no trim and no run-collapsing
// - issue destinations are the raw destination text
// - main(args) is the user arguments only, with no node or script path
// - scheme skip is only http, https, mailto, and tel

const cliPath = fileURLToPath(new URL('../src/mdlinks.mjs', import.meta.url));

function locate(text, marker) {
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const column = lines[index].indexOf(marker);
    if (column !== -1) return { line: index + 1, column: column + 1 };
  }
  throw new Error(`marker not found: ${marker}`);
}

function linkAt(text, marker, destination) {
  const position = locate(text, marker);
  return { destination, line: position.line, column: position.column };
}

function issueAt(file, text, marker, destination, reason) {
  const position = locate(text, marker);
  return {
    file,
    line: position.line,
    column: position.column,
    destination,
    reason,
  };
}

function projectLinks(links) {
  return links.map((link) => ({
    destination: link.destination,
    line: link.line,
    column: link.column,
  }));
}

function projectIssues(issues) {
  return issues.map((item) => ({
    file: item.file,
    line: item.line,
    column: item.column,
    destination: item.destination,
    reason: item.reason,
  }));
}

function sortIssues(issues) {
  return [...issues].sort((left, right) => {
    if (left.file !== right.file) return left.file < right.file ? -1 : 1;
    if (left.line !== right.line) return left.line - right.line;
    if (left.column !== right.column) return left.column - right.column;
    if (left.destination !== right.destination) {
      return left.destination < right.destination ? -1 : 1;
    }
    if (left.reason !== right.reason) return left.reason < right.reason ? -1 : 1;
    return 0;
  });
}

function outputLines(text) {
  const normalized = text.replace(/\r\n/g, '\n');
  if (normalized === '' || normalized === '\n') return [];
  const body = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized;
  return body.split('\n');
}

async function withRoot(run) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'mdlinks-'));
  try {
    return await run(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function writeRel(root, rel, contents) {
  const full = path.join(root, ...rel.split('/'));
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, contents);
}

async function makeDir(root, rel) {
  await fs.mkdir(path.join(root, ...rel.split('/')), { recursive: true });
}

async function expectIssues(root, expected, files) {
  const result = await checkFolder(root);
  assert.equal(result.files, files);
  assert.deepEqual(sortIssues(projectIssues(result.issues)), sortIssues(expected));
}

function runCli(args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cliPath, ...args], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

describe('slugify', () => {
  it('lowercases text and replaces each space with a hyphen', () => {
    assert.equal(slugify('Hello World'), 'hello-world');
    assert.equal(slugify('FOO'), 'foo');
  });

  it('replaces each consecutive space, including edges, with a hyphen', () => {
    assert.equal(slugify('A  B'), 'a--b');
    assert.equal(slugify(' Foo'), '-foo');
    assert.equal(slugify('Foo '), 'foo-');
  });

  it('drops punctuation except hyphens and underscores', () => {
    assert.equal(slugify('Hello, World!'), 'hello-world');
    assert.equal(slugify("it's"), 'its');
    assert.equal(slugify('a-b_c'), 'a-b_c');
    assert.equal(slugify('C++ 2'), 'c-2');
    assert.equal(slugify('100%'), '100');
    assert.equal(slugify('(foo)'), 'foo');
  });

  it('appends -1 and -2 for duplicate slugs', () => {
    const seen = new Map();
    assert.equal(slugify('Foo', seen), 'foo');
    assert.equal(slugify('foo', seen), 'foo-1');
    assert.equal(slugify('FOO', seen), 'foo-2');
  });

  it('uses foo-2 when foo-1 is already taken', () => {
    const seen = new Map();
    assert.equal(slugify('Foo', seen), 'foo');
    assert.equal(slugify('Foo-1', seen), 'foo-1');
    assert.equal(slugify('Foo', seen), 'foo-2');
  });

  it('starts a fresh seen map when one is not passed', () => {
    assert.equal(slugify('Foo'), 'foo');
    assert.equal(slugify('Foo'), 'foo');
  });
});

describe('parseMarkdown', () => {
  it('reports inline, image, and reference links at the use site', () => {
    const text = [
      'Intro [Guide](guide.md) here.',
      '',
      'Picture ![Shot](images/shot.png) end.',
      '',
      'Full [the docs][docs] please.',
      '',
      'Collapsed [docs][] too.',
      '',
      'Shortcut [docs] last.',
      '',
      'Undefined [nope] stays text.',
      '',
      '[docs]: guide.md#setup',
    ].join('\n');

    const parsed = parseMarkdown(text);
    assert.deepEqual(projectLinks(parsed.links), [
      linkAt(text, '[Guide]', 'guide.md'),
      linkAt(text, '![Shot]', 'images/shot.png'),
      linkAt(text, '[the docs]', 'guide.md#setup'),
      linkAt(text, '[docs][]', 'guide.md#setup'),
      linkAt(text, '[docs] last', 'guide.md#setup'),
    ]);
    assert.ok(parsed.anchors instanceof Set);
    assert.equal(parsed.anchors.size, 0);
  });

  it('skips fenced, indented, and inline code', () => {
    const text = [
      'Before `[span](span.md)` then [after](after.md).',
      '',
      '```js',
      '[hidden](hidden.md)',
      '# Fenced Heading',
      '```',
      '',
      '~~~',
      '[tilde](tilde.md)',
      '# Tilde Heading',
      '~~~',
      '',
      '    [indented](indented.md)',
      '',
      '# Real',
    ].join('\n');

    const parsed = parseMarkdown(text);
    const after = locate(text, '[after]');
    assert.deepEqual(projectLinks(parsed.links), [
      { destination: 'after.md', line: after.line, column: after.column },
    ]);
    assert.deepEqual(parsed.anchors, new Set(['real']));
  });

  it('skips scheme, protocol-relative, and autolink destinations', () => {
    const text = [
      '[web](https://example.com)',
      '[secure](http://example.com/a)',
      '[barehttp](http:foo)',
      '[barehttps](https:bar)',
      '[mail](mailto:a@b.c)',
      '[phone](tel:123)',
      '[proto](//cdn.example/a.png)',
      'Auto <https://example.com/auto> and <http://example.com>.',
      '[site][ext]',
      '',
      '[ext]: https://example.com/x',
      '',
      'Keep [mail file](mailto.md), [http file](http.md), and [tel file](tel.md).',
      'Keep [rel](./rel.md#part) and [root](/docs/a.md).',
    ].join('\n');

    const parsed = parseMarkdown(text);
    assert.deepEqual(projectLinks(parsed.links), [
      linkAt(text, '[mail file]', 'mailto.md'),
      linkAt(text, '[http file]', 'http.md'),
      linkAt(text, '[tel file]', 'tel.md'),
      linkAt(text, '[rel]', './rel.md#part'),
      linkAt(text, '[root]', '/docs/a.md'),
    ]);
  });

  it('builds anchors from ATX and Setext headings', () => {
    const text = [
      '# Foo',
      '',
      '# foo',
      '',
      '# FOO',
      '',
      '## Second Level',
      '',
      'Setext Title',
      '============',
      '',
      'Hello, World!',
      '--------------',
      '',
      '# A_B  C',
    ].join('\n');

    const parsed = parseMarkdown(text);
    assert.ok(parsed.anchors instanceof Set);
    assert.deepEqual(
      parsed.anchors,
      new Set([
        'foo',
        'foo-1',
        'foo-2',
        'second-level',
        'setext-title',
        'hello-world',
        'a_b--c',
      ]),
    );

    const again = parseMarkdown('# Foo\n');
    assert.deepEqual(again.anchors, new Set(['foo']));
  });

  it('does not let code headings consume duplicate suffixes', () => {
    const text = [
      '# Foo',
      '',
      '```',
      '# Foo',
      '```',
      '',
      '    # Foo',
      '',
      '# Foo',
    ].join('\n');

    assert.deepEqual(parseMarkdown(text).anchors, new Set(['foo', 'foo-1']));
  });
});

describe('checkFolder', () => {
  it('reports missing files and missing anchors', async () => {
    await withRoot(async (root) => {
      const start = [
        '# Start',
        '',
        'Go [missing](missing.md) now.',
        'Stay [here](#start).',
        'Bad [anchor](#no-such).',
        'Other [page](guide.md#setup).',
        'Other bad [page](guide.md#nope).',
        'Pic ![alt](missing.png) here.',
        'See [ref use][ref].',
        '',
        '[ref]: gone.md',
        '',
        '# Hello, World!',
        '',
        '# A_B  C',
        '',
        '[punct](#hello-world)',
        '[under](#a_b--c)',
      ].join('\n');
      await writeRel(root, 'docs/start.md', start);
      await writeRel(root, 'docs/guide.md', '# Setup\n');

      await expectIssues(root, [
        issueAt('docs/start.md', start, '[missing]', 'missing.md', 'missing-file'),
        issueAt('docs/start.md', start, '[anchor]', '#no-such', 'missing-anchor'),
        issueAt('docs/start.md', start, '[page](guide.md#nope)', 'guide.md#nope', 'missing-anchor'),
        issueAt('docs/start.md', start, '![alt]', 'missing.png', 'missing-file'),
        issueAt('docs/start.md', start, '[ref use]', 'gone.md', 'missing-file'),
      ], 2);
    });
  });

  it('checks fragments against anchors in the same file and another file', async () => {
    await withRoot(async (root) => {
      const dup = [
        '# Foo',
        '',
        '# Foo-1',
        '',
        '# Foo',
        '',
        '[a](#foo)',
        '[b](#foo-1)',
        '[c](#foo-2)',
        '[d](#foo-3)',
      ].join('\n');
      const other = [
        'See [ok](dup.md#foo-2).',
        'See [bad](dup.md#foo-4).',
        'See [local](#here).',
        '',
        '# Here',
      ].join('\n');
      await writeRel(root, 'dup.md', dup);
      await writeRel(root, 'other.md', other);

      await expectIssues(root, [
        issueAt('dup.md', dup, '[d]', '#foo-3', 'missing-anchor'),
        issueAt('other.md', other, '[bad]', 'dup.md#foo-4', 'missing-anchor'),
      ], 2);
    });
  });

  it('reports case-mismatch only when the exact path is absent', async () => {
    await withRoot(async (root) => {
      const indexFixed = [
        '[bad](guide.md)',
        '[ok](Guide.md)',
        '[bad2](exact.md)',
        '[ok2](Exact.md)',
        '[bad3](/mdlinks-top.md)',
        '[ok3](/Mdlinks-Top.md)',
      ].join('\n');
      const nested = [
        '[bad](../guide.md)',
        '[ok](../Guide.md)',
      ].join('\n');
      await writeRel(root, 'docs/index.md', indexFixed);
      await writeRel(root, 'docs/Guide.md', '# Guide\n');
      await writeRel(root, 'docs/Exact.md', '# Exact\n');
      await writeRel(root, 'docs/sub/a.md', nested);
      await writeRel(root, 'Mdlinks-Top.md', '# Top\n');

      await expectIssues(root, [
        issueAt('docs/index.md', indexFixed, '[bad]', 'guide.md', 'case-mismatch'),
        issueAt('docs/index.md', indexFixed, '[bad2]', 'exact.md', 'case-mismatch'),
        issueAt('docs/index.md', indexFixed, '[bad3]', '/mdlinks-top.md', 'case-mismatch'),
        issueAt('docs/sub/a.md', nested, '[bad]', '../guide.md', 'case-mismatch'),
      ], 5);
    });
  });

  it('resolves relative links from the linking file and absolute links from the root', async () => {
    await withRoot(async (root) => {
      const nested = [
        '[rel](../b.md)',
        '[up](../../mdlinks-top.md)',
        '[abs](/mdlinks-top.md)',
        '[absb](/docs/b.md)',
        '[absdir](/mdlinks-vault/)',
        '[bad](../missing.md)',
        '[badabs](/mdlinks-missing.md)',
      ].join('\n');
      await writeRel(root, 'mdlinks-top.md', '# Top\n');
      await writeRel(root, 'docs/b.md', '# B\n');
      await writeRel(root, 'docs/sub/a.md', nested);
      await makeDir(root, 'mdlinks-vault');

      await expectIssues(root, [
        issueAt('docs/sub/a.md', nested, '[bad]', '../missing.md', 'missing-file'),
        issueAt('docs/sub/a.md', nested, '[badabs]', '/mdlinks-missing.md', 'missing-file'),
      ], 3);
    });
  });

  it('strips the query, decodes %20 once, and accepts an existing directory', async () => {
    await withRoot(async (root) => {
      const index = [
        '[space](my%20file.md)',
        '[query](my%20file.md?raw=1&y=2#hi)',
        '[badfrag](my%20file.md?raw=1&y=2#missing)',
        '[once](my%2520file.md)',
        '[dir](assets/)',
        '[baddir](missing-dir/)',
        '[rootdir](/mdlinks-vault/)',
        '[badroot](/mdlinks-missing-dir/)',
      ].join('\n');
      await writeRel(root, 'docs/my file.md', '# Hi\n');
      await writeRel(root, 'docs/index.md', index);
      await makeDir(root, 'docs/assets');
      await makeDir(root, 'mdlinks-vault');

      await expectIssues(root, [
        issueAt('docs/index.md', index, '[badfrag]', 'my%20file.md?raw=1&y=2#missing', 'missing-anchor'),
        issueAt('docs/index.md', index, '[once]', 'my%2520file.md', 'missing-file'),
        issueAt('docs/index.md', index, '[baddir]', 'missing-dir/', 'missing-file'),
        issueAt('docs/index.md', index, '[badroot]', '/mdlinks-missing-dir/', 'missing-file'),
      ], 2);
    });
  });

  it('does not check fragments on non-markdown files', async () => {
    await withRoot(async (root) => {
      const index = [
        'Look ![ok](pic.png#full) and [data](data.json#section).',
        '[bad](gone.png#full)',
      ].join('\n');
      await writeRel(root, 'docs/index.md', index);
      await writeRel(root, 'docs/pic.png', 'png');
      await writeRel(root, 'docs/data.json', '{}');

      await expectIssues(root, [
        issueAt('docs/index.md', index, '[bad]', 'gone.png#full', 'missing-file'),
      ], 1);
    });
  });

  it('skips node_modules and dot folders and reports forward-slash paths', async () => {
    await withRoot(async (root) => {
      const deep = '[x](nope.md)\n';
      const named = '[y](nope.md)\n';
      await writeRel(root, 'node_modules/pkg/readme.md', '[a](missing.md)\n');
      await writeRel(root, 'docs/node_modules/hidden.md', '[a](missing.md)\n');
      await writeRel(root, '.git/readme.md', '[a](missing.md)\n');
      await writeRel(root, 'docs/.secret/readme.md', '[a](missing.md)\n');
      await writeRel(root, 'node_modules.md', named);
      await writeRel(root, 'docs/sub/deep.md', deep);
      await writeRel(root, 'docs/ok.md', '[t](there.md)\n');
      await writeRel(root, 'docs/there.md', '# There\n');
      await writeRel(root, 'pkg/readme.md', '# Pkg\n');
      await writeRel(root, 'notes.txt', '[a](missing.md)\n');
      await writeRel(root, 'docs/pic.txt', 'text');

      await expectIssues(root, [
        issueAt('docs/sub/deep.md', deep, '[x]', 'nope.md', 'missing-file'),
        issueAt('node_modules.md', named, '[y]', 'nope.md', 'missing-file'),
      ], 5);
    });
  });

  it('ignores code and remote destinations while scanning', async () => {
    await withRoot(async (root) => {
      const body = [
        '# T',
        '',
        '[ok](#t)',
        '[web](https://example.com)',
        '[secure](http://example.com)',
        '[mail](mailto:a@b.c)',
        '[phone](tel:123)',
        '[proto](//cdn.example/x)',
        '',
        '```',
        '[hidden](hidden.md)',
        '```',
        '',
        '~~~',
        '[tilde](tilde.md)',
        '~~~',
        '',
        '    [indented](indented.md)',
        '',
        'Code `[span](span.md)` done.',
        '',
        '<https://example.com>',
      ].join('\n');
      await writeRel(root, 'only.md', body);
      await expectIssues(root, [], 1);
    });
  });

  it('reports an empty folder as zero files', async () => {
    await withRoot(async (root) => {
      await expectIssues(root, [], 0);
    });
  });
});

describe('cli', () => {
  it('prints one sorted line per issue and exits 1', async () => {
    await withRoot(async (root) => {
      const aLine = '[missing](nope.md) and [also](nope2.md)';
      const a = ['# Title', '', aLine].join('\n');
      const b = '[z](missing-z.md)\n';
      const docsLine = 'Go [z](nope.md)';
      const docs = ['', docsLine].join('\n');
      await writeRel(root, 'docs/a.md', docs);
      await writeRel(root, 'b.md', b);
      await writeRel(root, 'a.md', a);

      const result = await runCli([root], root);
      assert.equal(result.code, 1);
      assert.deepEqual(outputLines(result.stderr), [
        `a.md:3:1 missing-file "nope.md"`,
        `a.md:3:${aLine.indexOf('[also]') + 1} missing-file "nope2.md"`,
        `b.md:1:1 missing-file "missing-z.md"`,
        `docs/a.md:2:${docsLine.indexOf('[z]') + 1} missing-file "nope.md"`,
      ]);
      const stdoutLines = outputLines(result.stdout);
      assert.equal(stdoutLines.length, 1);
      assert.equal(stdoutLines.at(-1), '4 broken links in 3 files');
    });
  });

  it('prints the summary and exits 0 when the tree is clean', async () => {
    await withRoot(async (root) => {
      const empty = await runCli([root], root);
      assert.equal(empty.code, 0);
      assert.deepEqual(outputLines(empty.stdout), ['0 broken links in 0 files']);
      assert.deepEqual(outputLines(empty.stderr), []);

      await writeRel(root, 'a.md', '# Hi\n\n[b](b.md#hi)\n');
      await writeRel(root, 'b.md', '# Hi\n');
      const clean = await runCli([root], root);
      assert.equal(clean.code, 0);
      assert.deepEqual(outputLines(clean.stdout), ['0 broken links in 2 files']);
      assert.deepEqual(outputLines(clean.stderr), []);
    });
  });

  it('uses the fixed summary wording for one broken link', async () => {
    await withRoot(async (root) => {
      await writeRel(root, 'a.md', '[x](gone.md)\n');
      const result = await runCli([root], root);
      assert.equal(result.code, 1);
      assert.deepEqual(outputLines(result.stderr), ['a.md:1:1 missing-file "gone.md"']);
      assert.deepEqual(outputLines(result.stdout), ['1 broken links in 1 files']);
    });
  });

  it('exits 2 when given more than one argument', async () => {
    await withRoot(async (first) => {
      await withRoot(async (second) => {
        const result = await runCli([first, second], first);
        assert.equal(result.code, 2);
      });
    });
  });

  it('exits 2 when the folder does not exist', async () => {
    await withRoot(async (root) => {
      const result = await runCli([path.join(root, 'no-such')], root);
      assert.equal(result.code, 2);
    });
  });

  it('defaults to the current directory', async () => {
    await withRoot(async (root) => {
      await writeRel(root, 'a.md', '# Hi\n\n[b](b.md#hi)\n');
      await writeRel(root, 'b.md', '# Hi\n');
      const result = await runCli([], root);
      assert.equal(result.code, 0);
      assert.deepEqual(outputLines(result.stdout), ['0 broken links in 2 files']);
      assert.deepEqual(outputLines(result.stderr), []);
    });
  });
});

describe('main', () => {
  it('returns 0 for a clean folder, 1 for broken links, and 2 for usage or a missing folder', async () => {
    await withRoot(async (root) => {
      await writeRel(root, 'a.md', '# Hi\n\n[b](b.md#hi)\n');
      await writeRel(root, 'b.md', '# Hi\n');
      assert.equal(await main([root]), 0);

      await writeRel(root, 'c.md', '[x](gone.md)\n');
      assert.equal(await main([root]), 1);
    });

    await withRoot(async (first) => {
      await withRoot(async (second) => {
        assert.equal(await main([first, second]), 2);
      });
    });

    await withRoot(async (root) => {
      assert.equal(await main([path.join(root, 'no-such')]), 2);
    });
  });
});

describe('review findings', () => {
  it('reports a broken link nested four spaces under a list item', async () => {
    await withRoot(async (root) => {
      const text = '- Top\n    - [nested](gone.md)\n';
      await writeRel(root, 'a.md', text);
      await expectIssues(root, [
        issueAt('a.md', text, '[nested]', 'gone.md', 'missing-file'),
      ], 1);
    });
  });

  it('reports broken links when an ancestor directory is not listable', async () => {
    await withRoot(async (root) => {
      const outer = path.join(root, 'outer');
      const docs = path.join(outer, 'docs');
      const text = '# T\n\n[x](gone.md)\n';
      await writeRel(root, 'outer/docs/a.md', text);
      await fs.chmod(outer, 0o311);
      try {
        await expectIssues(docs, [
          issueAt('a.md', text, '[x]', 'gone.md', 'missing-file'),
        ], 1);
      } finally {
        await fs.chmod(outer, 0o755);
      }
    });
  });

  it('reports links and reference definitions wrapped onto the next line', async () => {
    await withRoot(async (root) => {
      const text = [
        'See the [installation',
        'guide](gone.md) for details.',
        '',
        'Use [docs] too.',
        '',
        '[docs]:',
        '  gone2.md',
      ].join('\n');
      await writeRel(root, 'a.md', text);
      await expectIssues(root, [
        issueAt('a.md', text, '[installation', 'gone.md', 'missing-file'),
        issueAt('a.md', text, '[docs] too', 'gone2.md', 'missing-file'),
      ], 1);
    });
  });

  it('skips fenced code inside a blockquote', async () => {
    await withRoot(async (root) => {
      const text = [
        '> Example:',
        '>',
        '> ```',
        '> [x](does-not-exist.md)',
        '> ```',
      ].join('\n');
      await writeRel(root, 'a.md', text);
      await expectIssues(root, [], 1);
    });
  });

  it('anchors an ATX heading inside a blockquote', async () => {
    await withRoot(async (root) => {
      const text = [
        '> # Quoted Heading',
        '',
        'Jump to [it](#quoted-heading).',
      ].join('\n');
      await writeRel(root, 'a.md', text);
      await expectIssues(root, [], 1);
    });
  });

  it('finding 6: an outdented line in a list item fence does not silence the rest of the file', async () => {
    await withRoot(async (root) => {
      const text = [
        '# Install',
        '',
        '- Output:',
        '',
        '  ```',
        'diff --git a/x b/x',
        '  ```',
        '',
        'Then [see the guide](gone1.md).',
        '',
        '## More',
        '',
        'Also [this one](gone2.md) and [that one](gone3.md).',
      ].join('\n');
      await writeRel(root, 'a.md', text);
      await expectIssues(root, [
        issueAt('a.md', text, '[see the guide]', 'gone1.md', 'missing-file'),
        issueAt('a.md', text, '[this one]', 'gone2.md', 'missing-file'),
        issueAt('a.md', text, '[that one]', 'gone3.md', 'missing-file'),
      ], 1);
    });
  });

  it('finding 8: an unclosed fence in a list item does not swallow the rest of the file', async () => {
    await withRoot(async (root) => {
      const text = [
        '# Install',
        '',
        '1. Run this:',
        '',
        '   ```sh',
        '   npm i',
        '',
        '## Next section',
        '',
        'See [the guide](gone1.md) and [the notes](gone2.md).',
      ].join('\n');
      await writeRel(root, 'a.md', text);
      await expectIssues(root, [
        issueAt('a.md', text, '[the guide]', 'gone1.md', 'missing-file'),
        issueAt('a.md', text, '[the notes]', 'gone2.md', 'missing-file'),
      ], 1);
    });
  });
});

// SPEC-json.md acceptance criteria. Each fixture is a fresh directory.
const SPEC_USAGE = 'Usage: node src/mdlinks.mjs [--json] [folder]';
const SPEC_MISSING = '/tmp/no-such';

function specIssue(file, line, column, destination, reason) {
  return { file, line, column, destination, reason };
}

function specReport(root, files, issues) {
  return {
    version: 1,
    root,
    files,
    brokenLinks: issues.length,
    issues,
  };
}

function specJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function specUsageDoc() {
  return {
    version: 1,
    error: {
      code: 'usage',
      message: SPEC_USAGE,
    },
  };
}

function assertCli(result, code, stdout, stderr = '') {
  assert.equal(result.code, code);
  assert.equal(result.stdout, stdout);
  assert.equal(result.stderr, stderr);
}

async function writeSpecFixture(root, name) {
  if (name === 'C') {
    await writeRel(root, 'a.md', '# Hi\n\n[b](b.md#hi)\n');
    await writeRel(root, 'b.md', '# Hi\n');
    return;
  }
  if (name === 'B') {
    await writeRel(root, 'a.md', '# Title\n\n[missing](nope.md)\n');
    await writeRel(root, 'docs/guide.md', '# Guide\n');
    await writeRel(
      root,
      'docs/start.md',
      [
        '# Start',
        '',
        'Intro one.',
        '',
        'Intro two.',
        '',
        '## Usage',
        'Start here [guide](guide.md#setup).',
      ].join('\n') + '\n',
    );
    return;
  }
  if (name === 'E') {
    await writeRel(root, 'readme.txt', '');
    await writeRel(root, 'node_modules/a.md', '[x](gone.md)\n');
    await writeRel(root, '.git/x.md', '[x](gone.md)\n');
    return;
  }
  if (name === 'O') {
    await writeRel(root, 'B.md', '[x](gone.md)\n');
    await writeRel(root, 'a.md', '[x](gone.md)\n');
    return;
  }
  if (name === 'K') {
    await writeRel(root, 'a.md', '[x](Foo.md)\n');
    await writeRel(root, 'foo.md', '# Foo\n');
    return;
  }
  if (name === 'N') {
    await writeRel(root, 'caf\u00e9.md', '[x](<say "hi".md>)\n\n[y](a%20b.md)\n');
    return;
  }
  if (name === 'D') {
    await writeRel(root, '-name/a.md', '[x](gone.md)\n');
    return;
  }
  throw new Error(`unknown fixture ${name}`);
}

function docBIssues() {
  return [
    specIssue('a.md', 3, 1, 'nope.md', 'missing-file'),
    specIssue('docs/start.md', 8, 12, 'guide.md#setup', 'missing-anchor'),
  ];
}

async function missingFolderMessage() {
  try {
    await checkFolder(SPEC_MISSING);
  } catch (error) {
    assert.equal(typeof error.message, 'string');
    assert.equal(error.message.includes('\n'), false);
    assert.notEqual(error.message, '');
    return error.message;
  }
  assert.fail('checkFolder should throw for /tmp/no-such');
}

describe('SPEC-json acceptance', () => {
  it('1 C --json $T exits 0 with Doc-C and empty stderr', async () => {
    await withRoot(async (root) => {
      await writeSpecFixture(root, 'C');
      const result = await runCli(['--json', root], root);
      assertCli(result, 0, specJson(specReport(root, 2, [])));
    });
  });

  it('2 B --json $T exits 1 with Doc-B and empty stderr', async () => {
    await withRoot(async (root) => {
      await writeSpecFixture(root, 'B');
      const result = await runCli(['--json', root], root);
      assertCli(result, 1, specJson(specReport(root, 3, docBIssues())));
    });
  });

  it('3 B $T --json exits 1 with Doc-B and empty stderr', async () => {
    await withRoot(async (root) => {
      await writeSpecFixture(root, 'B');
      const result = await runCli([root, '--json'], root);
      assertCli(result, 1, specJson(specReport(root, 3, docBIssues())));
    });
  });

  it('4 B --json --json $T exits 1 with Doc-B and empty stderr', async () => {
    await withRoot(async (root) => {
      await writeSpecFixture(root, 'B');
      const result = await runCli(['--json', '--json', root], root);
      assertCli(result, 1, specJson(specReport(root, 3, docBIssues())));
    });
  });

  it('5 E --json $T exits 0 with files 0 and empty stderr', async () => {
    await withRoot(async (root) => {
      await writeSpecFixture(root, 'E');
      const result = await runCli(['--json', root], root);
      assertCli(result, 0, specJson(specReport(root, 0, [])));
    });
  });

  it('6 C --json with no folder exits 0 with Doc-C and empty stderr', async () => {
    await withRoot(async (root) => {
      await writeSpecFixture(root, 'C');
      const result = await runCli(['--json'], root);
      assertCli(result, 0, specJson(specReport(root, 2, [])));
    });
  });

  it('7 O --json $T exits 1 with B.md before a.md and empty stderr', async () => {
    await withRoot(async (root) => {
      await writeSpecFixture(root, 'O');
      const result = await runCli(['--json', root], root);
      assertCli(result, 1, specJson(specReport(root, 2, [
        specIssue('B.md', 1, 1, 'gone.md', 'missing-file'),
        specIssue('a.md', 1, 1, 'gone.md', 'missing-file'),
      ])));
    });
  });

  it('8 K --json $T exits 1 with case-mismatch and empty stderr', async () => {
    await withRoot(async (root) => {
      await writeSpecFixture(root, 'K');
      const result = await runCli(['--json', root], root);
      assertCli(result, 1, specJson(specReport(root, 2, [
        specIssue('a.md', 1, 1, 'Foo.md', 'case-mismatch'),
      ])));
    });
  });

  it('9 N --json $T exits 1 with raw destinations and empty stderr', async () => {
    await withRoot(async (root) => {
      await writeSpecFixture(root, 'N');
      const result = await runCli(['--json', root], root);
      const stdout = specJson(specReport(root, 1, [
        specIssue('caf\u00e9.md', 1, 1, 'say "hi".md', 'missing-file'),
        specIssue('caf\u00e9.md', 3, 1, 'a%20b.md', 'missing-file'),
      ]));
      assertCli(result, 1, stdout);
      const bytes = Buffer.from(result.stdout, 'utf8');
      assert.equal(bytes[0], 0x7b);
      assert.ok(bytes.includes(Buffer.from([0xc3, 0xa9])));
    });
  });

  it('10 C --json -x $T exits 2 with Doc-U and empty stderr', async () => {
    await withRoot(async (root) => {
      await writeSpecFixture(root, 'C');
      const result = await runCli(['--json', '-x', root], root);
      assertCli(result, 2, specJson(specUsageDoc()));
    });
  });

  it('11 C -x --json $T exits 2 with Doc-U and empty stderr', async () => {
    await withRoot(async (root) => {
      await writeSpecFixture(root, 'C');
      const result = await runCli(['-x', '--json', root], root);
      assertCli(result, 2, specJson(specUsageDoc()));
    });
  });

  it('12 C --json /tmp/no-such $T exits 2 with usage Doc-U and empty stderr', async () => {
    await withRoot(async (root) => {
      await writeSpecFixture(root, 'C');
      const result = await runCli(['--json', SPEC_MISSING, root], root);
      assertCli(result, 2, specJson(specUsageDoc()));
      assert.equal(JSON.parse(result.stdout).error.code, 'usage');
    });
  });

  it('13 --json /tmp/no-such exits 2 with io-error and empty stderr', async () => {
    await withRoot(async (root) => {
      const message = await missingFolderMessage();
      const result = await runCli(['--json', SPEC_MISSING], root);
      assert.equal(result.code, 2);
      assert.equal(result.stderr, '');
      const parsed = JSON.parse(result.stdout);
      assert.deepEqual(Object.keys(parsed), ['version', 'error']);
      assert.deepEqual(Object.keys(parsed.error), ['code', 'message']);
      assert.equal(parsed.version, 1);
      assert.equal(parsed.error.code, 'io-error');
      assert.equal(parsed.error.message, message);
      assert.equal(result.stdout, specJson(parsed));
    });
  });

  it('14 C --json=1 $T exits 2 with empty stdout and the usage line', async () => {
    await withRoot(async (root) => {
      await writeSpecFixture(root, 'C');
      const result = await runCli(['--json=1', root], root);
      assertCli(result, 2, '', `${SPEC_USAGE}\n`);
    });
  });

  it('15 B $T text mode exits 1 with the summary and issue lines', async () => {
    await withRoot(async (root) => {
      await writeSpecFixture(root, 'B');
      const result = await runCli([root], root);
      assertCli(
        result,
        1,
        '2 broken links in 3 files\n',
        'a.md:3:1 missing-file "nope.md"\ndocs/start.md:8:12 missing-anchor "guide.md#setup"\n',
      );
    });
  });

  it('16 /tmp/no-such text mode exits 2 with empty stdout and error.message', async () => {
    await withRoot(async (root) => {
      const message = await missingFolderMessage();
      const result = await runCli([SPEC_MISSING], root);
      assertCli(result, 2, '', `${message}\n`);
    });
  });

  it('17 D --json ./-name exits 1 with the dash-folder root and empty stderr', async () => {
    await withRoot(async (root) => {
      await writeSpecFixture(root, 'D');
      const result = await runCli(['--json', './-name'], root);
      const resolved = path.resolve(root, './-name');
      assertCli(result, 1, specJson(specReport(resolved, 1, [
        specIssue('a.md', 1, 1, 'gone.md', 'missing-file'),
      ])));
    });
  });

  it('18 parseArgs values, jsonReport Doc-B and Doc-C, jsonError io-error', async () => {
    const api = await import('../src/mdlinks.mjs');
    assert.deepEqual(api.parseArgs(['-x', '--json']), {
      json: true,
      folder: '.',
      usage: true,
    });
    assert.deepEqual(api.parseArgs(['--json=1']), {
      json: false,
      folder: '.',
      usage: true,
    });
    assert.deepEqual(api.parseArgs(['--json', 'docs']), {
      json: true,
      folder: 'docs',
      usage: false,
    });

    const withExtra = [
      {
        file: 'a.md',
        line: 3,
        column: 1,
        destination: 'nope.md',
        reason: 'missing-file',
        extra: true,
      },
      specIssue('docs/start.md', 8, 12, 'guide.md#setup', 'missing-anchor'),
    ];
    assert.equal(
      api.jsonReport({ root: '/tmp/t', files: 3, issues: withExtra }),
      specJson(specReport('/tmp/t', 3, docBIssues())),
    );
    assert.equal(
      api.jsonReport({ root: '/tmp/t', files: 2, issues: [] }),
      specJson(specReport('/tmp/t', 2, [])),
    );
    assert.equal(
      api.jsonError('io-error', 'disk'),
      specJson({
        version: 1,
        error: { code: 'io-error', message: 'disk' },
      }),
    );
  });
});
