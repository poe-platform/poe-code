import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { onTestFinished, expect, it } from "vitest";

import { decodeImage, readImageMetadata } from "@poe-code/image-ast/portable";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

const input = readFileSync(new URL("../../image-ast/src/fixtures/tiff/ExifTool.tif", import.meta.url));
const iptc = Uint8Array.from(input.subarray(388, 672));

// Independent JPEG/Photoshop resource reader: verify serialized IIM, not our decoder's model.
function jpegIptc(bytes: Uint8Array): Uint8Array | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 2; at < bytes.length && bytes[at + 1] !== 0xda;) {
    const marker = bytes[at + 1], end = at + 2 + view.getUint16(at + 2);
    if (marker === 0xed && new TextDecoder().decode(bytes.subarray(at + 4, at + 18)) === "Photoshop 3.0\0") {
      for (let resource = at + 18; resource + 12 <= end;) {
        expect(new TextDecoder().decode(bytes.subarray(resource, resource + 4))).toBe("8BIM");
        const id = view.getUint16(resource + 4), nameSize = bytes[resource + 6]! + 1;
        const sizeAt = resource + 6 + nameSize + (nameSize % 2), length = view.getUint32(sizeAt);
        expect(sizeAt + 4 + length).toBeLessThanOrEqual(end);
        if (id === 0x0404) return bytes.slice(sizeAt + 4, sizeAt + 4 + length);
        resource = sizeAt + 4 + length + (length % 2);
      }
    }
    at = end;
  }
}

for (const mode of ["sync", "buffered", "retained", "command"] as const) {
  it(`preserves TIFF IPTC records in JPEG and removes them explicitly (${mode})`, async () => {
    expect(createHash("sha256").update(iptc).digest("hex")).toBe("5dedf9127f564c0cc28bc1d4c0f3b92d22723c604486d8b53bfa9639b0a974b1");
    const files = new Map([["/input.tif", input as Uint8Array]]), filesystem = createMemoryFuseFileSystem();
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
    const read = async (name: string) => mode === "retained" || mode === "command" ? readFuseFile(filesystem, name) : files.get(name)!;
    for (const ping of [false, true]) {
      expect(await run(["identify", ...(ping ? ["-ping"] : []), "-format", "%[profiles]", "/input.tif"]))
        .toMatchObject({ exitCode: 0, stdout: "icc,iptc", stderr: "" });
    }
    expect(await run(["/input.tif", "/output.jpg"])).toMatchObject({ exitCode: 0, stderr: "" });
    const jpeg = await read("/output.jpg");
    expect(jpegIptc(jpeg)).toEqual(iptc);
    expect(readImageMetadata(jpeg).iptc).toEqual(iptc);
    expect(decodeImage(jpeg).iptc).toEqual(iptc);
    expect(await run(["identify", "-ping", "-format", "%[profiles]", "/output.jpg"]))
      .toMatchObject({ exitCode: 0, stdout: "8bim,icc,iptc", stderr: "" });
    for (const source of ["/input.tif", "/output.jpg"]) for (const options of [["-strip"], ["+profile", "iptc"], ["+profile", "*"]]) {
      expect(await run([source, ...options, "/stripped.jpg"])).toMatchObject({ exitCode: 0, stderr: "" });
      const stripped = await read("/stripped.jpg");
      expect(jpegIptc(stripped)).toBeUndefined();
      expect(readImageMetadata(stripped).iptc).toBeUndefined();
    }
    expect(await run(["-size", "1x1", "xc:red", "/plain.jpg"])).toMatchObject({ exitCode: 0, stderr: "" });
    expect(jpegIptc(await read("/plain.jpg"))).toBeUndefined();
  });
}
