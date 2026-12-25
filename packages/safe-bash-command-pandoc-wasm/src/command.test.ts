import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Shell } from '@poe-platform/safe-bash/shell';
import { createMemoryFuseFileSystem, createReadOnlyFuseFileSystem } from '@poe-code/safe-fs/core';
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

test('resolves relative and absolute paths from the real shell cwd and PWD', async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: '/workspace' });
  shell.use(pandocCommands({ replace: true }));
  try {
    await mkdirFusePath(fs, '/workspace');
    await mkdirFusePath(fs, '/workspace/nested');
    await writeFuseFile(fs, '/workspace/input.md', new TextEncoder().encode('# Hello\n'));
    await writeFuseFile(fs, '/input.md', new TextEncoder().encode('# Wrong root\n'));
    for (const command of [
      'pandoc -f markdown -t html input.md',
      'pandoc -f markdown -t html /workspace/input.md',
      'unset PWD; pandoc -f markdown -t html input.md',
      'PWD=/ pandoc -f markdown -t html input.md',
      'cd nested; pandoc -f markdown -t html ../input.md',
      'cd /; pandoc -f markdown -t html /workspace/input.md',
      'cd /; pandoc -f markdown -t html workspace/input.md',
    ]) await t.test(command, async () => {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      assert.equal(result.stdout, '<h1 id="hello">Hello</h1>\n');
    });
    const result = await shell.exec('pandoc -f markdown -t html input.md -o output.html');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/workspace/output.html')), '<h1 id="hello">Hello</h1>\n');
  } finally { await shell.dispose(); await fs.destroy(); }
});

test('non-root cwd keeps the supplied filesystem read-only', async () => {
  const backing = createMemoryFuseFileSystem();
  const fs = createReadOnlyFuseFileSystem(backing);
  const shell = new Shell({ fs, cwd: '/workspace' });
  shell.use(pandocCommands());
  try {
    await mkdirFusePath(backing, '/workspace');
    await writeFuseFile(backing, '/workspace/input.md', new TextEncoder().encode('# Hello\n'));
    const read = await shell.exec('pandoc -f markdown -t html input.md');
    assert.equal(read.exitCode, 0, read.stderr);
    assert.equal(read.stdout, '<h1 id="hello">Hello</h1>\n');
    for (const output of ['input.md', '/workspace/input.md']) {
      const result = await shell.exec(`pandoc -f markdown -t html input.md -o ${output}`);
      assert.notEqual(result.exitCode, 0);
      assert.ok(result.stderr.length > 0);
    }
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, '/workspace/input.md')), '# Hello\n');
  } finally { await shell.dispose(); await fs.destroy(); await backing.destroy(); }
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
    const recovered = await run(fs, ['-f', 'markdown', '-t', 'plain'], 'after cancellation');
    assert.equal(recovered.exitCode, 0, recovered.stderr);
    assert.equal(recovered.stdout.toString(), 'after cancellation\n');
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

test('reused worker code keeps Lua globals, file handles, filesystems and environments invocation-local', async () => {
  const plugin = pandocCommands({ replace: true });
  for (const value of ['first', 'second']) {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: '/' });
    shell.use(plugin);
    try {
      await writeFuseFile(fs, '/input.md', new TextEncoder().encode(value));
      await writeFuseFile(fs, '/filter.lua', new TextEncoder().encode(
        'assert(leaked == nil); leaked = assert(io.open("input.md", "r")); io.stderr:write(os.getenv("MARKER"))'));
      const result = await shell.exec(`MARKER=${value} pandoc -f markdown -t html --lua-filter filter.lua input.md`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, `<p>${value}</p>\n`);
      assert.equal(result.stderr, value);
    } finally { await shell.dispose(); await fs.destroy(); }
  }
});
