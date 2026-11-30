import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { decodeImage, readImageMetadata } from "@poe-code/image-ast/portable";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

const input = readFileSync(new URL("../../image-ast/src/fixtures/tiff/hopper.iccprofile.tif", import.meta.url));
const profile = Uint8Array.from(input.subarray(204, 3348));
const pixels = Uint8Array.from({ length: 128 * 128 * 4 }, (_, i) => i % 4 === 3 ? 255 : input[3348 + Math.floor(i / 4) * 3 + i % 4]!);

for (const mode of ["sync", "buffered", "retained", "command"] as const) {
  it(`identifies and preserves embedded TIFF ICC on ordinary PNG conversion (${mode})`, async () => {
    const files = new Map([["/input.tif", input as Uint8Array]]);
    const filesystem = new MemoryFileSystem();
    await filesystem.writeFile("/input.tif", input);
    const run = async (args: string[]) => {
      if (mode !== "command") return mode === "sync" ? runMagickCliSync(args, files) : runMagickCli(args, mode === "retained" ? { filesystem, cwd: "/" } : files);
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
      expect(await run(["identify", ...(ping ? ["-ping"] : []), "-format", "%m %wx%h %[profiles]|%[icc:description]", "/input.tif"]))
        .toMatchObject({ exitCode: 0, stdout: "TIFF 128x128 icc|sRGB IEC61966-2.1", stderr: "" });
    }
    for (const strip of [false, true]) {
      expect(await run(["/input.tif", ...(strip ? ["-strip"] : []), "/output.png"])).toMatchObject({ exitCode: 0, stderr: "" });
      const output = (mode === "retained" || mode === "command") ? await filesystem.readFile("/output.png") : files.get("/output.png")!;
      expect(readImageMetadata(output).icc).toEqual(strip ? undefined : profile);
      expect(decodeImage(output).data).toEqual(pixels);
    }
  });
}
