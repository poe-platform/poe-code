import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage, readImageMetadata } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";
import { runMagickCli, runMagickCliSync } from "./index.js";
import fixture from "./iptc-output-fixture.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-35 output for JPEG APP13 resource 0x0404:
// IPTC 2:5="Tulip", 2:120="Local red", with EXIF orientation 6.
const input = Uint8Array.from(Buffer.from(fixture.jpeg, "hex"));
const profile = Uint8Array.from(Buffer.from(fixture.iptc, "hex"));

for (const mode of ["sync", "map", "retained"] as const) {
  it(`extracts exact IPTC bytes without changing the image (${mode})`, async () => {
    const files = new Map([["/tagged.jpg", input.slice()]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/tagged.jpg", input);
    const run = (args: string[]) => mode === "sync" ? runMagickCliSync(args, files)
      : runMagickCli(args, mode === "map" ? files : { filesystem, cwd: "/" });
    const read = (path: string) => mode === "retained" ? readFuseFile(filesystem, path) : files.get(path)!;
    const identify = ["identify", "-format", "%wx%h|%[profiles]|%[orientation]", "/tagged.jpg"];
    expect(await run(identify)).toMatchObject({ exitCode: 0, stdout: "3x3|8bim,exif,iptc|RightTop", stderr: "" });
    expect(await run(["/tagged.jpg", "IPTC:/out.bin"])).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    expect(await read("/out.bin")).toEqual(profile);
    expect(files.has("IPTC:/out.bin")).toBe(false);
    expect(await read("/tagged.jpg")).toEqual(input);
    expect(await run(identify)).toMatchObject({ exitCode: 0, stdout: "3x3|8bim,exif,iptc|RightTop", stderr: "" });

    expect(await run(["/tagged.jpg", "-write", "iptc:/intermediate.bin", "/preserved.png"]))
      .toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    expect(await read("/intermediate.bin")).toEqual(profile);
    const output = await read("/preserved.png");
    expect(decodeImage(output).data).toEqual(decodeImage(input).data);
    const before = readImageMetadata(input), after = readImageMetadata(output);
    for (const name of ["iptc", "photoshop", "exif"] as const) expect(after[name]).toEqual(before[name]);
    expect((await run(["/tagged.jpg", "IPTC:-"])).stdoutBytes).toEqual(profile);
    expect((await run(["/tagged.jpg", "-strip", "IPTC:/out.bin"])).exitCode).toBe(1);
    expect(await read("/out.bin")).toEqual(profile);
    if (mode === "retained") {
      const chunks: Uint8Array[] = [];
      expect(await runMagickCli(["/tagged.jpg", "IPTC:-"], {
        filesystem, cwd: "/", stdout: { write: async chunk => { chunks.push(chunk.slice()); } }
      })).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
      expect(Buffer.concat(chunks)).toEqual(Buffer.from(profile));
    }
  });
}
