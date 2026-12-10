import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573,
// vcl/qa/cppunit/png/data/cs5n2c08.png. Native ImageMagick 7.1.2-32
// removes gAMA without changing pixels, and converts linear RGB in either order.
const source = readFileSync(new URL("./fixtures/strip-gamma.png", import.meta.url));

function gammaOffset(png: Uint8Array): number | undefined {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  for (let offset = 8; offset + 12 <= png.length; offset += view.getUint32(offset) + 12) {
    if (String.fromCharCode(...png.subarray(offset + 4, offset + 8)) === "gAMA") return offset;
  }
}

it("pins the original linear RGB fixture", () => {
  expect(createHash("sha256").update(source).digest("hex"))
    .toBe("028fa49fbba3954c2eba27a4c3607196e87c1dae74192df3b3ad7afe5e0a3f0c");
});

for (const mode of ["command", "retained", "buffered", "sync"] as const) {
  for (const numbered of [false, true]) {
    for (const gamma of [100000, 50000, 45455, undefined]) {
      it.each([[], ["-strip"], ["-strip", "-colorspace", "sRGB"], ["-colorspace", "sRGB", "-strip"]])(
        `handles gamma=${gamma} with %j (${mode}, numbered=${numbered})`, async (...options: string[]) => {
          let input = Buffer.from(source);
          const offset = gammaOffset(input)!;
          if (gamma === undefined) input = Buffer.concat([input.subarray(0, offset), input.subarray(offset + 16)]);
          else {
            input.writeUInt32BE(gamma, offset + 8);
            input.writeUInt32BE(crc32(input.subarray(offset + 4, offset + 12)), offset + 12);
          }
          const original = Buffer.from(input);
          const fs = createMemoryFuseFileSystem();
          onTestFinished(() => fs.destroy());
          const files = new Map<string, Uint8Array>([["/input.png", input]]);
          await writeFuseFile(fs, "/input.png", input);
          const args = ["/input.png", ...options, "-write", "/intermediate.png", "-write", "/numbered-%d.png", numbered ? "/final-%d.png" : "/output.png"];
          let stderr = "";
          const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: createCommandArguments(args).args, fs:fs, cwd: "/", env: {},
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
          }) : mode === "sync" ? runMagickCliSync(args, files)
            : await runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
          expect(result.exitCode).toBe(0);
          expect("stderr" in result ? result.stderr : stderr).toBe("");
          const pixels = decodeImage(input).data;
          const expected = options.includes("-colorspace") && gamma === 100000
            ? pixels.map((value, index) => index % 4 === 3 ? value : Math.round(255 * (value / 255 <= 0.0031308
              ? 12.92 * value / 255 : 1.055 * (value / 255) ** (1 / 2.4) - 0.055))) : pixels;
          for (const path of ["/intermediate.png", "/numbered-0.png", numbered ? "/final-0.png" : "/output.png"]) {
            const output = mode === "command" || mode === "retained" ? await readFuseFile(fs, path) : files.get(path)!;
            expect(decodeImage(output).data, path).toEqual(expected);
            const actualOffset = gammaOffset(output);
            if (options.includes("-strip") || gamma === undefined) expect(actualOffset, path).toBeUndefined();
            else expect(new DataView(output.buffer, output.byteOffset).getUint32(actualOffset! + 8)).toBe(gamma);
          }
          expect(input).toEqual(original);
        });
    }
  }
}
