import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { createConvertCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";

// Independently serialized, uncompressed RGBA MIFF. ImageMagick preserves the
// imported iterations on identity conversion and OptimizeFrame, unless -loop overrides it.
for (const { name, frames, iterations, options, expected, timing } of [
  { name: "single frame", frames: 1, iterations: 3, options: [], expected: 3 },
  { name: "two identical frames", frames: 2, iterations: 3, options: [], expected: 3 },
  { name: "optimized animation", frames: 2, iterations: 3, options: ["-layers", "OptimizeFrame"], expected: 3 },
  { name: "explicit positive override", frames: 2, iterations: 3, options: ["-loop", "5"], expected: 5 },
  { name: "explicit infinite override", frames: 2, iterations: 3, options: ["-loop", "0"], expected: 0 },
  { name: "infinite input", frames: 2, iterations: 0, options: [], expected: 0 },
  { name: "implicit infinite input", frames: 1, options: [], expected: 0 },
  { name: "frame timing and disposal", frames: 2, iterations: 3, options: [], expected: 3, timing: true }
]) {
  test(`bundled convert retains imported MIFF loops: ${name}`, async () => {
    const pixels = Array.from({ length: frames }, (_, page) =>
      name === "optimized animation" && page === 1 ? [0, 0, 255, 255] : [255, 0, 0, 255]);
    const delays = Array.from({ length: frames }, (_, page) => timing && page === 1 ? 19 : 7);
    const ticks = timing ? 50 : 100;
    const disposals = Array.from({ length: frames }, (_, page) => timing ? page === 0 ? "Background" : "Previous" : "None");
    const input = Buffer.concat(pixels.map((rgba, page) => Buffer.concat([
      Buffer.from(`id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=True\ncolumns=1 rows=1 depth=8\ncolorspace=sRGB compression=None\npage=1x1+0+0\ndelay=${delays[page]} ticks-per-second=${ticks} dispose=${disposals[page]}\n${iterations === undefined ? "" : `iterations=${iterations}\n`}\f\n:\x1a`),
      Buffer.from(rgba)
    ])));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.miff", input);
      const stderr: Uint8Array[] = [];
      const result = await createConvertCommand().execute({
        command: "convert", args: ["/in.miff", ...options, "-depth", "8", "/out.miff"],
        fs, cwd: "/", env: {}, stdin: (async function* () {})(), signal: AbortSignal.timeout(10000),
        stdout: { async write() { assert.fail("Unexpected stdout"); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      const output = Buffer.from(await readFuseFile(fs, "/out.miff"));
      let offset = 0;
      for (let page = 0; page < frames; page++) {
        const end = output.indexOf(Buffer.from("\f\n:\x1a"), offset);
        assert.ok(end > offset, "MIFF frame header terminator");
        const fields = new Map(output.toString("ascii", offset, end).split("\n").join(" ").split(" ")
          .filter(field => field.includes("=")).map(field => {
            const equals = field.indexOf("=");
            return [field.slice(0, equals), field.slice(equals + 1)];
          }));
        assert.equal(fields.get("iterations") ?? "0", String(expected));
        assert.equal(fields.get("delay"), String(delays[page]));
        assert.equal(fields.get("ticks-per-second") ?? "100", String(ticks));
        assert.equal(fields.get("dispose"), disposals[page]);
        assert.equal(fields.get("columns"), "1");
        assert.equal(fields.get("rows"), "1");
        assert.equal(fields.get("depth"), "8");
        assert.equal(fields.get("class"), "DirectClass");
        assert.equal(fields.get("compression") ?? "None", "None");
        assert.equal(fields.get("matte"), "True");
        offset = end + 4;
        assert.deepEqual([...output.subarray(offset, offset + 4)], pixels[page]);
        offset += 4;
      }
      assert.equal(offset, output.length);
      assert.deepEqual(await readFuseFile(fs, "/in.miff"), new Uint8Array(input));
    } finally { await fs.destroy(); }
  });
}

test("buffered shell conversion and reimport preserve MIFF iterations", async () => {
  const input = Buffer.from("aWQ9SW1hZ2VNYWdpY2sgdmVyc2lvbj0xLjAKY2xhc3M9RGlyZWN0Q2xhc3MgY29sb3JzPTAgbWF0dGU9VHJ1ZQpjb2x1bW5zPTEgcm93cz0xIGRlcHRoPTgKY29sb3JzcGFjZT1zUkdCIGNvbXByZXNzaW9uPU5vbmUKcGFnZT0xeDErMCswCmRlbGF5PTcgdGlja3MtcGVyLXNlY29uZD0xMDAgZGlzcG9zZT1Ob25lCml0ZXJhdGlvbnM9MwoMCjoa/wAA/2lkPUltYWdlTWFnaWNrIHZlcnNpb249MS4wCmNsYXNzPURpcmVjdENsYXNzIGNvbG9ycz0wIG1hdHRlPVRydWUKY29sdW1ucz0xIHJvd3M9MSBkZXB0aD04CmNvbG9yc3BhY2U9c1JHQiBjb21wcmVzc2lvbj1Ob25lCnBhZ2U9MXgxKzArMApkZWxheT03IHRpY2tzLXBlci1zZWNvbmQ9MTAwIGRpc3Bvc2U9Tm9uZQppdGVyYXRpb25zPTMKDAo6Gv8AAP8=", "base64");
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/in.miff", input);
    const result = await shell.exec("convert /in.miff -depth 8 miff:-");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(Buffer.from(result.stdoutBytes).toString("latin1").split("\n").join(" ").split(" ").filter(field => field === "iterations=3").length, 2);
    await writeFuseFile(fs, "/copy.miff", result.stdoutBytes);
    const copied = await shell.exec("convert /copy.miff -layers OptimizeFrame -depth 8 miff:-");
    assert.equal(copied.exitCode, 0, copied.stderr);
    assert.equal(copied.stderr, "");
    assert.equal(Buffer.from(copied.stdoutBytes).toString("latin1").split("\n").join(" ").split(" ").filter(field => field === "iterations=3").length, 2);
  } finally { await shell.dispose(); await fs.destroy(); }
});
