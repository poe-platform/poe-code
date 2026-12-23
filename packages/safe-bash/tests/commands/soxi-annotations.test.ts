import test from "node:test";
import assert from "node:assert/strict";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { soxiCommands } from "../../src/commands/soxi/index.js";
import { soxCommands } from "../../src/commands/sox/index.js";
import { encodeWav } from "../../src/audio-ast.js";
import reference from "./soxi-aiff-annotations.json" with { type: "json" };

test("published soxi redirects an unannotated file without adding a blank line", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxiCommands());
  try {
    const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(8)] });
    await writeFuseFile(fs, "/plain.wav", bytes);
    await writeFuseFile(fs, "/annotations.txt", new TextEncoder().encode("old annotations\n"));
    const result = await shell.exec("soxi -a plain.wav > annotations.txt");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal((await readFuseFile(fs, "/annotations.txt")).length, 0);
    assert.deepEqual(await readFuseFile(fs, "/plain.wav"), bytes);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("published AIFF inspection preserves native UTF-8 annotations through shell redirection", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(soxCommands());
  try {
    for (const fixture of reference.cases) {
      const bytes = Buffer.from(fixture.hex, "hex");
      await writeFuseFile(fs, "/" + fixture.name, bytes);
      for (const command of ["soxi", "sox --i"]) {
        for (const [flag, expected] of [["-a", fixture.annotations], ["", fixture.summary]] as const) {
          const result = await shell.exec(`${command} ${flag} ${fixture.name} > report.txt`);
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stdout, "");
          assert.equal(result.stderr, "");
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/report.txt")), Buffer.from(expected),
            `${command} ${flag} ${fixture.name}`);
        }
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/" + fixture.name)), bytes);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
