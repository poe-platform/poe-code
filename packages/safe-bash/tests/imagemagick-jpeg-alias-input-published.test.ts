import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { Shell } from "../src/shell/index.js";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";
import reference from "./fixtures/imagemagick/jpeg-alias-input.json" with { type: "json" };

for (const coder of ["jpe", "jps", "pjpeg"]) {
  const expected = coder === "pjpeg" ? reference.pjpeg : reference.jpeg;
  const input = Buffer.from(expected.input, "base64");
  test(`published ImageMagick resolves ${coder} filenames and coder prefixes`, async () => {
    const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
      const filename = `input.${coder}`;
      await writeFuseFile(fs, "/" + filename, input);
      await writeFuseFile(fs, "/input.bin", input);
      await writeFuseFile(fs, "/unregistered:" + filename, input);
      for (const source of [filename, `${coder}:${filename}`, `${coder.toUpperCase()}:input.bin`, `unregistered:${filename}`]) {
        const identified = await shell.exec(`magick identify -format '%m %w %h;' ${source}`);
        assert.equal(identified.exitCode, 0, identified.stderr);
        assert.equal(identified.stderr, "");
        assert.equal(identified.stdout, `${source.toLowerCase().startsWith(`${coder}:`) ? coder.toUpperCase() : "JPEG"} 64 64;`);
        const converted = await shell.exec(`magick ${source} -depth 8 out.png`);
        assert.equal(converted.exitCode, 0, converted.stderr);
        assert.equal(converted.stderr, "");
        const image = decodeImage(await readFuseFile(fs, "/out.png"));
        assert.equal(image.width, expected.width);
        assert.equal(image.height, expected.height);
        assert.equal(createHash("sha256").update(image.data).digest("hex"), expected.sha256);
        for (const { index, rgba } of expected.pixels) assert.deepEqual([...image.data.subarray(index * 4, index * 4 + 4)], rgba);
      }
      const ping = await shell.exec(`magick identify -limit memory 0 -limit disk 0 -ping -format '%m %w %h;' ${coder}:${filename}`);
      assert.equal(ping.exitCode, 0, ping.stderr);
      assert.equal(ping.stderr, "");
      assert.equal(ping.stdout, `${coder.toUpperCase()} 64 64;`);
      assert.deepEqual(await readFuseFile(fs, "/" + filename), new Uint8Array(input));
    } finally { await shell.dispose(); await fs.destroy(); }
  });

  test(`published ImageMagick decodes buffered ${coder} stdin`, async () => {
    const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [];
    try {
      const result = await createMagickCommand().execute({
        command: "magick", args: [`${coder}:-`, "-depth", "8", "rgba:-"],
        fs, cwd: "/", env: {}, stdin: toByteSource(input), signal: AbortSignal.timeout(5000),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
      });
      assert.equal(result.exitCode, 0);
      assert.equal(createHash("sha256").update(Buffer.concat(stdout)).digest("hex"), expected.sha256);
    } finally { await fs.destroy(); }
  });
}

for (const refusal of ["memory", "cancel"] as const) {
  test(`JPEG alias input respects ${refusal} refusal without replacing output`, async () => {
    const memory = createMemoryFuseFileSystem(), controller = new AbortController();
    const reason = new Error(`JPEG ${refusal} refused`), original = Uint8Array.of(42);
    let reserved = 0, reads = 0;
    const fs = { ...memory, async read(...args: Parameters<typeof memory.read>) {
      assert.ok(reserved > 0, "reserve storage before reading input");
      const bytes = await memory.read(...args);
      assert.ok(bytes.length <= 65536, "bound input transfers");
      reads++;
      controller.abort(reason);
      return bytes;
    } };
    try {
      await writeFuseFile(memory, "/input.pjpeg", Buffer.from(reference.pjpeg.input, "base64"));
      await writeFuseFile(memory, "/out.png", original);
      await assert.rejects(async () => createMagickCommand().execute({
        command: "magick", args: ["pjpeg:input.pjpeg", "-depth", "8", "out.png"],
        fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: controller.signal,
        stdout: { async write() { assert.fail("unexpected output"); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
        memoryBudget: { reserve(bytes) {
          if (refusal === "memory") throw reason;
          reserved += bytes;
          return () => { reserved -= bytes; };
        } },
      }), error => error === reason);
      assert.equal(reserved, 0);
      if (refusal === "memory") assert.equal(reads, 0);
      else assert.ok(reads > 0);
      assert.deepEqual(await readFuseFile(memory, "/out.png"), original);
    } finally { await memory.destroy(); }
  });
}
