import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { Shell } from "../src/shell/index.js";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";

// Recorded with @imagemagick/magick-wasm 0.0.47 (ImageMagick 7.1.2-37 Q8).
// PICON uses a fixed palette and 48x48> geometry; XPM preserves the input geometry.
const chart = readFileSync(new URL("./fixtures/imagemagick-picon.png", import.meta.url));

test("bundled PICON writes XPM for suffix, prefix, stdout and intermediate outputs", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/chart.png", chart);
    for (const [destination, path] of [["sample.picon", "sample.picon"], ["picon:prefpicon", "prefpicon"], ["PICON:upper", "upper"], ["picon:-", undefined]] as const) {
      const result = await shell.exec(`magick chart.png ${destination}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const bytes = path ? await readFuseFile(fs, `/${path}`) : result.stdoutBytes;
      const text = new TextDecoder().decode(bytes);
      assert.ok(text.startsWith("/* XPM */"), destination);
      assert.ok(text.includes('"17 11 29 1"'), text);
      const decoded = decodeImage(bytes);
      assert.deepEqual([decoded.width, decoded.height], [17, 11]);
      assert.equal(decoded.format, "xpm");
    }
    const intermediate = await shell.exec("magick chart.png -write picon:intermediate -format '%wx%h' info:");
    assert.equal(intermediate.exitCode, 0, intermediate.stderr);
    assert.equal(intermediate.stdout, "17x11");
    assert.ok(new TextDecoder().decode(await readFuseFile(fs, "/intermediate")).startsWith("/* XPM */"));
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["chart.png", "intermediate", "prefpicon", "sample.picon", "upper"]);
    assert.deepEqual(await readFuseFile(fs, "/chart.png"), new Uint8Array(chart));
  } finally { await shell.dispose(); await fs.destroy(); }
});

test("PICON matches recorded personal-icon geometry and palettes with XPM as control", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    for (const [size, color, geometry, palette] of [
      ["17x11", "#7B2D43", "17 11 2 1", ["sienna", "#800080"]],
      ["96x24", "#7B2D43", "48 12 2 1", ["sienna", "#800080"]],
      ["24x96", "#787878", "12 48 1 1", ["gray47"]],
    ] as const) {
      const result = await shell.exec(`magick -size ${size} xc:'${color}' -write picon:icon -write xpm:control -format '%wx%h' info:`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, size, "writing PICON must not resize the image stack");
      const text = new TextDecoder().decode(await readFuseFile(fs, "/icon"));
      const strings = text.split("\n").filter(line => line.startsWith('"')).map(line => line.slice(1, line.lastIndexOf('"')));
      assert.equal(strings[0], geometry);
      assert.deepEqual(strings.slice(1, palette.length + 1).map(line => line.slice(4)), palette);
      const control = decodeImage(await readFuseFile(fs, "/control"));
      assert.equal(`${control.width}x${control.height}`, size);
      assert.deepEqual(Array.from(control.data.slice(0, 4)), color === "#7B2D43" ? [123, 45, 67, 255] : [120, 120, 120, 255]);
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});

for (const admission of ["memory", "cpu"] as const) {
  test(`PICON ${admission} refusal preserves existing output and prefix paths`, async () => {
    const fs = createMemoryFuseFileSystem(), reason = new Error(`${admission} budget exhausted`);
    const original = Uint8Array.of(1, 2, 3), stderr: Uint8Array[] = [];
    try {
      await writeFuseFile(fs, "/prefpicon", original);
      const result = await createMagickCommand().execute({
        command: "magick", args: ["-size", "17x11", "xc:red", "picon:prefpicon"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
        stdout: { async write() { assert.fail("output before admission"); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        ...(admission === "memory" ? { memoryBudget: { reserve() { throw reason; } } } : { checkBudget() { throw reason; } }),
      });
      assert.equal(result.exitCode, 1);
      assert.ok(Buffer.concat(stderr).toString().includes(reason.message), Buffer.concat(stderr).toString());
      assert.deepEqual(await readFuseFile(fs, "/prefpicon"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["prefpicon"]);
    } finally { await fs.destroy(); }
  });
}

test("PICON stdout respects the output limit and releases memory", async () => {
  const fs = createMemoryFuseFileSystem(), stderr: Uint8Array[] = [];
  let reserved = 0, released = 0;
  try {
    const result = await createMagickCommand({ limits: { maxOutputBytes: 16 } }).execute({
      command: "magick", args: ["-size", "17x11", "xc:red", "picon:-"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
      stdout: { async write() { assert.fail("output beyond limit"); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { released += bytes; }; } },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(Buffer.concat(stderr).toString(), "magick: Media output limit exceeded\n");
    assert.ok(reserved > 0);
    assert.equal(released, reserved);
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  } finally { await fs.destroy(); }
});

test("cancelling PICON conversion closes input and preserves the destination", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const reason = new Error("cancel PICON input"), original = Uint8Array.of(1, 2, 3);
  let returned = false, reserved = 0;
  try {
    await writeFuseFile(fs, "/prefpicon", original);
    await assert.rejects(Promise.resolve(createMagickCommand().execute({
      command: "magick", args: ["-size", "17x11", "-depth", "8", "rgba:-", "picon:prefpicon"],
      fs, cwd: "/", env: {}, signal: controller.signal,
      stdin: { [Symbol.asyncIterator]() { return {
        next() { controller.abort(reason); return new Promise<IteratorResult<Uint8Array>>(() => {}); },
        async return() { returned = true; return { done: true as const, value: undefined }; },
      }; } },
      stdout: { async write() { assert.fail("output after cancellation"); } }, stderr: { async write() {} },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
    })), error => error === reason);
    assert.equal(returned, true);
    assert.equal(reserved, 0);
    assert.deepEqual(await readFuseFile(fs, "/prefpicon"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["prefpicon"]);
  } finally { await fs.destroy(); }
});
