import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";
import fixtures from "./fixtures/imagemagick-builtin-palette.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-35 Q16-HDRI metadata and two 3x3 RGBA8 regions.
for (const fixture of fixtures) {
  test(`bundled ImageMagick preserves ${fixture.name} palette metadata and pixels`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    const command = createMagickCommand();
    const context = {
      command: "magick", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    };
    try {
      const result = await command.execute({ ...context, args: [
        `${fixture.name}:`, "-format", "%m|%r|%[channels]|%k|%wx%h", "-write", "info:/meta",
        "(", "+clone", "-crop", "3x3+0+0", "+repage", "-depth", "8", "-write", "rgba:/origin", "+delete", ")",
        "-gravity", "center", "-crop", "3x3+0+0", "+repage", "-depth", "8", "rgba:/center"
      ] });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/meta")), fixture.metadata);
      assert.equal(Buffer.from(await readFuseFile(fs, "/origin")).toString("hex"), fixture.origin);
      assert.equal(Buffer.from(await readFuseFile(fs, "/center")).toString("hex"), fixture.center);
      if (fixture.name === "LOGO") {
        const control = await command.execute({ ...context, args: ["LOGO:", "/logo.gif"] });
        assert.equal(control.exitCode, 0, stderr);
        const read = await command.execute({ ...context, args: [
          "/logo.gif", "-format", "%m|%r|%[channels]|%k|%wx%h", "info:/control"
        ] });
        assert.equal(read.exitCode, 0, stderr);
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/control")), fixture.metadata);
        assert.equal(stderr, "");
      }
    } finally { await fs.destroy(); }
  });
}

for (const [name, limits] of [
  ["memory", ["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"]],
  ["time", ["-limit", "time", "0"]]
] as const) {
  test(`bundled ImageMagick rejects embedded GIFs with zero ${name} budget`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    try {
      const keep = new TextEncoder().encode("keep");
      await writeFuseFile(fs, "/out.raw", keep);
      const result = await createMagickCommand().execute({
        command: "magick", args: [...limits, "LOGO:", "-crop", "3x3+0+0", "+repage", "-depth", "8", "rgba:/out.raw"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.notEqual(result.exitCode, 0);
      assert.match(stderr, name === "memory" ? /cache resources exhausted/ : /time limit exceeded/);
      assert.deepEqual(await readFuseFile(fs, "/out.raw"), keep);
    } finally { await fs.destroy(); }
  });
}
