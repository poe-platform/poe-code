import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts";
import { makeChunk } from "../tests/png-chunk.js";
import { decodeImage } from "@poe-code/image-ast";
import { createIdentifyCommand, createMagickCommand, runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";

// ImageMagick www/image/black.png, with only vpAg dimensions and its CRC changed.
const input = Uint8Array.from(Buffer.from("89504e470d0a1a0a0000000d494844520000004000000040010000000082124c7300000002624b47440000aa8d2332000000097048597300000048000000480046c96b3e00000009767041670000008000000060006e9fc2760000000f4944415478da63601805a3807c000002400001e04d1d440000000049454e44ae426082", "hex"));

for (const [pageWidth, pageHeight] of [[128, 96], [0, 0], [0, 96], [128, 0]]) {
  const payload = new Uint8Array(9), view = new DataView(payload.buffer);
  view.setUint32(0, pageWidth!); view.setUint32(4, pageHeight!);
  const offset = Buffer.from(input).indexOf("vpAg") - 4;
  const source = Uint8Array.from(Buffer.concat([input.subarray(0, offset), makeChunk("vpAg", payload), input.subarray(offset + 21)]));
  const width = pageWidth || 64, height = pageHeight || 64;
  const geometry = `${width}x${height}+0+0`;
  for (const mode of ["command", "async", "sync"] as const) {
    it.each(["copy", "flatten"])(`preserves PNG pixels for page ${pageWidth}x${pageHeight} (${mode}, %s)`, async operation => {
      const files = new Map([["/input.png", source]]), fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/input.png", source);
      const args = ["/input.png", ...(operation === "flatten" ? ["-background", "white", "-flatten"] : []), "/out.png"];
      const result = mode === "command" ? await createMagickCommand().execute({ command: "magick",
        args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { write: async () => {} }, stderr: { write: async () => {} } })
        : mode === "sync" ? runConvertCliSync(args, files) : await runConvertCli(args, files);
      expect(result.exitCode).toBe(0);
      const decoded = decodeImage(mode === "command" ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!);
      const rasterWidth = operation === "copy" ? 64 : width, rasterHeight = operation === "copy" ? 64 : height;
      expect([decoded.width, decoded.height]).toEqual([rasterWidth, rasterHeight]);
      if (operation === "copy") expect(decoded.virtualCanvas).toEqual(width === 64 && height === 64 ? undefined : { width, height, x: 0, y: 0 });
      const pixels = new Uint8Array(rasterWidth * rasterHeight * 4);
      for (let y = 0; y < rasterHeight; y++) for (let x = 0; x < rasterWidth; x++) {
        const value = x < 64 && y < 64 ? 0 : 255;
        pixels.set([value, value, value, 255], (y * rasterWidth + x) * 4);
      }
      expect(decoded.data).toEqual(pixels);
    });
    it.each(["format", "ping", "summary", "verbose"])(`identifies PNG page ${pageWidth}x${pageHeight} (${mode}, %s)`, async output => {
      const files = new Map([["/input.png", source]]), fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/input.png", source);
      const args = [...(output === "ping" ? ["-ping"] : []),
        ...(output === "format" || output === "ping" ? ["-format", "%[page]|%g|%W|%H"] : output === "verbose" ? ["-verbose"] : []), "/input.png"];
      let stdout = "", stderr = "";
      const result = mode === "command" ? await createIdentifyCommand().execute({ command: "identify",
        args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { write: async bytes => { stdout += new TextDecoder().decode(bytes); } },
        stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } } })
        : mode === "sync" ? runIdentifyCliSync(args, files) : await runIdentifyCli(args, files);
      expect(result.exitCode).toBe(0);
      expect("stderr" in result ? result.stderr : stderr).toBe("");
      const actual = "stdout" in result ? result.stdout : stdout;
      if (output === "verbose") expect(actual).toContain(`Page geometry: ${geometry}`);
      else if (output === "summary") expect(actual).toContain(` PNG 64x64 ${geometry} `);
      else expect(actual).toBe(`${width}x${height}|${geometry}|${width}|${height}`);
    });
  }
}

for (const mode of ["command", "async", "sync"] as const) {
  it.each(["copy", "flatten", "repage", "explicit", "original", "canvas", "physical", "background"])(`preserves PNG page and flatten pixels (${mode}, %s)`, async operation => {
    let source = input;
    if (["original", "canvas", "physical", "background"].includes(operation)) {
      const chunks: Uint8Array[] = [input.subarray(0, 8)];
      for (let offset = 8; offset < input.length;) {
        const length = new DataView(input.buffer, input.byteOffset + offset).getUint32(0);
        const type = new TextDecoder().decode(input.subarray(offset + 4, offset + 8));
        if (type === "vpAg") {
          if (operation === "canvas") chunks.push(makeChunk("caNv", Uint8Array.of(0, 0, 0, 128, 0, 0, 0, 96, 0, 0, 0, 0, 0, 0, 0, 0)));
          if (operation === "original") {
            const payload = new Uint8Array(9), view = new DataView(payload.buffer);
            view.setUint32(0, 64); view.setUint32(4, 64);
            chunks.push(makeChunk("vpAg", payload));
          }
        } else if (type === "bKGD" && operation === "background") chunks.push(makeChunk("bKGD", Uint8Array.of(0, 1)));
        else chunks.push(input.subarray(offset, offset + length + 12));
        offset += length + 12;
      }
      source = Uint8Array.from(Buffer.concat(chunks));
    }
    const files = new Map([["/input.png", source]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", source);
    const args = ["/input.png", ...(operation === "repage" ? ["+repage"] : operation === "explicit" ? ["-page", "100x80"] : []),
      ...(operation === "copy" ? [] : ["-background", "white", "-flatten"]), "/out.png"];
    const result = mode === "command" ? await createMagickCommand().execute({ command: "magick",
      args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { write: async () => {} }, stderr: { write: async () => {} } })
      : mode === "sync" ? runConvertCliSync(args, files) : await runConvertCli(args, files);
    expect(result).toMatchObject({ exitCode: 0 });
    const output = decodeImage(mode === "command" ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!);
    const width = (operation === "flatten" || operation === "canvas") ? 128 : operation === "explicit" ? 100 : 64;
    const height = (operation === "flatten" || operation === "canvas") ? 96 : operation === "explicit" ? 80 : 64;
    expect([output.width, output.height]).toEqual([width, height]);
    if (operation === "copy") expect(output.virtualCanvas).toEqual({ width: 128, height: 96, x: 0, y: 0 });
    if (operation === "physical") expect(output.resolution).toEqual({ x: 72, y: 72, unit: "unknown" });
    if (operation === "background") expect(decodeImage(source).backgroundColor).toEqual({ r: 255, g: 255, b: 255, a: 255 });
    const pixels = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4, value = x < 64 && y < 64 ? 0 : 255;
      pixels.set([value, value, value, 255], i);
    }
    expect(output.data).toEqual(pixels);
  });
}

for (const mode of ["command", "async", "sync"] as const) {
  for (const operation of ["identify", "ping", "flatten"] as const) {
    it.each([8, 10])(`rejects vpAg length %s without changing files (${mode}, ${operation})`, async length => {
      const chunks: Uint8Array[] = [input.subarray(0, 8)];
      for (let offset = 8; offset < input.length;) {
        const size = new DataView(input.buffer, input.byteOffset + offset).getUint32(0);
        const type = new TextDecoder().decode(input.subarray(offset + 4, offset + 8));
        if (type === "vpAg") {
          const payload = new Uint8Array(length);
          payload.set(input.subarray(offset + 8, offset + 16));
          chunks.push(makeChunk(type, payload));
        } else chunks.push(input.subarray(offset, offset + size + 12));
        offset += size + 12;
      }
      const source = Uint8Array.from(Buffer.concat(chunks)), original = source.slice();
      const sentinel = new TextEncoder().encode("preserve existing output");
      const files = new Map([["/input.png", source], ["/out.png", sentinel.slice()]]);
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
      const convert = operation === "flatten";
      const args = convert ? ["/input.png", "-background", "white", "-flatten", "/out.png"]
        : [...(operation === "ping" ? ["-ping"] : []), "-format", "%wx%h|%[page]|%X|%Y", "/input.png"];
      let stderr = "";
      const result = mode === "command"
        ? await (convert ? createMagickCommand() : createIdentifyCommand()).execute({
          command: convert ? "magick" : "identify", args: createCommandArguments(args).args,
          cwd: "/", env: {}, fs:fs, stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { write: async () => {} },
          stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } }
        })
        : mode === "sync" ? (convert ? runConvertCliSync(args, files) : runIdentifyCliSync(args, files))
          : await (convert ? runConvertCli(args, files) : runIdentifyCli(args, files));
      expect(result.exitCode).not.toBe(0);
      expect("stderr" in result ? result.stderr : stderr).toContain("vpAg");
      expect(mode === "command" ? await readFuseFile(fs, "/out.png") : files.get("/out.png")).toEqual(sentinel);
      expect(mode === "command" ? await readFuseFile(fs, "/input.png") : files.get("/input.png")).toEqual(original);
      expect(source).toEqual(original);
    });
  }
}
