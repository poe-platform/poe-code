import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { onTestFinished, expect, it } from "vitest";

import { readImageMetadata } from "@poe-code/image-ast/portable";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// Pillow Tests/images/rgb.jpg at 9990410f002fe8e8667511e53f7454d71cb8fbda.
const input = readFileSync(new URL("../../image-ast/src/fixtures/jpeg-photoshop.jpg", import.meta.url));
const resources = Uint8Array.from(input.subarray(2010, 5136));
function photoshop(bytes: Uint8Array): Uint8Array | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 2; at < bytes.length && bytes[at + 1] !== 0xda;) {
    const end = at + 2 + view.getUint16(at + 2);
    if (bytes[at + 1] === 0xed && new TextDecoder().decode(bytes.subarray(at + 4, at + 18)) === "Photoshop 3.0\0") return bytes.slice(at + 18, end);
    at = end;
  }
}

for (const mode of ["sync", "buffered", "retained", "command"] as const) {
  it(`preserves Photoshop resources in JPEG and removes them explicitly (${mode})`, async () => {
    expect(createHash("sha256").update(input).digest("hex")).toBe("5bfb9390be297169d3f7507ffc23cbf0bd2418ffa58c819bc108c6ac05967e49");
    const control = Buffer.concat([input.subarray(0, 1992), input.subarray(5136)]);
    const files = new Map([["/input.jpg", input as Uint8Array], ["/control.jpg", control]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.jpg", input);
    await writeFuseFile(filesystem, "/control.jpg", control);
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
    const read = async (name: string) => mode === "retained" || mode === "command" ? readFuseFile(filesystem, name) : files.get(name)!;
    for (const ping of [false, true]) {
      expect(await run(["identify", ...(ping ? ["-ping"] : []), "-format", "%[profiles]", "/input.jpg"]))
        .toMatchObject({ exitCode: 0, stdout: "8bim,exif,icc,xmp", stderr: "" });
    }
    expect(await run(["/input.jpg", "/output.jpg"])).toMatchObject({ exitCode: 0, stderr: "" });
    const jpeg = await read("/output.jpg");
    expect(photoshop(jpeg)).toEqual(resources);
    for (const name of ["icc", "xmp"] as const) expect(readImageMetadata(jpeg)[name]).toEqual(Uint8Array.from(readImageMetadata(input)[name]!));
    expect(readImageMetadata(jpeg).exif).toHaveLength(readImageMetadata(input).exif!.length);
    expect(readImageMetadata(jpeg)).toMatchObject({ density: 300, orientation: 1 });
    expect(await run(["/control.jpg", "/control-out.jpg"])).toMatchObject({ exitCode: 0, stderr: "" });
    expect(photoshop(await read("/control-out.jpg"))).toBeUndefined();
    expect(await run(["identify", "-format", "%[profiles]", "/control.jpg"])).toMatchObject({ stdout: "exif,icc,xmp" });

    expect(await run(["identify", "-ping", "-format", "%[profiles]", "/output.jpg"]))
      .toMatchObject({ exitCode: 0, stdout: "8bim,exif,icc,xmp", stderr: "" });
    for (const source of ["/input.jpg", "/output.jpg"]) for (const options of [["-strip"], ["+profile", "8bim"], ["+profile", "*"]]) {
      expect(await run([source, ...options, "/stripped.jpg"])).toMatchObject({ exitCode: 0, stderr: "" });
      const stripped = await read("/stripped.jpg");
      expect(photoshop(stripped)).toBeUndefined();
      expect(readImageMetadata(stripped).iptc).toBeUndefined();
    }
    expect(await run(["-size", "1x1", "xc:red", "/plain.jpg"])).toMatchObject({ exitCode: 0, stderr: "" });
    expect(photoshop(await read("/plain.jpg"))).toBeUndefined();
  });
}
