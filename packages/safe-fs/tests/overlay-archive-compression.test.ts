import { mkdirFusePath, symlinkFusePath, setattrFusePath } from "../src/fs/fuse-path-mutations.js";
import { writeFuseFile, readFuseFile, statFusePath, readFuseDirectory, readlinkFusePath } from "../src/fs/fuse-runtime.js";
import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { Shell } from "../../safe-bash/src/shell/index.js";
import { archiveCommands } from "../../safe-bash/src/commands/archive/index.js";
import { gzipCommands } from "../../safe-bash/src/commands/gzip/index.js";
import { bzip2Commands } from "../../safe-bash/src/commands/bzip2/index.js";
import { xzCommands } from "../../safe-bash/src/commands/xz/index.js";
import { sedCommands } from "../../safe-bash/src/commands/sed/index.js";

const bytes = (text: string) => new TextEncoder().encode(text);

for (const directory of ["/", "/nested/work"]) {
  test(`zip publishes a readable archive under ${directory} without explicit ancestry`, async () => {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    await mkdirFusePath(lower, directory, { recursive: true });
    await writeFuseFile(lower, "/file.txt", bytes("hello world\n"));
    const fs = createOverlayFuseFileSystem({ lower, upper });
    const output = `${directory === "/" ? "" : directory}/out.zip`;
    const shell = new Shell({ fs: fs }).use(archiveCommands());
    try {
      const zipped = await shell.exec(`zip ${output} /file.txt`);
      assert.equal(zipped.exitCode, 0, zipped.stderr);
      const unzipped = await shell.exec(`unzip -p ${output} file.txt`);
      assert.equal(unzipped.exitCode, 0, unzipped.stderr);
      assert.equal(unzipped.stdout, "hello world\n");
      assert.deepEqual(await readFuseFile(lower, "/file.txt"), bytes("hello world\n"));
      await assert.rejects(statFusePath(lower, output, { followFinal: false }), { code: "ENOENT" });
      assert.deepEqual((await readFuseDirectory(upper, directory)).map(entry => new TextDecoder().decode(entry.name)), ["out.zip"]);
    } finally { await shell.dispose(); await fs.destroy(); await lower.destroy(); await upper.destroy(); }
  });
}

for (const compression of ["", "z", "j", "J"]) {
  test(`tar -x${compression}f extracts files, directories and symlinks into a lower overlay directory`, async () => {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    await mkdirFusePath(lower, "/source/tree", { recursive: true, mode: 0o750 });
    await writeFuseFile(lower, "/source/tree/file", bytes("hello world\n"), { mode: 0o640 });
    await symlinkFusePath(lower, "file", "/source/tree/link");
    await setattrFusePath(lower, "/source/tree/file", { atimeNs: 123000000000n, mtimeNs: 456000000000n });
    await mkdirFusePath(lower, "/out/tree", { recursive: true });
    await writeFuseFile(lower, "/out/tree/file", bytes("previous\n"));
    const fs = createOverlayFuseFileSystem({ lower, upper });
    const shell = new Shell({ fs: fs }).use(archiveCommands());
    try {
      for (const command of [
        `tar -c${compression}f /archive.tar -C /source tree`,
        `tar -x${compression}f /archive.tar -C /out`,
      ]) {
        const result = await shell.exec(command);
        assert.equal(result.exitCode, 0, `${command}: ${result.stderr}`);
      }
      assert.deepEqual(await readFuseFile(fs, "/out/tree/file"), bytes("hello world\n"));
      assert.equal((await statFusePath(fs, "/out/tree/file", { followFinal: false })).mode! & 0o777, 0o640);
      assert.equal((await statFusePath(fs, "/out/tree/file", { followFinal: false })).mtimeNs, 456000000000n);
      assert.equal((await statFusePath(fs, "/out/tree", { followFinal: false })).mode! & 0o777, 0o750);
      assert.equal(await readlinkFusePath(fs, "/out/tree/link"), "file");
      assert.deepEqual(await readFuseFile(lower, "/out/tree/file"), bytes("previous\n"));
      assert.deepEqual(await readFuseFile(lower, "/source/tree/file"), bytes("hello world\n"));
      assert.deepEqual((await readFuseDirectory(upper, "/out/tree")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["file", "link"]);
    } finally { await shell.dispose(); await fs.destroy(); await lower.destroy(); await upper.destroy(); }
  });
}

for (const [compress, decompress, suffix] of [
  ["gzip", "gunzip", ".gz"], ["bzip2", "bunzip2", ".bz2"], ["xz", "unxz", ".xz"],
] as const) {
  for (const keep of [false, true]) {
    test(`${compress} round-trips a nested lower file with keep=${keep}`, async () => {
      const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
      await mkdirFusePath(lower, "/nested/work", { recursive: true });
      await writeFuseFile(lower, "/nested/work/file", bytes("hello world\n"));
      const fs = createOverlayFuseFileSystem({ lower, upper });
      const shell = new Shell({ fs: fs }).use(gzipCommands()).use(bzip2Commands()).use(xzCommands());
      try {
        const compressed = await shell.exec(`${compress} ${keep ? "-k " : ""}/nested/work/file`);
        assert.equal(compressed.exitCode, 0, compressed.stderr);
        assert.ok((await readFuseFile(fs, `/nested/work/file${suffix}`)).length > 0);
        if (keep) assert.deepEqual(await readFuseFile(fs, "/nested/work/file"), bytes("hello world\n"));
        else await assert.rejects(statFusePath(fs, "/nested/work/file", { followFinal: false }), { code: "ENOENT" });
        const decoded = await shell.exec(`${decompress} ${keep ? "-f " : ""}/nested/work/file${suffix}`);
        assert.equal(decoded.exitCode, 0, decoded.stderr);
        assert.deepEqual(await readFuseFile(fs, "/nested/work/file"), bytes("hello world\n"));
        assert.deepEqual(await readFuseFile(lower, "/nested/work/file"), bytes("hello world\n"));
        assert.deepEqual((await readFuseDirectory(upper, "/nested/work")).map(entry => new TextDecoder().decode(entry.name)), ["file"]);
      } finally { await shell.dispose(); await fs.destroy(); await lower.destroy(); await upper.destroy(); }
    });
  }
}

test("sed -i preserves lower files and replaces nested lower backups", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await mkdirFusePath(lower, "/nested/work", { recursive: true });
  await writeFuseFile(lower, "/nested/work/file", bytes("hello world\n"), { mode: 0o640 });
  await writeFuseFile(lower, "/nested/work/file.bak", bytes("old backup\n"));
  const fs = createOverlayFuseFileSystem({ lower, upper });
  const shell = new Shell({ fs: fs }).use(sedCommands());
  try {
    const result = await shell.exec("sed -i.bak 's/hello/HI/' /nested/work/file");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/nested/work/file"), bytes("HI world\n"));
    assert.deepEqual(await readFuseFile(fs, "/nested/work/file.bak"), bytes("hello world\n"));
    assert.equal((await statFusePath(fs, "/nested/work/file", { followFinal: false })).mode! & 0o777, 0o640);
    assert.deepEqual(await readFuseFile(lower, "/nested/work/file"), bytes("hello world\n"));
    assert.deepEqual(await readFuseFile(lower, "/nested/work/file.bak"), bytes("old backup\n"));
    assert.deepEqual((await readFuseDirectory(upper, "/nested/work")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["file", "file.bak"]);
  } finally { await shell.dispose(); await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});
