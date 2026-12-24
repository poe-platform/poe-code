import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createConvertCommand, createMagickCommand } from "../src/commands/imagemagick/index.js";
import fixture from "./fixtures/imagemagick-static-list-limit.json" with { type: "json" };

// ImageMagick 7.1.2-35 and 7.1.2-38 Q16-HDRI agree on these recorded samples.
// OpenPixelCache checks its own image list; AcquireMagickResource requires
// length < limit. Separate PNG reads each open a one-image cache.
for (const [command, create, cases] of [
  ["magick", createMagickCommand, [[3, 2], [3, 3], [3, 4], [2, 2], [2, 1], [3, 1], [1, 1]]],
  ["convert", createConvertCommand, [[3, 2], [3, 1]]]
] as const) {
  for (const [count, limit] of cases) {
    test(`bundled ${command} reads ${count} separate PNGs with list-length ${limit}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const stderr: Uint8Array[] = [];
      const original = Buffer.from("KEEP");
      const outputs = ["/out.gif", "/out.raw", "/out.meta"];
      const inputs = fixture.inputs.slice(0, count).map((_, index) => `/in${index}.png`);
      const context = {
        command, fs, cwd: "/", env: {}, stdin: (async function* () {})(), signal: AbortSignal.timeout(10000),
        stdout: { async write() { assert.fail("Unexpected stdout"); } },
        stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } }
      };
      try {
        for (const [index, path] of inputs.entries()) await writeFuseFile(fs, path, Buffer.from(fixture.inputs[index]!, "hex"));
        for (const path of outputs) await writeFuseFile(fs, path, original);
        const result = await create().execute({ ...context,
          args: ["-limit", "list-length", String(limit), ...inputs, "-evaluate-sequence", "Mean",
            "-write", "png64:/out.gif", "-depth", "16", "-endian", "MSB", "-write", "rgba:/out.raw",
            "-format", "%wx%h:%z;", "info:/out.meta"]
        });
        const diagnostics = Buffer.concat(stderr).toString();
        assert.equal(result.exitCode, limit === 1 ? 1 : 0, diagnostics);
        if (limit === 1) {
          assert.match(diagnostics, /list length exceeds limit/i);
          for (const path of outputs) assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), original);
        } else {
          assert.equal(diagnostics, "");
          const expected = fixture.meanRgba16[count === 2 ? "2" : "3"];
          assert.equal(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex"), expected);
          assert.equal(Buffer.from(await readFuseFile(fs, "/out.meta")).toString(), "3x2:16;");
          const decoded = await create().execute({ ...context,
            args: ["/out.gif", "-depth", "16", "-endian", "MSB", "rgba:/decoded.raw"]
          });
          assert.equal(decoded.exitCode, 0, Buffer.concat(stderr).toString());
          assert.equal(Buffer.concat(stderr).toString(), "");
          assert.equal(Buffer.from(await readFuseFile(fs, "/decoded.raw")).toString("hex"), expected);
        }
      } finally { await fs.destroy(); }
    });
  }
}
