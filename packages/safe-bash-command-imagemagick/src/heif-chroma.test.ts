import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli } from "./index.js";

const input = Buffer.concat([
  Buffer.from("P7\nWIDTH 8\nHEIGHT 6\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
  Buffer.from("0d33590354586a209b7d7b3de2a28c5a29c79d7770ecae94b711bfb1fe36d0ce455be1eb8c80f208d3a503251aca144261ef255fa814367cef394799365e58b67d8369d3c4a87af00bcd8b0d52f29c2a9917ad47e03cbe642761cf816e86e09eb5abf1bbfcd002d843f513f58a1a2412d13f352f1864464c5f895769a6ae6886edd379a334f88ac07b1d9bddc242acfa0967bd17508cce3497b1df51ded6f06e25fb018b6c2012a8b34523c5fa6a34e2418f45ff88b4561ccfd9673916fe7856", "hex")
]);

// ISO/IEC 14496-15 hvcC and AV1 ISOBMFF av1C distinguish color from monochrome alpha.
function colorChroma(bytes: Uint8Array): number[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), result: number[] = [];
  function boxes(start: number, end: number): void {
    for (let offset = start; offset + 8 <= end;) {
      const size = view.getUint32(offset), type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
      expect(size).toBeGreaterThanOrEqual(8);
      expect(offset + size).toBeLessThanOrEqual(end);
      if (["meta", "iprp", "ipco"].includes(type)) boxes(offset + (type === "meta" ? 12 : 8), offset + size);
      if (type === "hvcC") {
        const chroma = bytes[offset + 24]! & 3;
        if (chroma !== 0) result.push(chroma === 3 ? 444 : chroma === 2 ? 422 : 420);
      }
      if (type === "av1C" && !(bytes[offset + 10]! & 16))
        result.push(bytes[offset + 10]! & 8 ? bytes[offset + 10]! & 4 ? 420 : 422 : 444);
      offset += size;
    }
  }
  boxes(0, bytes.length);
  return result;
}

for (const format of ["heic", "avif"]) for (const quality of [75, 100]) for (const retained of [false, true]) {
  it(`encodes explicit HEIF chroma in ${format}, quality=${quality}, retained=${retained}`, async () => {
    const files = new Map([["/in.pam", input]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.pam", input);
    for (const chroma of [420, 444]) {
      const destination = `/out.${format}`;
      const result = await runConvertCli(["/in.pam", "-quality", String(quality), "-define", `heic:chroma=${chroma}`, destination], retained ? { filesystem, cwd: "/" } : files);
      expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      const bytes = retained ? await readFuseFile(filesystem, destination) : files.get(destination)!;
      expect(colorChroma(bytes)).toEqual([chroma]);
      expect(decodeImage(bytes)).toMatchObject({ width: 8, height: 6, hasAlpha: true });
    }
  });
}

for (const retained of [false, true]) {
  it(`clears HEIF chroma after -write, retained=${retained}`, async () => {
    const files = new Map([["/in.pam", input]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.pam", input);
    const result = await runConvertCli(["/in.pam", "-quality", "100", "-define", "heic:chroma=444", "-write", "/copy.heic", "+define", "heic:chroma", "/out.heic"], retained ? { filesystem, cwd: "/" } : files);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    for (const [path, chroma] of [["/copy.heic", 444], ["/out.heic", 420]] as const)
      expect(colorChroma(retained ? await readFuseFile(filesystem, path) : files.get(path)!)).toEqual([chroma]);
  });
}
