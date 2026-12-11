import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Shell } from '@poe-platform/safe-bash';
import { createMemoryFuseFileSystem } from '@poe-platform/safe-fs/core';
import { rubyCommands } from '@poe-platform/safe-bash/commands/ruby';

if (process.argv[2] !== '--runtime') {
  // Bound the entire process: a broken WASM interrupt can block its event loop.
  for (const runtime of [process.execPath, 'bun']) {
    const { stdout, stderr } = await promisify(execFile)(runtime, [fileURLToPath(import.meta.url), '--runtime'], { timeout: 20_000 });
    process.stdout.write(stdout);
    process.stderr.write(stderr);
  }
} else {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(rubyCommands({ limits: { timeoutMs: 2500 } }));
  let abortTimer;
  try {
    const deadline = await shell.exec(`ruby -e 'STDOUT.sync = true; puts "armed"; loop {}'`);
    assert.equal(deadline.stdout, 'armed\n');
    assert.equal(deadline.exitCode, 1);
    assert.match(deadline.stderr, /deadline/);

    const controller = new AbortController();
    const reason = new Error('cancel installed Ruby loop');
    let started = false;
    await assert.rejects(shell.exec(`ruby -e 'STDOUT.sync = true; puts "armed"; loop {}'`, {
      signal: controller.signal,
      stdout: { async write() {
        started = true;
        abortTimer = setTimeout(() => controller.abort(reason), 20);
      } },
    }), error => error === reason);
    assert.ok(started, 'cancel only after the interpreter starts');
    const recovered = await shell.exec("ruby -e 'puts 42'");
    assert.equal(recovered.exitCode, 0, recovered.stderr);
    assert.equal(recovered.stdout, '42\n');
  } finally { clearTimeout(abortTimer); await shell.dispose(); await fs.destroy(); }
  console.log('Packed Ruby deadline, cancellation and recovery passed on ' + (process.versions.bun ? 'Bun' : 'Node'));
}
