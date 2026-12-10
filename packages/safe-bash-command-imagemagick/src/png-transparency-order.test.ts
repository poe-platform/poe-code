import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { deflateSync } from "node:zlib";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, runConvertCliSync } from "./index.js";

function png(placement: string): Uint8Array {
  const chunk = (name: string, data: Uint8Array) => {
    const bytes = new Uint8Array(data.length + 12);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, data.length);
    bytes.set(new TextEncoder().encode(name), 4);
    bytes.set(data, 8);
    let crc = 0xffffffff;
    for (const byte of bytes.subarray(4, -4)) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    view.setUint32(bytes.length - 4, (crc ^ 0xffffffff) >>> 0);
    return bytes;
  };
  const compressed = deflateSync(Uint8Array.of(0, 17, 34, 51, 68, 85, 102));
  const indexed = placement === "before-palette" || placement === "palette-valid";
  const key = chunk("tRNS", Uint8Array.from(indexed ? [0, 128] : [0, 17, 0, 34, 0, 51]));
  return Buffer.concat([
    Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
    chunk("IHDR", Uint8Array.of(0, 0, 0, 2, 0, 0, 0, 1, 8, indexed ? 3 : 2, 0, 0, 0)),
    ...(placement === "before-palette" ? [key] : []),
    ...(indexed ? [chunk("PLTE", Uint8Array.of(17, 34, 51, 68, 85, 102))] : []),
    ...(placement === "valid" || placement === "palette-valid" ? [key] : []),
    chunk("IDAT", indexed ? deflateSync(Uint8Array.of(0, 0, 1)) : compressed),
    ...(placement === "late" ? [key] : []),
    chunk("IEND", new Uint8Array())
  ]);
}

for (const mode of ["buffered", "command"] as const) {
  it.each(["valid", "palette-valid", "late", "before-palette", "none"])(`applies only correctly positioned transparency: %s (${mode})`, async placement => {
    const input = png(placement), keep = new TextEncoder().encode("keep");
    const files = new Map([["/in.png", input], ["/out.png", keep]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.png", input);
    await writeFuseFile(fs, "/out.png", keep);
    const args = ["/in.png", "/out.png"];
    let stderr = "";
    const result = mode === "buffered" ? runConvertCliSync(args, files) : await createMagickCommand().execute({
      command: "magick", args: createCommandArguments(args).args, fs:fs, cwd: "/", env: {},
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { write: async () => {} }, stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } }
    });
    const output = mode === "buffered" ? files.get("/out.png")! : await readFuseFile(fs, "/out.png");
    expect(result.exitCode).toBe(0);
    const invalid = placement === "late" || placement === "before-palette";
    expect("stderr" in result ? result.stderr : stderr).toContain(invalid ? "tRNS: out of place" : "");
    const valid = placement === "valid" || placement === "palette-valid";
    expect(decodeImage(output).data).toEqual(Uint8Array.of(17, 34, 51, valid ? 0 : 255, 68, 85, 102, placement === "palette-valid" ? 128 : 255));
  });
}
