import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { decodePng } from "@poe-code/pdf-ast";
import { toByteSource } from "safe-bash-contracts";
import { createRsvgConvertCommand } from "../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert leaves zero-area fills and dash gaps transparent", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const fill of [undefined, "", 'fill="none"']) {
      const height = fill === undefined ? 8 : 16;
      const body = fill === undefined ? '<path d="M0 4 H24"/>'
        : `<g ${fill} stroke="red" stroke-width="2" stroke-dasharray="4 4"><path d="M0 4 H24"/><path d="M0 12 H24" stroke-dasharray="none"/></g>`;
      await writeFuseFile(fs, "/in.svg", new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="24" height="${height}">${body}</svg>`));
      let stderr = "";
      const result = await createRsvgConvertCommand().execute({
        command: "rsvg-convert", args: ["-o", "/out.png", "/in.svg"], fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write() { assert.fail("file output must not write stdout"); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const image = decodePng(await readFuseFile(fs, "/out.png"));
      assert.equal(image.width, 24);
      assert.equal(image.height, height);
      // Recorded librsvg 2.58.0 / Cairo pixels, including the solid dash reset.
      const expected = new Uint8Array(24 * height * 4);
      if (fill !== undefined) for (let y = 0; y < height; y++) for (let x = 0; x < 24; x++) {
        if ((y === 3 || y === 4) && x % 8 < 4 || y === 11 || y === 12) {
          expected.set([255, 0, 0, 255], (y * 24 + x) * 4);
        }
      }
      assert.deepEqual(image.data, expected);
    }
  } finally { await fs.destroy(); }
});
