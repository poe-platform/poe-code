import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from 'safe-bash-contracts';
import { createTypstCommand } from '../dist/index.js';
import { parseTypstArguments } from './args.js';

// Recorded native Typst 0.14.2, --ignore-system-fonts, --format svg.
// Release binary SHA-256: 3ac6b84150c50a694d44134dc201624fbdc44f705b9992124a13474ddf8c6413.
const native = { exitCode: 0, stdout: '', stderr: '' };
const source = '= Audit heading\n\nHello *bold* and _emphasis_.\n\n$ x^2 + y^2 = z^2 $\n';
// Native SVG geometry for the same source with a fixed page and two-column table.
const geometry = { width: 240, height: 200, verticalEdges: [35.751, 35.751, 35.751], horizontalEdges: [141, 141, 141],
  columnOffsets: [0, 60, 140], rowOffsets: [0, 17.238, 34.751] };

test('preserves recorded native SVG page fills and content pixels', async t => {
  // Typst 0.14.2 Linux musl release archive SHA-256:
  // a6044cbad2a954deb921167e257e120ac0a16b20339ec01121194ff9d394996d.
  // Native SVGs rendered by librsvg 2.58.0 at 80 x 60; RGBA sampled at
  // (60, 40) on the page and (5, 5) inside the blue rectangle.
  const runtime = await import(new URL('../dist/runtime/raster.mjs', import.meta.url).href);
  const module = await WebAssembly.compile(await readFile(new URL('../dist/runtime/raster.wasm', import.meta.url)));
  runtime.initialize(new WebAssembly.Instance(module, runtime.createImports()), module);
  const command = createTypstCommand();
  for (const [fill, background] of [
    ['', [255, 255, 255, 255]],
    ['auto', [255, 255, 255, 255]],
    ['white', [255, 255, 255, 255]],
    ['red', [255, 65, 54, 255]],
    ['none', [0, 0, 0, 0]],
    ['rgb("#00000000")', [0, 0, 0, 0]],
    ['rgb("#ff000080")', [255, 0, 0, 128]],
  ] as const) {
    for (const empty of [false, true]) for (const output of ['file', 'stdout']) await t.test(`${fill || 'default'} ${empty ? 'empty' : 'with content'} via ${output}`, async () => {
      const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      try {
        const source = `#set page(width: 40pt, height: 30pt, margin: 0pt${fill ? `, fill: ${fill}` : ''})\n`
          + (empty ? '' : '#rect(width: 8pt, height: 8pt, fill: blue, stroke: none)');
        await writeFuseFile(fs, '/main.typ', new TextEncoder().encode(source));
        const result = await command.execute({ command: 'typst',
          args: output === 'file' ? ['compile', '/main.typ', '/out.svg'] : ['compile', '-', '-', '--format=svg'],
          fs, cwd: '/', env: {}, stdin: toByteSource(output === 'stdout' ? source : ''),
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(5000) });
        assert.equal(result.exitCode, native.exitCode, Buffer.concat(stderr).toString());
        assert.equal(Buffer.concat(stderr).toString(), native.stderr);
        if (output === 'file') assert.equal(Buffer.concat(stdout).toString(), native.stdout);
        const svg = output === 'file' ? new TextDecoder().decode(await readFuseFile(fs, '/out.svg')) : Buffer.concat(stdout).toString();
        assert.match(svg, / width="40pt"/);
        assert.match(svg, / height="30pt"/);
        assert.match(svg, / viewBox="0 0 40 30"/);
        const raster = new runtime.Rasterizer(svg, JSON.stringify({ fitTo: { mode: 'width', value: 80 } }));
        try {
          const image = raster.render();
          try {
            assert.equal(image.width, 80);
            assert.equal(image.height, 60);
            const pixels: Uint8Array = image.pixels;
            const pixel = (x: number, y: number) => {
              const rgba = [...pixels.subarray((y * 80 + x) * 4, (y * 80 + x) * 4 + 4)];
              // resvg exposes premultiplied RGBA; native samples use straight RGBA.
              return rgba.map((value, index) => index < 3 && rgba[3] ? Math.round(value * 255 / rgba[3]) : value);
            };
            assert.deepEqual(pixel(60, 40), background);
            assert.deepEqual(pixel(5, 5), empty ? background : [0, 116, 217, 255]);
          } finally { image.free(); }
        } finally { raster.free(); }
      } finally { await fs.destroy(); }
    });
  }
});

test('selects SVG from --format or the output extension and honors explicit PDF', () => {
  for (const [args, format, output] of [
    [['compile', 'input.typ', '--format', 'svg'], 'svg', '/input.svg'],
    [['compile', 'input.typ', 'result.svg'], 'svg', '/result.svg'],
    [['compile', '-', '-', '--format=svg'], 'svg', '-'],
    [['compile', 'input.typ', 'result.svg', '--format=pdf'], 'pdf', '/result.svg'],
    [['compile', 'input.typ'], 'pdf', '/input.pdf'],
  ] as const) {
    const parsed = parseTypstArguments(args, '/');
    assert.equal(parsed.format, format);
    assert.equal(parsed.output, output);
  }
  assert.throws(() => parseTypstArguments(['query', 'input.typ', 'heading', '--format=svg'], '/'), /Unsupported query format/);
});

test('preserves native SVG page size, text, math and table geometry on stdout', async () => {
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [];
  try {
    const result = await createTypstCommand().execute({ command: 'typst',
      args: ['compile', '-', '-', '--format=svg'], fs, cwd: '/', env: {},
      stdin: toByteSource('#set page(width: 240pt, height: 200pt, margin: 20pt)\n' + source
        + '\n#table(columns: (60pt, 80pt), inset: 5pt, [Name], [Value], [Alpha], [$x^2$])\n'),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }, signal: AbortSignal.timeout(5000) });
    assert.equal(result.exitCode, native.exitCode);
    const svg = Buffer.concat(stdout).toString();
    const root = svg.slice(0, svg.indexOf('>'));
    for (const name of ['width', 'height'] as const) {
      const value = root.split(` ${name}="`)[1]!.split('"')[0]!;
      assert.ok(value.endsWith('pt'), `${name} must retain native point units`);
      assert.equal(Number.parseFloat(value), geometry[name]);
    }
    assert.deepEqual(root.split('viewBox="')[1]!.split('"')[0]!.split(' ').map(Number), [0, 0, geometry.width, geometry.height]);
    assert.deepEqual([...svg.matchAll(/d="M 0 0 L 0 ([\d.]+) "/g)].map(match => Number(match[1])), geometry.verticalEdges);
    assert.deepEqual([...svg.matchAll(/d="M 0 0 L ([\d.]+) 0 "/g)].map(match => Number(match[1])), geometry.horizontalEdges);
    for (const x of geometry.columnOffsets) assert.ok(svg.includes(`translate(${x.toFixed(3)},-0.500)`));
    for (const y of geometry.rowOffsets) assert.ok(svg.includes(`translate(-0.500,${y.toFixed(3)})`));
    for (const text of ['Audit heading', 'Hello', 'bold', 'emphasis', 'Name', 'Value', 'Alpha']) assert.ok(svg.includes(text), text);
    for (const text of ['𝑥', '𝑦', '𝑧', '2', '+', '=']) assert.ok(svg.includes(`>${text}<`), text);
  } finally { await fs.destroy(); }
});

test('compiles the recorded native SVG example into supplied SafeFS', async () => {
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, '/input.typ', new TextEncoder().encode(source));
    const result = await createTypstCommand().execute({ command: 'typst',
      args: ['compile', '/input.typ', '/out.svg', '--format', 'svg'], fs, cwd: '/', env: {},
      stdin: toByteSource(''), stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(5000) });
    assert.deepEqual({ ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() }, native);
    const svg = new TextDecoder().decode(await readFuseFile(fs, '/out.svg'));
    const viewBox = svg.split('viewBox="')[1]!.split('"')[0]!.split(' ').map(Number);
    // Native A4 dimensions in points; the web renderer rounds its viewport up.
    assert.ok(Math.abs(viewBox[2]! - 595.2755905511812) < 0.001);
    assert.ok(Math.abs(viewBox[3]! - 841.8897637795276) < 0.001);
    assert.ok(svg.startsWith('<svg'), 'output must be SVG, not the compiler vector archive');
    assert.ok(svg.includes('http://www.w3.org/2000/svg'));
    assert.ok(svg.includes('<path'), 'font outlines must be embedded');
    assert.ok(svg.endsWith('</svg>'));
    assert.ok(!svg.includes('<script'), 'static output must not include renderer scripts');
  } finally { await fs.destroy(); }
});

test('bounds SVG file output without replacing an existing file', async () => {
  const fs = createMemoryFuseFileSystem(), stderr: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, '/out.svg', new TextEncoder().encode('keep existing output'));
    const result = await createTypstCommand({ limits: { outputBytes: 1024 } }).execute({ command: 'typst',
      args: ['compile', '-', '/out.svg'], fs, cwd: '/', env: {}, stdin: toByteSource(source),
      stdout: { async write() { assert.fail('SVG must go to its SafeFS output path'); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(5000) });
    assert.equal(result.exitCode, 1);
    assert.match(Buffer.concat(stderr).toString(), /output limit/);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out.svg')), 'keep existing output');
  } finally { await fs.destroy(); }
});

test('cancels SVG compilation and releases admitted memory', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error('cancel SVG');
  let reserved = 0;
  try {
    const execution = createTypstCommand().execute({ command: 'typst',
      args: ['compile', '-', '-', '--format=svg'], fs, cwd: '/', env: {},
      stdin: (async function* () {
        setTimeout(() => controller.abort(reason), 100);
        yield new TextEncoder().encode('#for i in range(1000) { for j in range(1000) { for k in range(1000) { let x = i + j + k } } }');
      })(),
      stdout: { async write() { assert.fail('cancelled SVG must not publish output'); } },
      stderr: { async write() {} }, signal: controller.signal,
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } } });
    await assert.rejects(async () => execution, error => error === reason);
    assert.equal(reserved, 0);
  } finally { await fs.destroy(); }
});
