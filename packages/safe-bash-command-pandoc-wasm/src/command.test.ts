import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { commandRuntimeIdentity, toByteSource, type CommandContext } from 'safe-bash-contracts';
import { createPandocCommand, createPandocCommands, pandocCommands, type PandocCommandsOptions } from '../dist/index.js';

async function run(fs: ReturnType<typeof createMemoryFuseFileSystem>, args: string[], stdin = '',
  options: PandocCommandsOptions = {}, overrides: Partial<CommandContext> = {}) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createPandocCommand(options).execute({ command: 'pandoc', args, fs, cwd: '/', env: {},
    stdin: toByteSource(stdin), stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(5000), ...overrides });
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

test('registers upstream command name and runtime identity, and validates limits', () => {
  assert.equal(createPandocCommand().name, 'pandoc');
  assert.equal(createPandocCommand().runtimeIdentity, commandRuntimeIdentity);
  assert.equal(createPandocCommands().length, 1);
  assert.equal(pandocCommands().name, 'pandoc-wasm-commands');
  assert.throws(() => createPandocCommand({ limits: { memoryBytes: 1 } }), /multiple/);
  assert.throws(() => createPandocCommand({ limits: { outputBytes: 0 } }), /limit/);
});

test('real Pandoc CLI reads stdin, preserves Unicode and reports upstream version', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const version = await run(fs, ['--version']);
    assert.equal(version.exitCode, 0, version.stderr);
    assert.match(version.stdout.toString(), /^pandoc 3\.15\n/);
    const result = await run(fs, ['-f', 'markdown', '-t', 'html'], '# café 😀\n\n**bold**');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout.toString(), /<h1[^>]*>café 😀<\/h1>/);
    assert.match(result.stdout.toString(), /<strong>bold<\/strong>/);
  } finally { await fs.destroy(); }
});

test('uses cwd, defaults, templates and binary documents entirely within supplied SafeFS', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/work');
    await writeFuseFile(fs, '/work/input.md', new TextEncoder().encode('# Report\n\nHello **Pandoc**.'));
    await writeFuseFile(fs, '/work/defaults.yaml', new TextEncoder().encode('from: markdown\nto: html\nstandalone: true\ntemplate: template.html\n'));
    await writeFuseFile(fs, '/work/template.html', new TextEncoder().encode('<main>$body$</main>'));
    const result = await run(fs, ['--defaults', 'defaults.yaml', 'input.md', '-o', 'out.html'], '', {}, { cwd: '/work' });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(new TextDecoder().decode(await readFuseFile(fs, '/work/out.html')), /<main>.*Report/s);
    const docx = await run(fs, ['-f', 'markdown', '-t', 'docx', '/work/input.md', '-o', '/work/out.docx']);
    assert.equal(docx.exitCode, 0, docx.stderr);
    assert.equal(Buffer.from(await readFuseFile(fs, '/work/out.docx')).subarray(0, 2).toString(), 'PK');
    const back = await run(fs, ['-f', 'docx', '-t', 'plain', '/work/out.docx']);
    assert.equal(back.exitCode, 0, back.stderr);
    assert.match(back.stdout.toString(), /Hello Pandoc/);
  } finally { await fs.destroy(); }
});

test('fails for missing files, unknown options and unavailable subprocesses', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const args of [['/etc/passwd'], ['--not-a-pandoc-option'], ['-f', 'markdown', '-t', 'html', '--filter', '/host-filter']]) {
      const result = await run(fs, args, 'text');
      assert.notEqual(result.exitCode, 0);
      assert.ok(result.stderr.length > 0);
    }
  } finally { await fs.destroy(); }
});

test('bounds input, output, file writes, operations and memory', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [limits, args, input] of [
      [{ fileBytes: 4 }, ['-f', 'markdown', '-t', 'html'], 'too much input'],
      [{ outputBytes: 4 }, ['--version'], ''],
      [{ fileBytes: 4 }, ['-f', 'markdown', '-t', 'html', '-o', '/out'], 'a'],
      [{ operations: 1 }, ['--version'], ''],
      [{ memoryBytes: 65536 }, ['--version'], ''],
    ] as const) {
      const result = await run(fs, [...args], input, { limits });
      assert.equal(result.exitCode, 1, result.stderr);
      assert.match(result.stderr, /limit|memoryBytes/);
    }
  } finally { await fs.destroy(); }
});

test('propagates cancellation and output failure, then remains usable', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const aborted = new AbortController(), reason = new Error('cancelled by caller');
    aborted.abort(reason);
    await assert.rejects(run(fs, ['--version'], '', {}, { signal: aborted.signal }), error => error === reason);
    const outputError = new Error('closed output');
    await assert.rejects(run(fs, ['--version'], '', {}, { stdout: { async write() { throw outputError; } } }), error => error === outputError);
    const result = await run(fs, ['-f', 'markdown', '-t', 'plain'], 'recovered');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.toString(), 'recovered\n');
  } finally { await fs.destroy(); }
});

test('cancels a running Lua filter and releases caller memory', async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error('stop running filter');
  let reserved = 0;
  try {
    await writeFuseFile(fs, '/loop.lua', new TextEncoder().encode('io.stderr:write("ready"); io.stderr:flush(); while true do end'));
    await assert.rejects(run(fs, ['-f', 'markdown', '-t', 'html', '--lua-filter', '/loop.lua'], 'text', {}, {
      signal: controller.signal,
      stderr: { async write(bytes) {
        if (!bytes.length) return;
        assert.equal(new TextDecoder().decode(bytes), 'ready');
        // Let the worker enter its pure Wasm loop before cancelling it.
        setTimeout(() => controller.abort(reason), 10);
      } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
    }), error => error === reason);
    assert.equal(reserved, 0);
  } finally { await fs.destroy(); }
});

test('preserves caller input-budget failures for files and streams', async () => {
  const fs = createMemoryFuseFileSystem(), reason = new Error('caller input limit');
  try {
    await writeFuseFile(fs, '/in.md', new TextEncoder().encode('input'));
    for (const input of [[], ['/in.md']]) {
      await assert.rejects(run(fs, ['-f', 'markdown', '-t', 'plain', ...input], 'input', {}, {
        inputBudget: { maxBytes: 1, check() { throw reason; } },
      }), error => error === reason);
    }
  } finally { await fs.destroy(); }
});
