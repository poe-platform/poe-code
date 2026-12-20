import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { decodePng } from "@poe-code/pdf-ast";
import { createRsvgConvertCommand } from "../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert renders mixed-case none transparently on stdin", async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = []; let stderr = "";
  try {
    const result = await createRsvgConvertCommand().execute({
      command: "rsvg-convert", args: createCommandArguments([]).args,
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: toByteSource('<svg width="4" height="3"><rect width="2" height="2" fill="None" opacity="1"/><rect x="2" width="2" height="2" fill="black"/></svg>'),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const image = decodePng(Buffer.concat(stdout));
    assert.deepEqual([image.width, image.height], [4, 3]);
    assert.deepEqual([...image.data], Array.from({ length: 12 }, (_, index) =>
      index < 8 && index % 4 >= 2 ? [0, 0, 0, 255] : [0, 0, 0, 0]).flat());
  } finally { await fs.destroy(); }
});
