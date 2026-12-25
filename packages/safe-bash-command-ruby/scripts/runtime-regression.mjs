import assert from 'node:assert/strict';
import { createMemoryFuseFileSystem, createMountFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, readFuseFile, writeFuseFile, resolveFusePath } from '@poe-code/safe-fs/runtime-core';
import { createRubyCommand } from '../dist/index.js';

const encoder = new TextEncoder(), decoder = new TextDecoder();
const memory = createMemoryFuseFileSystem();
async function execute(code, { command = createRubyCommand(), fs = memory, controller = new AbortController(), onOutput, stdin = (async function* () {})() } = {}) {
  let stdout = '', stderr = '', cleanup;
  try {
    const result = await command.execute({ command: 'ruby', args: ['-e', code], cwd: '/', env: {}, fs,
      signal: controller.signal, stdin,
      stdout: { async write(bytes) { stdout += decoder.decode(bytes); await onOutput?.(stdout); } },
      stderr: { async write(bytes) { stderr += decoder.decode(bytes); } },
      registerCleanup(close) { cleanup = close; },
    });
    return { ...result, stdout, stderr };
  } finally { await cleanup?.(); }
}

try {
  // Rescue and ensure must not catch or postpone host interruption.
  const loop = '$stdout.sync=true; puts "loop-started"; begin; loop {}; rescue Exception; retry; ensure; loop {}; end';
  const scenario = process.argv[2];
  assert.ok(['deadline', 'abort', 'threads', 'filesystem', 'stdin', 'shared', 'repeated'].includes(scenario));
  if (scenario === 'deadline') {
    const deadline = await execute(loop, { command: createRubyCommand({ limits: { timeoutMs: 3000 } }) });
    assert.equal(deadline.exitCode, 1);
    // The deadline includes compilation and startup; a busy host can expire it
    // before Ruby reaches the loop. The abort scenario verifies a running loop.
    assert.ok(deadline.stderr.includes('deadline exceeded'));
  }

  if (scenario === 'abort' || scenario === 'threads') {
    const controller = new AbortController(), reason = new Error('caller cancellation');
    let timer;
    try {
      await assert.rejects(execute(scenario === 'threads' ? `Thread.new { ${loop} }.join` : loop, { controller, onOutput(output) {
        if (output.includes('loop-started') && !timer) timer = setTimeout(() => controller.abort(reason), 50);
      } }), error => error === reason);
    } finally { clearTimeout(timer); }
  }

  if (scenario === 'filesystem') {
    await writeFuseFile(memory, '/blocked', encoder.encode('pending'));
    let blocked = false, released = false;
    const io = new AbortController(), ioReason = new Error('cancel filesystem read');
    const blockedFs = { ...memory,
      async read(_ino, _fh, _buffer, _offset, options) {
        blocked = true;
        return new Promise((_resolve, reject) => {
          options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
          io.abort(ioReason);
        });
      },
      async release(...args) { released = true; return memory.release(...args); },
    };
    await assert.rejects(execute('File.read("/blocked")', { fs: blockedFs, controller: io }), error => error === ioReason);
    assert.ok(blocked && released, 'outstanding filesystem read is cancelled and its handle released');
  }

  if (scenario === 'stdin') {
    const input = new AbortController(), inputReason = new Error('cancel stdin');
    let returned = false;
    const stdin = { [Symbol.asyncIterator]() { return {
      next: () => new Promise((_resolve, reject) => {
        input.signal.addEventListener('abort', () => reject(inputReason), { once: true });
        input.abort(inputReason);
      }),
      async return() { returned = true; return { done: true }; },
    }; } };
    await assert.rejects(execute('STDIN.read', { controller: input, stdin }), error => error === inputReason);
    assert.ok(returned);
  }

  if (scenario === 'shared') {
    const source = createMemoryFuseFileSystem();
    await writeFuseFile(source, '/target.rb', encoder.encode('selected source'));
    await mkdirFusePath(source, '/unused');
    const target = await resolveFusePath(source, '/target.rb');
    let reads = 0;
    const remote = { ...source,
      async readdir() { throw new Error('Unrequested repository enumeration'); },
      async read(...args) { assert.equal(args[0], target.ino); reads++; return source.read(...args); },
    };
    const fs = createMountFuseFileSystem([
      { path: '/', core: memory, readOnly: false },
      { path: '/source', core: remote, readOnly: true },
    ]);
    process.env.RUBY_HOST_SECRET_SENTINEL = 'host only';
    const command = createRubyCommand();
    try {
      let observed = false, ready = false;
      const shared = await execute(`
$stdout.sync=true; require "json"; puts "ready"
puts File.read("/source/target.rb")
File.write("/shared", "ruby write"); puts "written"; puts File.read("/shared")
begin; File.write("/source/target.rb", "changed"); rescue Errno::EROFS; puts "readonly"; end
puts JSON.generate([6*7, File.exist?("/etc/passwd"), ENV.key?("RUBY_HOST_SECRET_SENTINEL")])
`, { command, fs, async onOutput(output) {
        if (!ready && output.includes('ready')) { assert.equal(reads, 0); ready = true; }
        if (!observed && output.includes('written')) {
          assert.equal(decoder.decode(await readFuseFile(fs, '/shared')), 'ruby write');
          await writeFuseFile(fs, '/shared', encoder.encode('host write'));
          observed = true;
        }
      } });
      assert.equal(shared.exitCode, 0, shared.stderr);
      // Leave room for the other language runtimes in a 2 GiB host process.
      // Bun on macOS reports ru_maxrss in bytes; Node reports KiB.
      const peakBytes = process.resourceUsage().maxRSS * (process.versions.bun && process.platform === 'darwin' ? 1 : 1024);
      assert.ok(peakBytes < 1024 ** 3, 'tiny Ruby workload must stay below 1 GiB RSS');
      assert.equal(shared.stdout, 'ready\nselected source\nwritten\nhost write\nreadonly\n[42,false,false]\n');
      assert.ok(ready && observed && reads > 0);
      assert.equal(decoder.decode(await readFuseFile(source, '/target.rb')), 'selected source');
    } finally {
      delete process.env.RUBY_HOST_SECRET_SENTINEL;
      await fs.destroy(); await target.forget(); await source.destroy();
    }
  }
  if (scenario === 'repeated') {
    const isolated = createMemoryFuseFileSystem();
    const command = createRubyCommand();
    let opened = 0, released = 0;
    try {
      for (const [iteration, core] of [memory, isolated].entries()) {
        await writeFuseFile(core, '/owned', encoder.encode('initial'));
        const fs = { ...core,
          async open(...args) { const result = await core.open(...args); opened++; return result; },
          async release(...args) { await core.release(...args); released++; },
        };
        const result = await execute(`
puts defined?($private_state) || "fresh"; $private_state = 42
puts File.exist?("/private"); Dir.mkdir("/private")
$held = File.open("/owned", "w"); $held.write("${iteration}"); $held.flush
exit ${iteration}
`, { command, fs });
        assert.deepEqual(result, { exitCode: iteration, stdout: 'fresh\nfalse\n', stderr: '' });
        assert.equal(decoder.decode(await readFuseFile(core, '/owned')), String(iteration));
        assert.ok(opened > iteration);
        assert.equal(released, opened, 'command completion releases every owned filesystem handle');
      }
    } finally { await isolated.destroy(); }
  }
  console.log(`Ruby ${scenario} passed`);
} finally { await memory.destroy(); }
