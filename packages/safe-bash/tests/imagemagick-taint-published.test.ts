import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { Shell } from "../src/shell/index.js";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled ImageMagick applies taint settings and explicit overrides in shell argument order", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    const result = await shell.exec("magick -taint xc:red -format '%[option:taint]/%[taint]|' -write info: +taint -write info: -set option:taint true -write info: -set option:taint false -write info: -taint info:");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "true/true|false/false|true/true|false/false|true/true|");
  } finally { await shell.dispose(); await fs.destroy(); }
});

for (const [option, expected] of [["-taint", "true"], ["+taint", "false"]] as const) {
  test(`bundled ImageMagick SDK ${option} sets modified state without changing pixels`, async () => {
    const fs = createMemoryFuseFileSystem();
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    try {
      const result = await createMagickCommand().execute({
        command: "magick", args: [option, "-size", "2x1", "xc:#12345678", "-format", "%[option:taint]/%[taint]", "-write", "info:", "-depth", "8", "rgba:/out.rgba"],
        fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      assert.equal(Buffer.concat(stdout).toString(), `${expected}/${expected}`);
      assert.deepEqual(await readFuseFile(fs, "/out.rgba"), Uint8Array.of(18, 52, 86, 120, 18, 52, 86, 120));
    } finally { await fs.destroy(); }
  });
}
