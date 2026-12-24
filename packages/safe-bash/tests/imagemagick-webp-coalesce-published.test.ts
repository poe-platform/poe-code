import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createConvertCommand } from "../src/commands/imagemagick/index.js";
import reference from "./fixtures/imagemagick/webp-coalesce.json" with { type: "json" };

// Recorded independent Q8 reference; A, B, ... index its RGBA palette.
// No reference executable runs in tests.
// ANMF flags: bit 0 disposes to background, bit 1 replaces instead of blending.
for (const { alpha, blue, green, pixels } of reference.cases)
for (const delays of [[75, 195, 250, 1000], [10, 20, 30, 40]]) {
  test(`bundled WebP coalesce: alpha=${alpha}, flags=${blue}/${green}, delays=${delays}`, async () => {
    const input = Buffer.from(reference.inputs[alpha]!, "base64");
    let frame = 0;
    for (let offset = 12; offset < input.length;) {
      const length = input.readUInt32LE(offset + 4);
      if (input.toString("ascii", offset, offset + 4) === "ANMF") {
        if (frame === 1) input[offset + 23] = blue;
        if (frame === 2) input[offset + 23] = green;
        input.writeUIntLE(delays[frame++]!, offset + 20, 3);
      }
      offset += 8 + length + length % 2;
    }
    const fs = createMemoryFuseFileSystem();
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    try {
      await writeFuseFile(fs, "/in.webp", input);
      const result = await createConvertCommand().execute({
        command: "convert",
        args: ["/in.webp", "-coalesce", "-depth", "8", "-write", "rgba:/all",
          "-format", "%T;", "-write", "info:", "-delete", "0,2", "-write", "rgba:/selected", "info:"],
        fs, cwd: "/", env: {}, stdin: (async function* () {})(), signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      assert.equal(Buffer.concat(stdout).toString(), [...delays, delays[1], delays[3]].join(";") + ";");
      const expected = Uint8Array.from([...pixels].flatMap(pixel => reference.palette[pixel.charCodeAt(0) - 65]!));
      const all = await readFuseFile(fs, "/all");
      assert.equal(all.length, 4 * 4 * 4 * 4);
      for (let i = 0; i < all.length; i++) {
        // Q16-HDRI and Q8 may round partially blended RGB one level apart.
        const tolerance = alpha === 1 && i % 4 !== 3 ? 1 : 0;
        assert.ok(Math.abs(all[i]! - expected[i]!) <= tolerance,
          `RGBA byte ${i}: expected ${expected[i]}, received ${all[i]}`);
      }
      const selected = await readFuseFile(fs, "/selected");
      assert.deepEqual(selected, Uint8Array.from([...all.subarray(64, 128), ...all.subarray(192, 256)]));
      assert.deepEqual(await readFuseFile(fs, "/in.webp"), new Uint8Array(input));
    } finally {
      await fs.destroy();
    }
  });
}
