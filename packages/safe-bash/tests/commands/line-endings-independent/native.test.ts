import { linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { Shell } from "../../../src/shell/shell.js";
import { lineEndingCommands } from "../../../src/commands/line-endings/index.js";

const receipt = JSON.parse(readFileSync(new URL('./native.json', import.meta.url), 'utf8'));
for (const record of receipt.records) test(`independent native ${record.command}/${record.fixture.name}`, async () => {
  const fixture = record.fixture;
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/work');
  for (const [name, hex] of Object.entries(fixture.files ?? {})) {
    await writeFuseFile(fs, `/work/${name}`, Buffer.from(hex as string, 'hex'));
    await setattrFusePath(fs, `/work/${name}`, {mode:fixture.mode ?? 0o644});
    await setattrFusePath(fs, `/work/${name}`, {atimeNs:BigInt(1700000000000)*1000000n,mtimeNs:BigInt(1700000000000)*1000000n});
  }
  for (const [name, target] of Object.entries(fixture.hardlinks ?? {})) await linkFusePath(fs, `/work/${target}`, `/work/${name}`);
  for (const [name, target] of Object.entries(fixture.symlinks ?? {})) await symlinkFusePath(fs, target as string, `/work/${name}`);
  for (const name of fixture.directories ?? []) await mkdirFusePath(fs, `/work/${name}`);
  const shell = new Shell({ fs: fs, cwd: '/work', env: { LC_ALL: fixture.locale ?? 'C.UTF-8' } }).use(lineEndingCommands());
  try {
    const args = fixture.args.map((value: string) => `'${value.replaceAll("'", "'\\''")}'`).join(' ');
    const result = await shell.exec(`${record.command} ${args}`, { stdin: Buffer.from(fixture.input ?? '', 'hex') });
    assert.deepEqual({ status: result.exitCode, stdout: Buffer.from(result.stdoutBytes).toString('hex'), stderr: Buffer.from(result.stderrBytes).toString('hex') }, { status: record.status, stdout: record.stdout, stderr: record.stderr });
    assert.deepEqual((await readFuseDirectory(fs, '/work')).map(entry => Buffer.from(entry.name).toString()).sort(), Object.keys(record.after).sort());
    for (const [name, expected] of Object.entries(record.after) as [string, any][]) {
      const stat = await statFusePath(fs, `/work/${name}`, {followFinal:false});
      assert.equal(stat.type, expected.type, name);
      if (stat.type === 'file') {
        assert.equal(Buffer.from(await readFuseFile(fs, `/work/${name}`)).toString('hex'), expected.hex, name);
        assert.equal(stat.mode! & 0o777, expected.mode, `${name} permissions`);
        if (fixture.args.includes('-k')) assert.equal(stat.mtimeNs, BigInt(Math.round((expected.mtimeMs) * 1_000_000)), `${name} mtime`);
      }
    }
  } finally { await shell.dispose(); }
});
