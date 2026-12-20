import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { decodePng } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRsvgConvertCommand } from "../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert renders percentage RGB fill and background", async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    const result = await createRsvgConvertCommand().execute({
      command: "rsvg-convert", args: createCommandArguments(["-b", "rgb(100%,0%,0%)", "-o", "out.png"]).args,
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: toByteSource('<svg width="4" height="3"><rect width="2" height="2" fill="rgb(0%,100%,0%)"/></svg>'),
      stdout: { async write() { assert.fail("File output must not write stdout"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const image = decodePng(await readFuseFile(fs, "/out.png"));
    assert.deepEqual([image.width, image.height], [4, 3]);
    assert.deepEqual([...image.data], Array.from({ length: 12 }, (_, index) =>
      index < 8 && index % 4 < 2 ? [0, 255, 0, 255] : [255, 0, 0, 255]).flat());
  } finally { await fs.destroy(); }
});
