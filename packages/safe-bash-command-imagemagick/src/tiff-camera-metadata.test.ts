import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { onTestFinished, expect, it } from "vitest";

import { decodeImage, readImageMetadata } from "@poe-code/image-ast/portable";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

const input = readFileSync(new URL("../../image-ast/src/fixtures/tiff/ExifTool.tif", import.meta.url));
const format = "%[tiff:make]|%[tiff:model]|%[tiff:software]|%[tiff:timestamp]|%[tiff:endian]|%c";
const expected = "Canon|Canon EOS DIGITAL REBEL|GraphicConverter|2004:02:20 08:07:49|msb|The picture caption";
const properties = {
  "tiff:make": "Canon",
  "tiff:model": "Canon EOS DIGITAL REBEL",
  "tiff:software": "GraphicConverter",
  "tiff:timestamp": "2004:02:20 08:07:49",
  "tiff:endian": "msb",
  comment: "The picture caption"
};

for (const mode of ["sync", "buffered", "retained", "command"] as const) {
  it(`identifies TIFF camera metadata and retains it through PNG conversion (${mode})`, async () => {
    const files = new Map([["/input.tif", input as Uint8Array]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.tif", input);
    const run = async (args: string[]) => {
      if (mode !== "command") return mode === "sync" ? runMagickCliSync(args, files) : runMagickCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
      let stdout = "", stderr = "";
      const result = await createMagickCommand().execute({
        command: "magick", args, cwd: "/", env: {}, fs: filesystem,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      return { ...result, stdout, stderr };
    };
    for (const ping of [false, true]) {
      expect(await run(["identify", ...(ping ? ["-ping"] : []), "-format", format, "/input.tif"]))
        .toMatchObject({ exitCode: 0, stdout: expected, stderr: "" });
    }
    const original = decodeImage(input);
    expect(original).toMatchObject({ width: 160, height: 120, density: 180, resolution: { x: 180, y: 180, unit: "inch" }, properties });
    expect(original.icc?.length).toBeGreaterThan(0);
    for (const strip of [false, true]) {
      expect(await run(["/input.tif", ...(strip ? ["-strip"] : []), "/output.png"]))
        .toMatchObject({ exitCode: 0, stderr: "" });
      const output = mode === "retained" || mode === "command" ? await readFuseFile(filesystem, "/output.png") : files.get("/output.png")!;
      const metadata = readImageMetadata(output);
      if (strip) {
        for (const key of Object.keys(properties)) expect(metadata.properties?.[key]).toBeUndefined();
      } else {
        expect(metadata.properties).toMatchObject(properties);
        expect(metadata.resolution).toEqual({ x: 7086, y: 7086, unit: "meter" });
        expect(await run(["identify", "-format", format, "/output.png"]))
          .toMatchObject({ exitCode: 0, stdout: expected, stderr: "" });
      }
      expect(metadata.icc).toEqual(strip ? undefined : original.icc);
      expect(decodeImage(output).data).toEqual(original.data);
    }
  });
}

it("preserves independently decoded TIFF pixels and ICC bytes", () => {
  // RGBA and embedded ICC SHA-256 values independently obtained with Pillow.
  const original = decodeImage(input);
  expect(createHash("sha256").update(original.data).digest("hex"))
    .toBe("e6840f827da483f8cc08f81a5a8e8f64c6b50660f3b3a98b14cb193b8de9374f");
  expect(createHash("sha256").update(original.icc!).digest("hex"))
    .toBe("2b3aa1645779a9e634744faf9b01e9102b0c9b88fd6deced7934df86b949af7e");
  expect(readImageMetadata(input).properties).toMatchObject(properties);
});
