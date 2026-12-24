import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand, type FfmpegLimits } from "../src/commands/ffmpeg/index.js";

const input = new Uint8Array(2 * 32 * 16 * 3);

async function render(fs: ReturnType<typeof createMemoryFuseFileSystem>, filter: string, destination = "pipe:1", limits?: Partial<FfmpegLimits>) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createFfmpegCommand(limits ? { limits } : {}).execute({
    command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "32x16", "-r", "2", "-i", "/in.rgb",
      "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", destination],
    fs, cwd: "/text", env: {}, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(10000)
  });
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

test("bundled drawtext reads relative UTF-8 textfiles with the same pixels as inline text", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/text");
    await writeFuseFile(fs, "/in.rgb", input);
    for (const text of ["H", "Hé"]) {
      await writeFuseFile(fs, "/text/caption.txt", new TextEncoder().encode(text));
      const inline = await render(fs, `drawtext=text=${text}:x=2:y=3:fontsize=8:fontcolor=red`);
      const file = await render(fs, "drawtext=textfile=caption.txt:x=2:y=3:fontsize=8:fontcolor=red");
      assert.equal(inline.exitCode, 0, inline.stderr);
      assert.equal(file.exitCode, 0, file.stderr);
      assert.equal(file.stderr, "");
      assert.equal(file.stdout.length, input.length);
      assert.deepEqual(file.stdout, inline.stdout);
      assert.ok(file.stdout.some(value => value > 0));
      assert.ok(file.stdout.every((value, index) => index % 3 === 0 || value === 0), "only red glyph channels change");
      assert.deepEqual(file.stdout.subarray(0, input.length / 2), file.stdout.subarray(input.length / 2));
    }
    const origin = await render(fs, "drawtext=text=H:x=0:y=0:fontsize=8:fontcolor=red");
    const shifted = await render(fs, "drawtext=text=H:x=2:y=3:fontsize=8:fontcolor=red");
    assert.equal(origin.exitCode, 0, origin.stderr);
    assert.equal(shifted.exitCode, 0, shifted.stderr);
    const expected = Buffer.alloc(input.length);
    for (let frame = 0; frame < 2; frame++) {
      for (let y = 0; y < 13; y++) {
        for (let x = 0; x < 30; x++) {
          const source = (frame * 32 * 16 + y * 32 + x) * 3;
          expected.set(origin.stdout.subarray(source, source + 3), source + (3 * 32 + 2) * 3);
        }
      }
    }
    assert.deepEqual(shifted.stdout, expected);
  } finally { await fs.destroy(); }
});

test("bundled drawtext expands frame numbers loaded from a textfile", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/text");
    await writeFuseFile(fs, "/in.rgb", input);
    await writeFuseFile(fs, "/text/caption.txt", new TextEncoder().encode("%{n}"));
    const expanded = await render(fs, "drawtext=textfile=caption.txt:x=2:y=3:fontsize=8");
    assert.equal(expanded.exitCode, 0, expanded.stderr);
    for (let frame = 0; frame < 2; frame++) {
      const literal = await render(fs, `drawtext=text=${frame}:x=2:y=3:fontsize=8`);
      assert.equal(literal.exitCode, 0, literal.stderr);
      assert.deepEqual(expanded.stdout.subarray(frame * input.length / 2, (frame + 1) * input.length / 2), literal.stdout.subarray(0, input.length / 2));
    }
  } finally { await fs.destroy(); }
});

test("bundled drawtext reports a missing textfile and preserves existing output", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/text");
    await writeFuseFile(fs, "/in.rgb", input);
    const previous = new TextEncoder().encode("keep existing output");
    await writeFuseFile(fs, "/out.rgb", previous);
    const result = await render(fs, "drawtext=textfile=/missing.txt:x=0:y=0:fontsize=8", "/out.rgb");
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("/missing.txt"), result.stderr);
    assert.equal(result.stdout.length, 0);
    assert.deepEqual(await readFuseFile(fs, "/out.rgb"), previous);
  } finally { await fs.destroy(); }
});

test("bundled drawtext charges UTF-8 textfile bytes to its input limit", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/text");
    await writeFuseFile(fs, "/in.rgb", input);
    const caption = new TextEncoder().encode("Hé");
    await writeFuseFile(fs, "/text/caption.txt", caption);
    const inline = await render(fs, "drawtext=text=Hé:x=2:y=3:fontsize=8", "pipe:1", { maxInputBytes: input.length });
    assert.equal(inline.exitCode, 0, inline.stderr);
    const accepted = await render(fs, "drawtext=textfile=caption.txt:x=2:y=3:fontsize=8", "pipe:1", { maxInputBytes: 4096 });
    assert.equal(accepted.exitCode, 0, accepted.stderr);
    assert.deepEqual(accepted.stdout, inline.stdout);
    const previous = new TextEncoder().encode("keep existing output");
    await writeFuseFile(fs, "/out.rgb", previous);
    const rejected = await render(fs, "drawtext=textfile=caption.txt:x=2:y=3:fontsize=8", "/out.rgb", { maxInputBytes: input.length });
    assert.notEqual(rejected.exitCode, 0);
    assert.ok(rejected.stderr.includes("input limit exceeded"), rejected.stderr);
    assert.equal(rejected.stdout.length, 0);
    assert.deepEqual(await readFuseFile(fs, "/out.rgb"), previous);
  } finally { await fs.destroy(); }
});
