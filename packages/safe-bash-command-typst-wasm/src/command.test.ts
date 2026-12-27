import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { commandRuntimeIdentity, toByteSource, type CommandContext } from 'safe-bash-contracts';
import { createTypstCommand, createTypstCommands, typstCommands, type TypstCommandsOptions } from '../dist/index.js';

import { parseTypstArguments } from './args.js';

async function run(fs: ReturnType<typeof createMemoryFuseFileSystem>, args: string[], stdin = '',
  options: TypstCommandsOptions = {}, overrides: Partial<CommandContext> = {}) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createTypstCommand(options).execute({ command: 'typst', args, fs, cwd: '/', env: {},
    stdin: toByteSource(stdin), stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(5000), ...overrides });
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

test('registers Typst with the shared runtime and validates limits', () => {
  assert.equal(createTypstCommand().name, 'typst');
  assert.equal(createTypstCommand().runtimeIdentity, commandRuntimeIdentity);
  assert.equal(createTypstCommands().length, 1);
  assert.equal(typstCommands().name, 'typst-wasm-commands');
  assert.throws(() => createTypstCommand({ limits: { memoryBytes: 1 } }), /multiple/);
  assert.throws(() => createTypstCommand({ limits: { outputBytes: 0 } }), /limit/);
});

test('compiles real PDFs with bundled text, math and monospace fonts', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const result = await run(fs, ['compile', '-', '-'], '= Hello Typst\n\n*Bold* _italic_ `code` $sum_(i=1)^n i$');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.subarray(0, 5).toString(), '%PDF-');
    assert.ok(result.stdout.length > 5000);
    assert.equal(result.stderr, '');
  } finally { await fs.destroy(); }
});

const formatCases = [
  ['out.svg', 'svg', []], ['out.SVG', 'svg', []], ['out.SvG', 'svg', []],
  ['out.png', 'png', []], ['out.PNG', 'png', []], ['out.PnG', 'png', []],
  ['out.pdf', 'pdf', []], ['out.PDF', 'pdf', []], ['out.other', 'pdf', []],
  ['out.SvG', 'pdf', ['--format=pdf']], ['out.PnG', 'pdf', ['--format', 'pdf']],
  ['out.PNG', 'svg', ['--format', 'svg']], ['out.SVG', 'png', ['--format=png']],
  ['-', 'pdf', []], ['-', 'svg', ['--format=svg']], ['-', 'png', ['--format=png']],
] as const;

test('infers output formats case-insensitively and preserves explicit format arguments', async t => {
  for (const [output, format, options] of formatCases) await t.test(`${output} ${options.join(' ')}`, () => {
    const parsed = parseTypstArguments(['compile', 'main.typ', output, ...options], '/');
    assert.equal(parsed.format, format);
    assert.equal(parsed.output, output === '-' ? '-' : '/' + output);
  });
});

test('writes case-insensitive output formats with native signatures and dimensions', async t => {
  for (const [output, format, options] of formatCases) await t.test(`${output} ${options.join(' ')}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const source = new TextEncoder().encode('#set page(width: 100pt, height: 60pt, margin: 4pt)\nAudit text');
    try {
      await writeFuseFile(fs, '/main.typ', source);
      const result = await run(fs, ['compile', '/main.typ', output, ...options]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      if (output !== '-') assert.equal(result.stdout.length, 0);
      const bytes = output === '-' ? result.stdout : Buffer.from(await readFuseFile(fs, '/' + output));
      if (format === 'svg') {
        assert.equal(bytes.subarray(0, 5).toString(), '<svg ');
        assert.match(bytes.toString(), / width="100pt"/);
        assert.match(bytes.toString(), / height="60pt"/);
        assert.match(bytes.toString(), / viewBox="0 0 100 60"/);
      } else if (format === 'png') {
        assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
        assert.equal(bytes.readUInt32BE(16), 200);
        assert.equal(bytes.readUInt32BE(20), 120);
      } else {
        assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
      }
      assert.deepEqual(await readFuseFile(fs, '/main.typ'), source);
    } finally { await fs.destroy(); }
  });
});

test('compiles PNG to the requested SafeFS path with native default dimensions', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    // Recorded with upstream Typst 0.14.2, --ignore-system-fonts --format png.
    // Release archive SHA-256: a6044cbad2a954deb921167e257e120ac0a16b20339ec01121194ff9d394996d.
    const native = { exitCode: 0, stdout: '', stderr: '', width: 1191, height: 1684 };
    await writeFuseFile(fs, '/input.typ', new TextEncoder().encode('= Audit heading\n\nHello *bold* and _emphasis_.\n\n$ x^2 + y^2 = z^2 $\n'));
    const result = await run(fs, ['compile', '/input.typ', '/out.png', '--format', 'png']);
    assert.equal(result.exitCode, native.exitCode, result.stderr);
    assert.equal(result.stdout.toString(), native.stdout);
    assert.equal(result.stderr, native.stderr);
    const png = Buffer.from(await readFuseFile(fs, '/out.png'));
    assert.deepEqual(png.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    assert.equal(png.readUInt32BE(16), native.width);
    assert.equal(png.readUInt32BE(20), native.height);
    assert.deepEqual([...png.subarray(24, 26)], [8, 6], '8-bit RGBA');
    const compressed: Uint8Array[] = [];
    for (let offset = 8; offset < png.length;) {
      const size = png.readUInt32BE(offset);
      if (png.subarray(offset + 4, offset + 8).toString() === 'IDAT') compressed.push(png.subarray(offset + 8, offset + 8 + size));
      offset += size + 12;
    }
    const pixels = inflateSync(Buffer.concat(compressed));
    assert.equal(pixels.length, native.height * (native.width * 4 + 1));
    // All PNG predictors for the first pixel use zero neighbors.
    assert.deepEqual([...pixels.subarray(1, 5)], [255, 255, 255, 255], 'native default white background');
  } finally { await fs.destroy(); }
});

test('bounds PNG raster memory and output before replacing a SafeFS file', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [limits, source, error] of [
      [{ outputBytes: 1024 }, 'hello', /output limit/],
      [{}, '#set page(width: 100000pt, height: 100000pt)\nhello', /raster memory limit/],
      [{}, 'first\n#pagebreak()\nsecond', /single-page/],
    ] as const) {
      await writeFuseFile(fs, '/out.png', new TextEncoder().encode('keep existing output'));
      let reserved = 0;
      const result = await run(fs, ['compile', '-', '/out.png'], source, { limits }, {
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
      });
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, error);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out.png')), 'keep existing output');
      assert.equal(reserved, 0);
    }
  } finally { await fs.destroy(); }
});

test('resolves local imports, images and default output relative to cwd', async () => {
  const fs = createMemoryFuseFileSystem(), encode = (value: string) => new TextEncoder().encode(value);
  try {
    await mkdirFusePath(fs, '/work');
    await writeFuseFile(fs, '/work/main.typ', encode('#include "part.typ"\n#image("image.svg")'));
    await writeFuseFile(fs, '/work/part.typ', encode('= Local assets'));
    await writeFuseFile(fs, '/work/image.svg', encode('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="red"/></svg>'));
    const result = await run(fs, ['compile', 'main.typ'], '', {}, { cwd: '/work' });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.length, 0);
    assert.equal(Buffer.from(await readFuseFile(fs, '/work/main.pdf')).subarray(0, 5).toString(), '%PDF-');
  } finally { await fs.destroy(); }
});

test('treats --help after the operand separator as a filename', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/--help', new TextEncoder().encode('A document named like an option'));
    const result = await run(fs, ['compile', '--', '--help', '-']);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.subarray(0, 5).toString(), '%PDF-');
  } finally { await fs.destroy(); }
});

// Default PDF names recorded with native Typst 0.14.2, release archive SHA-256:
// a6044cbad2a954deb921167e257e120ac0a16b20339ec01121194ff9d394996d.
// The same stems apply to --format svg and --format png.
for (const [input, stem] of [
  ['.one', '.one'], ['.two', '.two'], ['.pdf', '.pdf'],
  ['.draft.typ', '.draft'], ['plain', 'plain'], ['plain.typ', 'plain'],
]) for (const format of ['pdf', 'svg', 'png']) {
  test(`preserves ${input} when selecting its default ${format} output`, async () => {
    const fs = createMemoryFuseFileSystem();
    const source = new TextEncoder().encode('#set page(width: 100pt, height: 60pt, margin: 4pt)\nAudit text');
    try {
      await writeFuseFile(fs, `/${input}`, source);
      const output = `/${stem}.${format}`;
      await writeFuseFile(fs, output, new TextEncoder().encode('replace existing output'));
      const result = await run(fs, ['compile', `/${input}`, ...(format === 'pdf' ? [] : ['--format', format])]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout.length, 0);
      assert.equal(result.stderr, '');
      assert.deepEqual(await readFuseFile(fs, `/${input}`), source, 'preserves original input bytes');
      const bytes = Buffer.from(await readFuseFile(fs, output));
      if (format === 'pdf') assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
      else if (format === 'svg') assert.match(bytes.toString(), /<svg\b/);
      else assert.deepEqual(bytes.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    } finally { await fs.destroy(); }
  });
}

for (const format of ['pdf', 'svg', 'png']) test(`honors an explicit ${format} output for a dotfile input`, async () => {
  const fs = createMemoryFuseFileSystem();
  const source = new TextEncoder().encode('#set page(width: 100pt, height: 60pt, margin: 4pt)\nAudit text');
  try {
    await writeFuseFile(fs, '/.pdf', source);
    const sentinel = new TextEncoder().encode('keep default destination');
    await writeFuseFile(fs, `/.pdf.${format}`, sentinel);
    const result = await run(fs, ['compile', '/.pdf', 'chosen-output', '--format', format]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.length, 0);
    assert.equal(result.stderr, '');
    assert.deepEqual(await readFuseFile(fs, '/.pdf'), source);
    assert.deepEqual(await readFuseFile(fs, `/.pdf.${format}`), sentinel);
    assert.ok((await readFuseFile(fs, '/chosen-output')).length > 100);
  } finally { await fs.destroy(); }
});

test('queries real document metadata with inputs and field selection', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/input.typ', new TextEncoder().encode('#metadata(sys.inputs.name) <user>'));
    const result = await run(fs, ['query', '/input.typ', '<user>', '--field', 'value', '--input', 'name=café']);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.toString(), '["café"]\n');
    assert.equal(result.stderr, '');
  } finally { await fs.destroy(); }
});

test('matches compact native query JSON for heading bodies and --one', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    // Compact output recorded with native Typst 0.14.2 for the two-heading query.
    for (const [source, options, expected] of [
      ['= First\n\nHello.\n\n= Second\n\nWorld.\n', [], '[{"func":"text","text":"First"},{"func":"text","text":"Second"}]\n'],
      ['= First\n', ['--one'], '{"func":"text","text":"First"}\n'],
      ['No headings.\n', [], '[]\n'],
    ] as const) {
      const result = await run(fs, ['query', '-', 'heading', '--field', 'body', ...options], source);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout.toString(), expected);
      assert.equal(result.stderr, '');
    }
  } finally { await fs.destroy(); }
});

for (const input of ['-', '/doc.typ']) for (const [field, expected, single, missing] of [
  ['body', '{"func":"text","text":"Alpha"}', '= Alpha\n', '#metadata(42)\n'],
  ['value', '42', '#metadata(42)\n', '= Alpha\n'],
] as const) test(`checks selected element count before projecting ${field} from ${input}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const source = '= Alpha\n\n#metadata(42)\n';
  let reserved = 0;
  try {
    for (const [document, one, stdout, count] of [
      [source, true, '', 2],
      [source, false, `[${expected}]\n`, undefined],
      [single, true, `${expected}\n`, undefined],
      [missing, true, '', 0],
    ] as const) {
      const bytes = new TextEncoder().encode(document);
      if (input !== '-') await writeFuseFile(fs, input, bytes);
      const result = await run(fs, ['query', input, 'selector(heading).or(metadata)', '--field', field,
        ...(one ? ['--one'] : [])], input === '-' ? document : '', {}, {
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
      });
      // Native Typst 0.14.2 rejects both selected elements before filtering fields.
      assert.equal(result.exitCode, count === undefined ? 0 : 1, result.stderr);
      assert.equal(result.stdout.toString(), stdout);
      if (count === undefined) assert.equal(result.stderr, '');
      else assert.match(result.stderr, new RegExp(`found ${count}`));
      assert.equal(reserved, 0);
      if (input !== '-') assert.deepEqual(await readFuseFile(fs, input), bytes);
    }
  } finally { await fs.destroy(); }
});

test('preserves query cardinality errors without emitting JSON', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [source, count] of [['No headings.', 0], ['= First\n\n= Second\n', 2]] as const) {
      const result = await run(fs, ['query', '-', 'heading', '--one'], source);
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes(`Expected exactly one query result, found ${count}`), result.stderr);
      assert.equal(result.stdout.length, 0);
    }
  } finally { await fs.destroy(); }
});

test('preserves large integers and escaped string contents in compact query JSON', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const source = '#metadata((9223372036854775807, "café  \\"quote\\"\\n\\t\\\\end")) <user>';
    const value = '[9223372036854775807,"café  \\"quote\\"\\n\\t\\\\end"]';
    for (const one of [false, true]) {
      const result = await run(fs, ['query', '-', '<user>', '--field', 'value', ...(one ? ['--one'] : [])], source);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout.toString(), (one ? value : `[${value}]`) + '\n');
      assert.equal(result.stderr, '');
    }
  } finally { await fs.destroy(); }
});

test('bounds compact query output including UTF-8 and the trailing newline', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const one of [false, true]) {
      const args = ['query', '-', '<user>', '--field', 'value', ...(one ? ['--one'] : [])];
      const expected = one ? '"café"\n' : '["café"]\n';
      const outputBytes = Buffer.byteLength(expected);
      const result = await run(fs, args, '#metadata("café") <user>', { limits: { outputBytes } });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout.toString(), expected);
      assert.equal(result.stderr, '');
      const limited = await run(fs, args, '#metadata("café") <user>', { limits: { outputBytes: outputBytes - 1 } });
      assert.equal(limited.exitCode, 1);
      assert.equal(limited.stdout.length, 0);
      assert.ok(limited.stderr.includes('output limit'), limited.stderr);
    }
  } finally { await fs.destroy(); }
});

test('reports compilation diagnostics and rejects unsupported CLI and remote packages', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [args, source] of [
      [['compile', '-', '-'], '#unknown_function()'],
      [['compile', '-', '-'], '#import "@preview/nonexistent:1.0.0": *'],
      [['watch', 'input.typ'], ''],
      [['compile', 'missing.typ', '--format', 'png'], ''],
      [['compile', '/etc/passwd', '-'], ''],
    ]) {
      const result = await run(fs, args as string[], source as string);
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.length > 0);
      assert.equal(result.stdout.length, 0);
    }
  } finally { await fs.destroy(); }
});

test('distinguishes missing inputs from directories without publishing output', async () => {
  const fs = createMemoryFuseFileSystem();
  // Recorded native Typst 0.14.2: compile --ignore-system-fonts missing.typ output.pdf.
  const native = { exitCode: 1, stdout: '', stderr: 'error: input file not found (searched at missing.typ)\n' };
  try {
    await mkdirFusePath(fs, '/work');
    await mkdirFusePath(fs, '/work/directory.typ');
    for (const action of ['compile', 'query']) {
      const operands = action === 'compile' ? ['/work/output.pdf'] : ['heading'];
      for (const input of ['missing.typ', '/missing.typ', '/etc/passwd']) {
        const missing = await run(fs, [action, input, ...operands], '', {}, { cwd: '/work' });
        assert.equal(missing.exitCode, native.exitCode);
        assert.equal(missing.stdout.toString(), native.stdout);
        const searched = input.startsWith('/') ? input : `/work/${input}`;
        assert.equal(missing.stderr, native.stderr.replace('missing.typ', searched));
      }
      const directory = await run(fs, [action, 'directory.typ', ...operands], '', {}, { cwd: '/work' });
      assert.equal(directory.exitCode, 1);
      assert.equal(directory.stdout.length, 0);
      assert.ok(directory.stderr.includes('is a directory'), directory.stderr);
      await assert.rejects(statFusePath(fs, '/work/output.pdf'), { code: 'ENOENT' });
    }
  } finally { await fs.destroy(); }
});

test('bounds source, output, operations, linear memory and execution time', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [limits, source] of [
      [{ inputBytes: 4 }, 'too much input'], [{ outputBytes: 4 }, 'hello'],
      [{ operations: 1 }, '#include "missing.typ"'], [{ memoryBytes: 65536 }, 'hello'],
      [{ timeoutMs: 30 }, '#while true {}'],
    ] as const) {
      const result = await run(fs, ['compile', '-', '-'], source, { limits });
      assert.equal(result.exitCode, 1, result.stderr);
      assert.match(result.stderr, /limit|memoryBytes|deadline/);
    }
  } finally { await fs.destroy(); }
});

test('bounds the aggregate argument payload before worker allocation', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const result = await run(fs, ['--help', ...Array<string>(8).fill('abcdefgh')], '', { limits: { inputBytes: 32 } });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /argument limit/);
  } finally { await fs.destroy(); }
});

test('propagates output and caller-budget failures and retires memory reservations', async () => {
  const fs = createMemoryFuseFileSystem(), reason = new Error('caller refused output');
  let reserved = 0;
  try {
    await assert.rejects(run(fs, ['compile', '-', '-'], 'hello', {}, {
      stdout: { async write() { throw reason; } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
    }), error => error === reason);
    assert.equal(reserved, 0);
    await assert.rejects(run(fs, ['compile', '-', '-'], 'hello', {}, {
      inputBudget: { maxBytes: 1, check() { throw reason; } },
    }), error => error === reason);
  } finally { await fs.destroy(); }
});

for (const paths of [[], ['/absent'], ['/absent', '/fonts'], ['/fonts']]) {
  test(`matches native optional font search locations: ${JSON.stringify(paths)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    // Recorded with official Typst 0.14.2 and the same bundled fonts:
    // compile /main.typ /out.pdf followed by these --font-path options.
    // Release archive SHA-256: a6044cbad2a954deb921167e257e120ac0a16b20339ec01121194ff9d394996d.
    const native = { exitCode: 0, stderr: '', files: ['fonts', 'main.typ', 'out.pdf'] };
    const source = Buffer.from('#set page(width: 100pt, height: 60pt, margin: 4pt)\nAudit text');
    try {
      await mkdirFusePath(fs, '/fonts');
      await writeFuseFile(fs, '/main.typ', source);
      await writeFuseFile(fs, '/out.pdf', Buffer.from('sentinel'));
      const result = await run(fs, ['compile', '/main.typ', '/out.pdf', ...paths.flatMap(path => ['--font-path', path])]);
      assert.equal(result.exitCode, native.exitCode, result.stderr);
      assert.equal(result.stderr, native.stderr);
      assert.equal(result.stdout.length, 0);
      const pdf = Buffer.from(await readFuseFile(fs, '/out.pdf'));
      assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
      assert.match(pdf.toString('latin1'), /%%EOF\s*$/);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/main.typ')), source);
      assert.deepEqual((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name)).sort(), native.files);
    } finally { await fs.destroy(); }
  });
}

test('embeds custom fonts through recursive, repeated and absent font directories', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/fonts');
    await mkdirFusePath(fs, '/fonts/nested fonts');
    // Rename a bundled TTF in memory so falling back to bundled fonts cannot pass.
    let font = await readFile(new URL('../dist/runtime/DejaVuSansMono.ttf', import.meta.url));
    for (const encoding of ['latin1', 'utf16le'] as const) {
      const original = Buffer.from('DejaVu', encoding), replacement = Buffer.from('TestVu', encoding);
      if (encoding === 'utf16le') { original.swap16(); replacement.swap16(); }
      font = Buffer.from(font.toString('latin1').split(original.toString('latin1')).join(replacement.toString('latin1')), 'latin1');
    }
    await writeFuseFile(fs, '/fonts/nested fonts/custom.TTF', font);
    await writeFuseFile(fs, '/fonts/nested fonts/invalid.ttf', Buffer.from('not a font'));
    for (const paths of [['/fonts'], ['/fonts', '/absent', '/fonts']]) {
      const result = await run(fs, ['compile', '-', '-', ...paths.flatMap(path => ['--font-path', path])],
        '#set text(font: "TestVu Sans Mono")\nCustom font', { limits: { directoryEntries: 3 } });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      assert.match(result.stdout.toString('latin1'), /\/BaseFont \/[A-Z]+\+TestVuSansMono/);
      assert.match(result.stdout.toString('latin1'), /\/FontFile2 \d+ 0 R/);
    }
  } finally { await fs.destroy(); }
});

test('loads caller font directories and enforces the project root', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/fonts');
    await mkdirFusePath(fs, '/work');
    await writeFuseFile(fs, '/fonts/custom.otf', await readFile(new URL('../dist/runtime/LibertinusSerif-Regular.otf', import.meta.url)));
    const result = await run(fs, ['compile', '-', '-', '--font-path', '/fonts'], '#set text(font: "Libertinus Serif")\nCustom font');
    assert.equal(result.exitCode, 0, result.stderr);
    await writeFuseFile(fs, '/work/main.typ', new TextEncoder().encode('#include "../outside.typ"'));
    await writeFuseFile(fs, '/outside.typ', new TextEncoder().encode('Outside'));
    const denied = await run(fs, ['compile', '/work/main.typ', '-']);
    assert.equal(denied.exitCode, 1);
    assert.match(denied.stderr, /outside|root|access/);
    const allowed = await run(fs, ['compile', '/work/main.typ', '-', '--root', '/']);
    assert.equal(allowed.exitCode, 0, allowed.stderr);
  } finally { await fs.destroy(); }
});

for (const stop of ['cancel', 'deadline'] as const) test(`interrupts running Typst loops on ${stop} and releases admitted memory`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error('cancel running Typst');
  let reserved = 0, reading = false;
  const observed = new Proxy(fs, { get(target, key) {
    const value = Reflect.get(target, key, target);
    if ((key === 'readChild' || key === 'read') && typeof value === 'function') return async (...args: any[]) => {
      const bytes = await value.apply(target, args);
      if (!reading) { reading = true; if (stop === 'cancel') setTimeout(() => controller.abort(reason), 20); }
      return bytes;
    };
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  try {
    await writeFuseFile(fs, '/loop.typ', new TextEncoder().encode('#for i in range(1000) { for j in range(1000) { for k in range(1000) { let x = i + j + k } } }'));
    const execution = run(observed, ['compile', '/loop.typ', '-'], '', { limits: { timeoutMs: 300 } }, {
      signal: controller.signal,
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
    });
    if (stop === 'cancel') await assert.rejects(execution, error => error === reason);
    else { const result = await execution; assert.equal(result.exitCode, 1); assert.match(result.stderr, /deadline/); }
    assert.equal(reading, true);
    assert.equal(reserved, 0);
  } finally { await fs.destroy(); }
});
