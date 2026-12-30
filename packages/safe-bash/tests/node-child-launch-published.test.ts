import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, writeFuseFile} from "@poe-code/safe-fs/core";
import {Shell} from "../src/shell/index.js";
import {nodeCommands} from "../src/commands/node/index.js";
import {standardCommands} from "../src/commands/index.js";

test("bundled Node distinguishes missing executables from launched children", {timeout: 15000}, async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs}).use(standardCommands()).use(nodeCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/child.cjs", new TextEncoder().encode(`
    const cp = require('child_process');
    try { cp.execFileSync('./missing/tool'); }
    catch (error) { console.log('sync', error.code, error.status); }
    cp.execFile('missing-tool', (error, out, err) => {
      console.log('callback', error.code, JSON.stringify([out, err]));
      const child = cp.spawn('./missing-tool');
      child.on('spawn', () => console.log('unexpected spawn'));
      child.on('exit', () => console.log('unexpected exit'));
      child.on('error', error => console.log('error', error.code));
      child.on('close', (code, signal) => {
        console.log('close', code, signal);
        cp.execFile('sh', ['-c', 'exit 127'], error => {
          console.log('exit', error.code);
          cp.execFile('missing-tool', {shell:true}, (error, out, err) => {
            console.log('shell', error.code, err.includes('not found'));
            const running = cp.spawn('sh', ['-c', 'read value; printf "%s" "$value"']);
            running.on('spawn', () => running.stdin.end('streamed\\n'));
            running.stdout.pipe(process.stdout);
            running.on('close', code => console.log(':', code));
          });
        });
      });
    });
  `));
  const result = await shell.exec("node /child.cjs", {signal: AbortSignal.timeout(10000)});
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  // Node 24 Linux launch errors use ENOENT and close(-2), while child status stays numeric.
  assert.equal(result.stdout, 'sync ENOENT null\ncallback ENOENT ["",""]\nerror ENOENT\nclose -2 null\nexit 127\nshell 127 true\nstreamed: 0\n');
});
