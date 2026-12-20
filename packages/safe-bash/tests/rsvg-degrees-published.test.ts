import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { decodePng } from "@poe-code/pdf-ast";
import { createRsvgConvertCommand } from "../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert accepts degree hues and rejects invalid background units", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const opacity of ["", ' opacity="1"']) {
      for (const background of ["hsl(240deg,100%,50%)", "hsl(120px,100%,50%)"]) {
        const stdout: Uint8Array[] = []; let stderr = "";
        const result = await createRsvgConvertCommand().execute({
          command: "rsvg-convert", args: createCommandArguments(["-b", background]).args,
          cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: toByteSource(`<svg width="4" height="3"><rect width="2" height="2" fill="hsl(120deg,100%,50%)"${opacity}/></svg>`),
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        if (background.includes("px")) {
          assert.equal(result.exitCode, 1);
          assert.deepEqual(stdout, []);
          assert.equal(stderr, "rsvg-convert: Invalid SVG background color\n");
        } else {
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, "");
          const image = decodePng(Buffer.concat(stdout));
          assert.deepEqual([image.width, image.height], [4, 3]);
          assert.deepEqual([...image.data], Array.from({ length: 12 }, (_, index) =>
            index < 8 && index % 4 < 2 ? [0, 255, 0, 255] : [0, 0, 255, 255]).flat());
        }
      }
    }
  } finally { await fs.destroy(); }
});
