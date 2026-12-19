import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

// Four solid 2x2 frames: red, green, blue, yellow; disposal None/Background/Previous/None.
const gif = Buffer.from("47494638396102000200f00000ff000000000021ff0b4e45545343415045322e30030102000021f90404070000002c000000000200020000020284510021f904080d0000002c00000000020002008000ff00000000020284510021f9040c080000002c0000000002000200800000ff000000020284510021f90404000000002c000000000200020080ffff0000000002028451003b", "hex");

for (const [selection, pixels] of [
  ["0", "ff0000ff".repeat(4)],
  ["2", "0000ffff".repeat(4)],
  ["1-3", "00ff00ff".repeat(4) + "0000ffff".repeat(4) + "ffff00ff".repeat(4)],
]) test(`bundled GIF selection [${selection}] preserves cache exhaustion and scratch fallback`, async () => {
  const fs = createMemoryFuseFileSystem();
  const command = createMagickCommand();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = { command: "magick", fs, cwd: "/", env: {}, stdin: toByteSource(""),
    signal: new AbortController().signal,
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } } };
  try {
    await writeFuseFile(fs, "/in.gif", gif);
    const args = [`/in.gif[${selection}]`, "-coalesce", "-depth", "8", "rgba:/out.raw"];
    const limited = await command.execute({ ...context, args: [
      "-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0", ...args,
    ] });
    const diagnostic = Buffer.concat(stderr).toString();
    assert.equal(limited.exitCode, 1, diagnostic);
    assert.ok(diagnostic.toLowerCase().includes("cache resources exhausted"), diagnostic);
    assert.ok(!diagnostic.includes("invalid image index"), diagnostic);
    assert.equal(Buffer.concat(stdout).length, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString()), ["in.gif"]);
    // Recorded Q16-HDRI pixels; both unrestricted and disk-backed reads must agree.
    for (const limits of [[], ["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "1MiB"]]) {
      stderr.length = 0;
      const result = await command.execute({ ...context, args: [...limits, ...args] });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).length, 0);
      assert.equal(Buffer.concat(stdout).length, 0);
      assert.equal(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex"), pixels);
    }
    stderr.length = 0;
    const invalid = await command.execute({ ...context, args: ["/in.gif[9]", "-coalesce", "-depth", "8", "rgba:/out.raw"] });
    assert.equal(invalid.exitCode, 1);
    assert.ok(Buffer.concat(stderr).toString().includes("invalid image index"), Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stdout).length, 0);
    assert.equal(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex"), pixels);
  } finally { await fs.destroy(); }
});
