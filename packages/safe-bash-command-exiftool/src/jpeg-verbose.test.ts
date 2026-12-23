import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { inspectJpeg } from "./jpeg.js";
import { Resources, type ResourceLimits } from "./resources.js";
import recording from "./fixtures/jpeg-verbose.json" with { type: "json" };

function stable(text: string): string {
  return text.split("\n").filter(line => !["FileModifyDate", "FileAccessDate", "FileInodeChangeDate", "FilePermissions"].some(name => line.startsWith("  " + name + " = "))).join("\n");
}
async function run(args: readonly string[], limits: Partial<ResourceLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  const image = new Uint8Array(Buffer.from(recording.image, "hex")), other = new Uint8Array(Buffer.from(recording.other, "hex"));
  await writeFuseFile(fs, "/image.jpg", image);
  await writeFuseFile(fs, "/other.jpg", other);
  let stdout = "", stderr = "";
  try {
    const result = await createExiftoolCommand({ limits }).execute({ command: "exiftool", args,
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally {
    assert.deepEqual(await readFuseFile(fs, "/image.jpg"), image);
    assert.deepEqual(await readFuseFile(fs, "/other.jpg"), other);
    await fs.destroy();
  }
}

test("JPEG verbose levels match the recorded traversal and selected tag output", async () => {
  for (const [flags, expected] of [
    [["-v0"], recording.ordinary], [["-v1"], stable(recording.verbose)],
    [["-verbose"], stable(recording.verbose)], [["-v"], stable(recording.verbose)],
    [["-verbose1", "-verbose0"], recording.ordinary],
  ] as const) {
    const result = await run([...flags, "-ISO", "-Artist", "image.jpg"]);
    assert.deepEqual({ ...result, stdout: stable(result.stdout) }, { exitCode: 0, stdout: expected, stderr: "" });
  }
});

test("verbose output charges exact UTF-8 bytes, including headings and diagnostics", async () => {
  const args = ["-v1", "-ISO", "-Artist", "image.jpg", "水.jpg"];
  const control = await run(args);
  assert.equal(control.exitCode, 1);
  assert.equal(control.stderr, "Error: File not found - 水.jpg\n");
  const size = Buffer.byteLength(control.stdout + control.stderr);
  assert.deepEqual(await run(args, { maxOutputBytes: size }), control);
  await assert.rejects(run(args, { maxOutputBytes: size - 1 }), /output budget/);
  for (const limits of [{ maxInputBytes: 495 }, { maxWork: 10 }, { maxRetainedBytes: 10 }]) {
    await assert.rejects(run(["-v1", "image.jpg"], limits), /budget/);
  }
});

test("verbose SDK options and synchronous JPEG extraction share the CLI behavior", () => {
  const signal = new AbortController().signal;
  for (const verbose of [0, 1] as const) {
    const carrier = createExiftoolArguments({ files: ["image.jpg"], tags: ["ISO", "Artist"], verbose }, { signal });
    const output = evalSyncExiftool(undefined, carrier.args, () => Buffer.from(recording.image, "hex"));
    assert.equal(stable(output!), verbose ? stable(recording.verbose) : recording.ordinary);
  }
});


test("EXIF traversal resumes the parent after a child pointer before ordinary entries", () => {
  const bytes = new Uint8Array(Buffer.from(recording.image, "hex"));
  // APP1 TIFF starts at byte 30, and its six IFD0 entries start at byte 40.
  const entries = bytes.slice(40, 112);
  bytes.set(entries.subarray(60), 40);
  bytes.set(entries.subarray(0, 60), 52);
  const output = evalSyncExiftool(bytes, ["-v1", "-ISO", "-Artist", "-"])!;
  const pointer = output.indexOf("| 0)  ExifOffset (SubDirectory) -->");
  const child = output.indexOf("| | 2)  ISO = 100");
  const resumed = output.indexOf("| 1)  XResolution = 1 (1/1)");
  const artist = output.indexOf("| 4)  Artist = A & B <Blue>");
  assert.ok(pointer >= 0 && child > pointer && resumed > child && artist > resumed);
  assert.ok(output.endsWith(recording.ordinary));
});

test("verbose traversal admits its additional work and retained storage", () => {
  const bytes = new Uint8Array(Buffer.from(recording.image, "hex"));
  const resources = new Resources({ signal: new AbortController().signal });
  inspectJpeg(bytes, resources, true);
  for (const limits of [{ maxWork: resources.usage.work }, { maxRetainedBytes: resources.usage.retained }]) {
    const bounded = new Resources({ signal: new AbortController().signal, ...limits });
    try { assert.throws(() => inspectJpeg(bytes, bounded, true, "image.jpg"), /budget exceeded/); }
    finally { bounded.close(); }
  }
  resources.close();
});
