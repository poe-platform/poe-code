import assert from "node:assert/strict";
import { test } from "node:test";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { createRsvgConvertCommand, rsvgConvertCommands } from "../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert clamps CSS alpha without losing fractional alpha", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(rsvgConvertCommands());
  try {
    const result = await shell.exec("rsvg-convert -o out.png", {
      stdin: '<svg width="24" height="8" color="hsla(0,100%,50%,128)"><rect width="8" height="8" fill="rgba(255,0,0,2)"/><rect x="8" width="8" height="8" fill="rgba(255,0,0,0.5)"/><rect x="16" width="8" height="8" fill="currentColor"/></svg>'
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const image = decodePng(await readFuseFile(fs, "/out.png"));
    for (const [x, alpha] of [[4, 255], [12, 128], [20, 255]] as const) {
      const offset = (4 * image.width + x) * 4;
      assert.deepEqual([...image.data.subarray(offset, offset + 4)], [255, 0, 0, alpha]);
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});

test("bundled rsvg-convert rounds fractional paint and background alpha", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const stdout: Uint8Array[] = []; let stderr = "";
    const result = await createRsvgConvertCommand().execute({
      command: "rsvg-convert", args: createCommandArguments(["-b", "rgba(255,0,0,0.25)"]).args,
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: toByteSource('<svg width="4" height="3"><rect width="2" height="2" fill="hsla(240,100%,50%,0.5)" opacity="1"/></svg>'),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const image = decodePng(Buffer.concat(stdout));
    assert.deepEqual([image.width, image.height], [4, 3]);
    assert.deepEqual([...image.data.slice(0, 4)], [51, 0, 204, 160]);
    assert.deepEqual([...image.data.slice(-4)], [255, 0, 0, 64]);
  } finally { await fs.destroy(); }
});
