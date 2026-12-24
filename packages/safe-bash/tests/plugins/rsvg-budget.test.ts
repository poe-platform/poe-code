import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createCommandArguments, toByteSource } from "../../src/contracts/index.js";
import { createRsvgConvertCommand } from "../../src/commands/rsvg-convert/index.js";

for (const refusal of [1, 20, Infinity]) {
  test(`bundled rsvg-convert honors owner budget refusal at check ${refusal}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const source = '<svg width="64" height="64"><rect width="64" height="64" fill="red"/></svg>';
    const original = new TextEncoder().encode("original");
    const reason = new Error("owner budget refused");
    let checks = 0;
    const output: Uint8Array[] = [];
    try {
      await writeFuseFile(fs, "/input.svg", new TextEncoder().encode(source));
      await writeFuseFile(fs, "/output.png", original);
      const result = createRsvgConvertCommand().execute({
        command: "rsvg-convert", args: createCommandArguments(["input.svg", "-o", "output.png"]).args,
        cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
        checkBudget() { if (++checks === refusal) throw reason; },
        stdout: { async write(bytes) { output.push(bytes); } },
        stderr: { async write(bytes) { output.push(bytes); } },
      });
      if (refusal === Infinity) {
        assert.deepEqual(await result, { exitCode: 0 });
        assert.ok(checks > 20);
        assert.deepEqual((await readFuseFile(fs, "/output.png")).slice(0, 8), Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10));
      } else {
        await assert.rejects(async () => result, error => error === reason);
        assert.equal(checks, refusal);
        assert.deepEqual(await readFuseFile(fs, "/output.png"), original);
      }
      assert.deepEqual(output, []);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.svg")), source);
    } finally { await fs.destroy(); }
  });
}
