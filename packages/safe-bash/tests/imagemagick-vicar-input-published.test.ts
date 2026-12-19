import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { Shell } from "../src/shell/index.js";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";

// ImageMagick 7.1.2-37 Q8 fixture: LBLSIZE=4096, FORMAT=BYTE, ORG=BSQ,
// NS=NL=RECSIZE=64, NB=1, NBB=NLB=0. One top-down grayscale plane.
const input = readFileSync(new URL("./fixtures/imagemagick-input.vicar", import.meta.url));
const expected = Uint8Array.from([...input.subarray(4096)].flatMap(value => [value, value, value, 255]));

test("bundled ImageMagick reads VICAR by filename and explicit coder", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/input.vicar", input);
    for (const source of ["input.vicar", "vicar:input.vicar", "VICAR:input.vicar"]) {
      const identified = await shell.exec(`magick identify -format '%m %w %h;' ${source}`);
      assert.equal(identified.exitCode, 0, identified.stderr);
      assert.equal(identified.stderr, "");
      assert.equal(identified.stdout, "VICAR 64 64;");

      const converted = await shell.exec(`magick ${source} -depth 8 output.png`);
      assert.equal(converted.exitCode, 0, converted.stderr);
      assert.equal(converted.stderr, "");
      const image = decodeImage(await readFuseFile(fs, "/output.png"));
      assert.equal(image.format, "png");
      assert.equal(image.width, 64);
      assert.equal(image.height, 64);
      assert.deepEqual(image.data, expected);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.vicar"), new Uint8Array(input));
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.vicar", "output.png"]);
  } finally { await shell.dispose(); await fs.destroy(); }
});

for (const admission of ["memory", "input"] as const) {
  test(`VICAR ${admission} refusal preserves the destination and releases memory`, async () => {
    const fs = createMemoryFuseFileSystem(), reason = new Error("VICAR memory budget exhausted");
    const original = Uint8Array.of(1, 2, 3), stderr: Uint8Array[] = [];
    let live = 0;
    try {
      await writeFuseFile(fs, "/input.vicar", input);
      await writeFuseFile(fs, "/output.png", original);
      const execution = Promise.resolve(createMagickCommand({ limits: admission === "input" ? { maxInputBytes: 4095 } : {} }).execute({
        command: "magick", args: ["vicar:input.vicar", "-depth", "8", "output.png"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(5000), stdin: toByteSource(""),
        stdout: { async write() { assert.fail("output before admission"); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        memoryBudget: { reserve(bytes) { if (admission === "memory") throw reason; live += bytes; return () => { live -= bytes; }; } },
      }));
      if (admission === "memory") await assert.rejects(execution, error => error === reason);
      else {
        assert.equal((await execution).exitCode, 1);
        assert.ok(Buffer.concat(stderr).toString().includes("Media input limit exceeded"));
      }
      assert.equal(live, 0);
      assert.deepEqual(await readFuseFile(fs, "/output.png"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.vicar", "output.png"]);
    } finally { await fs.destroy(); }
  });
}

test("cancelling VICAR file input preserves the destination and releases memory", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const reason = new Error("cancel VICAR input"), original = Uint8Array.of(1, 2, 3);
  let live = 0, reads = 0;
  try {
    await writeFuseFile(fs, "/input.vicar", input);
    await writeFuseFile(fs, "/output.png", original);
    const observed = { ...fs, async read(...args: Parameters<typeof fs.read>) {
      const bytes = await fs.read(...args);
      reads++;
      controller.abort(reason);
      return bytes;
    } };
    await assert.rejects(Promise.resolve(createMagickCommand().execute({
      command: "magick", args: ["vicar:input.vicar", "-depth", "8", "output.png"],
      fs: observed, cwd: "/", env: {}, signal: controller.signal, stdin: toByteSource(""),
      stdout: { async write() { assert.fail("output after cancellation"); } }, stderr: { async write() {} },
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
    })), error => error === reason);
    assert.ok(reads > 0);
    assert.equal(live, 0);
    assert.deepEqual(await readFuseFile(fs, "/output.png"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.vicar", "output.png"]);
  } finally { await fs.destroy(); }
});
