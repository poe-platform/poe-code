import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createConvertCommand } from "../src/commands/imagemagick/index.js";

// Recorded ImageMagick 7.1.2-38 Q16-HDRI WASM output: selected cyan edits,
// untouched magenta/yellow/black, and opaque alpha. Integer output still clamps.
const cases = [
  { depth: 16, operation: "Add", operand: "0", expected: "8080808080808080ffff" },
  { depth: 32, operation: "Add", operand: "0", expected: "3f0080813f0080813f0080813f0080813f800000" },
  { depth: 64, operation: "Add", operand: "0", expected: "3fe01010101010103fe01010101010103fe01010101010103fe01010101010103ff0000000000000" },
  { depth: 16, operation: "Multiply", operand: "3", expected: "ffff808080808080ffff" },
  { depth: 32, operation: "Multiply", operand: "3", expected: "3fc0c0c13f0080813f0080813f0080813f800000" },
  { depth: 64, operation: "Multiply", operand: "3", expected: "3ff81818181818183fe01010101010103fe01010101010103fe01010101010103ff0000000000000" },
  { depth: 16, operation: "Add", operand: "-100%", expected: "0000808080808080ffff" },
  { depth: 32, operation: "Add", operand: "-100%", expected: "beff00ff3f0080813f0080813f0080813f800000" },
  { depth: 64, operation: "Add", operand: "-100%", expected: "bfdfe01fe01fe0203fe01010101010103fe01010101010103fe01010101010103ff0000000000000" }
];

for (const { depth, operation, operand, expected } of cases) {
  test(`bundled convert exports raw CMYK/CMYKA ${depth}-bit ${operation} ${operand}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.miff", new Uint8Array([128, 128, 128, 128, 255]));
      const stderr: Uint8Array[] = [];
      const result = await createConvertCommand().execute({
        command: "convert",
        args: ["-size", "1x1", "-depth", "8", "cmyka:/in.miff", "-channel", "R",
          "-evaluate", operation, operand, "+channel", "-depth", String(depth), "-endian", "MSB",
          ...(depth === 16 ? [] : ["-define", "quantum:format=floating-point"]),
          "-write", "cmyka:/out", "-write", "cmyk:/inks", "-format", "%wx%h", "info:/meta"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), expected);
      assert.equal(Buffer.from(await readFuseFile(fs, "/inks")).toString("hex"), expected.slice(0, depth));
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/meta")), "1x1");
    } finally {
      await fs.destroy();
    }
  });
}
