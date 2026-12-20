import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

for (const alpha of ["on", "off"]) {
  test(`bundled ImageMagick requires the channel-fx route comma with alpha ${alpha}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const command = createMagickCommand();
    let stderr = "";
    const context = { command: "magick", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
    try {
      const original = new Uint8Array([1, 2, 3]);
      await writeFuseFile(fs, "/out.raw", original);
      const input = ["xc:#204080c0", "xc:#80503060", "-alpha", alpha, "-channel-fx"];
      const invalid = await command.execute({ ...context, args: [...input, "r=>g|b=>r", "-depth", "8", "-write", "rgba:/new.raw", "rgba:/out.raw"] });
      assert.equal(invalid.exitCode, 1);
      assert.ok(stderr.includes("unrecognized channel type"), stderr);
      assert.deepEqual(await readFuseFile(fs, "/out.raw"), original);
      await assert.rejects(readFuseFile(fs, "/new.raw"), { code: "ENOENT" });
      for (const [expression, rgb] of [["r=>g,|b=>r", "802080"], ["|r=>g", "208080"]] as const) {
        stderr = "";
        const valid = await command.execute({ ...context, args: [...input, expression, "-depth", "8", "rgba:/out.raw"] });
        assert.equal(valid.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.equal(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex"), rgb + (alpha === "on" ? "c0" : "ff"));
      }
    } finally {
      await fs.destroy();
    }
  });
}
