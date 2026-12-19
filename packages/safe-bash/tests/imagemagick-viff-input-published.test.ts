import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { Shell } from "../src/shell/index.js";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";

// The VIFF and XV reference inputs are identical: 1024-byte big-endian header,
// 64x64 pixels, four planar byte channels. Independent RGBA decode recorded with
// @imagemagick/magick-wasm 0.0.47 (ImageMagick 7.1.2-37 Q8), explicitly selecting
// each coder. Tests use only the recorded fixture and pixel digest.
const input = readFileSync(new URL("./fixtures/imagemagick-input.viff", import.meta.url));
const rgbaSha256 = "21802562448051450601daf57de624e1b21e70e8d18147acf65f59466d110dd8";

for (const name of ["viff", "xv"]) {
  test(`bundled ImageMagick reads ${name.toUpperCase()} by filename and explicit coder`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
      await writeFuseFile(fs, `/input.${name}`, input);
      for (const source of [`input.${name}`, `${name}:input.${name}`, `${name.toUpperCase()}:input.${name}`]) {
        const identified = await shell.exec(`magick identify -format '%m %w %h;' ${source}`);
        assert.equal(identified.exitCode, 0, identified.stderr);
        assert.equal(identified.stderr, "");
        assert.equal(identified.stdout, `${name.toUpperCase()} 64 64;`);

        const converted = await shell.exec(`magick ${source} -depth 8 output.png`);
        assert.equal(converted.exitCode, 0, converted.stderr);
        assert.equal(converted.stderr, "");
        const image = decodeImage(await readFuseFile(fs, "/output.png"));
        assert.equal(image.format, "png");
        assert.equal(image.width, 64);
        assert.equal(image.height, 64);
        assert.equal(createHash("sha256").update(image.data).digest("hex"), rgbaSha256);
      }
      assert.deepEqual(await readFuseFile(fs, `/input.${name}`), new Uint8Array(input));
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}

for (const refusal of ["memory", "input", "cancel"] as const) {
  test(`VIFF ${refusal} refusal preserves the destination and releases reservations`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const reason = new Error(`VIFF ${refusal} refused`), original = Uint8Array.of(1, 2, 3);
    const stderr: Uint8Array[] = [];
    let live = 0, reads = 0;
    try {
      await writeFuseFile(fs, "/input.viff", input);
      await writeFuseFile(fs, "/output.png", original);
      const observed = { ...fs, async read(...args: Parameters<typeof fs.read>) {
        assert.ok(live > 0, "reserve memory before reading input");
        const bytes = await fs.read(...args);
        reads++;
        if (refusal === "cancel") controller.abort(reason);
        return bytes;
      } };
      const execution = Promise.resolve(createMagickCommand({
        limits: refusal === "input" ? { maxInputBytes: 1023 } : {},
      }).execute({
        command: "magick", args: ["viff:input.viff", "-depth", "8", "output.png"],
        fs: observed, cwd: "/", env: {}, signal: controller.signal, stdin: toByteSource(""),
        stdout: { async write() { assert.fail("output from refused conversion"); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        memoryBudget: { reserve(bytes) {
          if (refusal === "memory") throw reason;
          live += bytes;
          return () => { live -= bytes; };
        } },
      }));
      if (refusal === "input") {
        assert.equal((await execution).exitCode, 1);
        assert.ok(Buffer.concat(stderr).toString().includes("Media input limit exceeded"));
      } else await assert.rejects(execution, error => error === reason);
      assert.equal(live, 0);
      if (refusal === "memory") assert.equal(reads, 0);
      else assert.ok(reads > 0);
      assert.deepEqual(await readFuseFile(fs, "/output.png"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.viff", "output.png"]);
    } finally { await fs.destroy(); }
  });
}
