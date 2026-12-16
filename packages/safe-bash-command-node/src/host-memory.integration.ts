import assert from 'node:assert/strict';
import { resourceUsage } from 'node:process';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

// Also run as a Bun --compile --bytecode --compile-exec-argv=--smol executable:
// its optimizing WASM compiler previously exceeded 1 GiB on these no-ops.
async function main() {
  const fs = createMemoryFuseFileSystem();
  const command = createNodeCommand({ limits: { memoryBytes: 128 * 1024 * 1024 } });
  try {
    for (const args of [['--version'], ['-e', '0']]) {
      for (let iteration = 0; iteration < 12; iteration++) {
        let stderr = '';
        const result = await command.execute({
          command: 'node', args, fs, cwd: '/', env: {}, signal: new AbortController().signal,
          stdin: toByteSource(''), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        const peakMiB = resourceUsage().maxRSS / 1024;
        if (iteration === 0 || iteration === 11) console.log(`${args.join(' ')} invocation ${iteration + 1}: ${peakMiB.toFixed(1)} MiB peak RSS`);
        assert.ok(peakMiB < 640, `Node invocation ${iteration + 1}: ${peakMiB.toFixed(1)} MiB peak RSS`);
      }
    }
  } finally { await fs.destroy(); }
}

void main().catch(error => { console.error(error); process.exitCode = 1; });
