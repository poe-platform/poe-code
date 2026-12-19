import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runMagickCli } from "./index.js";

const pixels = Uint8Array.from({ length: 36 }, (_, i) => i * 7);
const header = new TextEncoder().encode("P7\nWIDTH 4\nHEIGHT 3\nDEPTH 3\nMAXVAL 255\nTUPLTYPE RGB\nENDHDR\n");
const input = new Uint8Array(header.length + pixels.length);
input.set(header);
input.set(pixels, header.length);

for (const coder of ["TIFF", "TIFF64"]) for (const retained of [false, true]) {
  it.each(["abc", "Page name example"])(`writes PageName with ${coder}, retained=${retained}, label=%s`, async label => {
    const files = new Map([["/in.pam", input]]);
    const filesystem = retained ? createMemoryFuseFileSystem() : undefined;
    if (filesystem) {
      onTestFinished(() => filesystem.destroy());
      await writeFuseFile(filesystem, "/in.pam", input);
    }
    const args = ["/in.pam", "-set", "label", label, "-set", "comment", "Description example", "-compress", "None", `${coder}:/out.tif`];
    const result = filesystem ? await runMagickCli(args, { filesystem, cwd: "/" }) : await runConvertCli(args, files);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const bytes = filesystem ? await readFuseFile(filesystem, "/out.tif") : files.get("/out.tif")!;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const big = coder === "TIFF64", little = bytes[0] === 73;
    const number = (at: number) => big ? Number(view.getBigUint64(at, little)) : view.getUint32(at, little);
    const directory = number(big ? 8 : 4), count = big ? number(directory) : view.getUint16(directory, little);
    const text = new Map<number, Uint8Array>();
    for (let i = 0; i < count; i++) {
      const at = directory + (big ? 8 : 2) + i * (big ? 20 : 12), tag = view.getUint16(at, little);
      if (tag !== 270 && tag !== 285) continue;
      expect(view.getUint16(at + 2, little)).toBe(2);
      const length = number(at + 4), value = at + (big ? 12 : 8);
      const start = length <= (big ? 8 : 4) ? value : number(value);
      text.set(tag, bytes.slice(start, start + length));
    }
    expect(text.get(285)).toEqual(new TextEncoder().encode(label + "\0"));
    expect(text.get(270)).toEqual(new TextEncoder().encode("Description example\0"));
    expect([...decodeImage(bytes).data]).toEqual(Array.from({ length: 12 }, (_, i) => [...pixels.slice(i * 3, i * 3 + 3), 255]).flat());
  });
}
