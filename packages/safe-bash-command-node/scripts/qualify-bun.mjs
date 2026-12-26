// On-demand host qualification. Run each workload in a fresh host process.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { Shell } from '@poe-platform/safe-bash';
import { nodeCommands } from '@poe-platform/safe-bash/commands/node/quickjs';
import { createMemoryFuseFileSystem } from '@poe-platform/safe-fs/core';
import { readFuseFile } from '@poe-platform/safe-fs/runtime-core';

const workload = process.argv[2];
assert.ok(['loop', 'zip'].includes(workload), 'Usage: qualify-bun.mjs loop|zip');
const libraries = workload === 'zip'
  ? [(await import('@poe-platform/safe-bash-node-libraries/jszip')).default] : [];
const source = workload === 'loop'
  ? 'let n=0; for(let i=0;i<1000000;i++) n=(n+i)|0; console.log(n);'
  : `const JSZip = require("jszip");
     const zip = new JSZip();
     for (let i=0;i<64;i++) zip.file("entry-"+i+".txt", "payload-"+i+"\\n");
     require("fs").writeFileSync("/result.zip", await zip.generateAsync({type:"uint8array", compression:"DEFLATE"}));
     console.log(64);`;
const rows = [];
for (let trial = 0; trial < 8; trial++) {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(nodeCommands({
    replace: true, libraries, limits: { operations: 100_000, timeoutMs: 10_000 },
  }));
  let hostTurns = 0;
  const heartbeat = setInterval(() => hostTurns++, 5);
  try {
    const start = performance.now();
    const result = await shell.exec(`node ${workload === 'zip' ? '--input-type=module ' : ''}-e '${source}'`, {
      signal: AbortSignal.timeout(10_000),
    });
    const ms = performance.now() - start;
    clearInterval(heartbeat);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.equal(result.stdout, workload === 'loop' ? '1783293664\n' : '64\n');
    assert.ok(hostTurns > 0, 'Guest CPU work must yield to host timers');
    if (workload === 'zip') {
      // Check every entry with an independent reader, outside the timed command.
      const checked = spawnSync('python3', ['-c', `
import io, sys, zipfile
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as archive:
    assert sorted(archive.namelist()) == sorted(f"entry-{i}.txt" for i in range(64))
    assert archive.testzip() is None
    for i in range(64):
        assert archive.read(f"entry-{i}.txt") == f"payload-{i}\\n".encode()
`], { input: await readFuseFile(fs, '/result.zip'), encoding: 'utf8' });
      assert.ifError(checked.error);
      assert.equal(checked.status, 0, checked.stderr);
    }
    rows.push({ trial: trial + 1, ms: Math.round(ms), hostTurns });
  } finally {
    clearInterval(heartbeat);
    try { await shell.dispose(); } finally { await fs.destroy(); }
  }
}
console.log(JSON.stringify({
  host: process.versions.bun ? `Bun ${process.versions.bun}` : `Node ${process.versions.node}`,
  useOMGJIT: process.env.BUN_JSC_useOMGJIT ?? 'default', workload, rows,
}, null, 2));
