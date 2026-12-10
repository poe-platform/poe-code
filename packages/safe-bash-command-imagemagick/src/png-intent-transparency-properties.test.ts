import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { makeChunk, PNG_SIGNATURE } from "../tests/png-chunk.js";
import { decodeImage, decodePngImage } from "@poe-code/image-ast";
import { createIdentifyCommand, runIdentifyCli, runIdentifyCliSync, createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const route of ["sync", "async", "command"] as const) {
  it.each(["0", "1", "2", "3", "invalid", "no-srgb", "no-trns", "crc", "length", "late", "alpha"])(`reports source PNG intent and transparency (${route}, %s)`, async variant => {
    const alpha = variant === "alpha";
    const intent = variant === "invalid" ? 4 : Number.isNaN(Number(variant)) ? 3 : Number(variant);
    const srgb = makeChunk("sRGB", variant === "length" ? Uint8Array.of(intent, 0) : Uint8Array.of(intent));
    const trns = makeChunk("tRNS", variant === "length" ? Uint8Array.of(0, 0) : Uint8Array.of(0));
    if (variant === "crc") { srgb[srgb.length - 1]! ^= 1; trns[trns.length - 1]! ^= 1; }
    const chunks = [
      makeChunk("IHDR", Buffer.from(alpha ? "00000001000000010806000000" : "00000001000000010803000000", "hex")),
      ...(variant === "no-srgb" || variant === "late" || alpha ? [] : [srgb]),
      ...(alpha ? [] : [makeChunk("PLTE", Uint8Array.of(17, 34, 51))]),
      ...(variant === "no-trns" || variant === "late" || alpha ? [] : [trns]),
      makeChunk("IDAT", deflateSync(alpha ? Uint8Array.of(0, 17, 34, 51, 0) : Uint8Array.of(0, 0))),
      ...(variant === "late" ? [srgb, trns] : []),
      makeChunk("IEND", new Uint8Array())
    ];
    const bytes = new Uint8Array(Buffer.concat([PNG_SIGNATURE, ...chunks]));
    const files = new Map([["/input.png", bytes]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", bytes);
    const run = async (args: string[]) => {
      if (route === "sync") return runIdentifyCliSync(args, files);
      if (route === "async") return runIdentifyCli(args, files);
      const argumentValues = createCommandArguments(args);
      let stdout = "", stderr = "";
      const result = await createIdentifyCommand().execute({ command: "identify", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write(data) { stdout += new TextDecoder().decode(data); } }, stderr: { async write(data) { stderr += new TextDecoder().decode(data); } } });
      return { ...result, stdout, stderr };
    };
    const rejected = ["crc", "length", "late", "alpha"].includes(variant);
    const srgbValue = rejected || variant === "invalid" || variant === "no-srgb" ? ""
      : `intent=${intent} (${["Perceptual", "Relative", "Saturation", "Absolute"][intent]} Intent)`;
    const trnsValue = rejected || variant === "no-trns" ? "" : "chunk was found";
    for (const ping of [[], ["-ping"]]) {
      const result = await run([...ping, "-format", "%[png:sRGB]|%[png:tRNS]", "/input.png"]);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe(`${srgbValue}|${trnsValue}`);
      for (const [name, value] of [["sRGB", srgbValue], ["tRNS", trnsValue]]) {
        expect(result.stderr.includes(`unknown image property '%[png:${name}]'`)).toBe(!value);
      }
    }
    const verbose = await run(["-verbose", "/input.png"]);
    expect(verbose.exitCode).toBe(0);
    const expectedIntent = srgbValue ? ["Perceptual", "Relative", "Saturation", "Absolute"][intent] : "Undefined";
    expect(verbose.stdout).toContain(`  Rendering intent: Perceptual\n`);
    expect(decodePngImage(bytes).renderingIntent).toBe(expectedIntent);
    for (const [name, value] of [["sRGB", srgbValue], ["tRNS", trnsValue]]) {
      if (value) expect(verbose.stdout).toContain(`png:${name}: ${value}\n`);
      else expect(verbose.stdout).not.toContain(`png:${name}:`);
    }
    if (!alpha) expect(verbose.stdout).toContain("png:PLTE.number_colors: 1\n");
    expect(Array.from(decodePngImage(bytes).data)).toEqual([17, 34, 51, trnsValue || alpha ? 0 : 255]);
  });
}

// libpng gray-alpha-16-sRGB.png: 256x256, 16-bit gray/alpha, Absolute intent.
const grayAlpha16 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAQAAAAEAEAQAAACm67yuAAAAAXNSR0IDN8dNUwAAACx0RVh0Q29weXJpZ2h0AKkgMjAxMywyMDE1IEpvaG4gQ3VubmluZ2hhbSBCb3dsZXJ9dHP+AAAAdGlUWHRMaWNlbnNpbmcAAQBlbgAACNctjE0OgyAQha/y4gEcu22XeBGEl0oiDIGxC0+vCV1/PytjCt4YYQrbiXpuRwqImn0qqGxwjd7Sj3Cas5aOh7N0YnJuwWtepg92s9rfIuHvhqHO2r4yjmMoF5vK08gNMzIqgtiYrSYAAAJqSURBVHja7dS5DcBADANBSr6n/47dwuUaAtMAg60kKTMbua5vX2CmTq8DzCQAIACAAAACAAgAIACAAAACAAgAIACAAAACAAgAIACAAAACAAgAIACAAAACAAgAIACAAAACAAgAIACAAAACAAgAIACAAAACAAgAIACAAAACAAgACIATQAAAAQAEABAAQAAAAQAEABAAQAAAAQAEABAAQAAAAQAEABAAQAAAAQAEABAAQAAAAQAEABAAQAAAAQAEABAAQAAAAQAEABAAQAAAAQAEABAAEAAngAAAAgAIACAAgAAAAgAIACAAgAAAAgAIACAAgAAAAgAIACAAgAAAAgAIACAAgAAAAgAIACAAgAAAAgAIACAAgAAAAgAIACAAgAAAAgAIACAAIABOAAEABAAQAEAAAAEABAAQAEAAAAEABAAQAEAAAAEABAAQAEAAAAEABAAQAEAAAAEABAAQAEAAAAEABAAQAEAAAAEABAAQAEAAAAEABAAQAEAAQAAcAQIACAAgAIAAAAIACAAgAIAAAAIACAAgAIAAAAIACAAgAIAAAAIACAAgAIAAAAIACAAgAIAAAAIACAAgAIAAAAIACAAgAIAAAAIACAAgAIAAgAAAAgAIACAAgAAAAgAIACAAgAAAAgAIACAAgAAAAgAIACAAgAAAAgAIACAAgAAAAgAIACAAgAAAAgAIACAAgAAAAgAIACAAgAAAAgAIACAAgACAAAACAAgAIACAAAACAAgAIACAAAACAAgAIACAAAACAAgAIACAAAACAAgAIACAAAACAAgAIACAAAACAAgAIACAAAACAAgA8OAHviT+oaHIrxwAAAAASUVORK5CYII=", "base64");
// libpng/contrib/testpngs/rgb-alpha-16-sRGB.png from ArtifexSoftware/ghostpdl
// revision aa5e4d93b223eb4193e3d846a53cf0182aa8752e; embedded license chunks retained.
const rgbAlpha16 = new Uint8Array(readFileSync(new URL("./fixtures/rgb-alpha-16-srgb.png", import.meta.url)));
const rgbChunks: { type: string; data: Uint8Array }[] = [];
for (let offset = 8; offset < rgbAlpha16.length;) {
  const length = new DataView(rgbAlpha16.buffer).getUint32(offset);
  rgbChunks.push({ type: new TextDecoder().decode(rgbAlpha16.subarray(offset + 4, offset + 8)), data: rgbAlpha16.subarray(offset + 8, offset + 8 + length) });
  offset += length + 12;
}
const inputs = [{ name: "gray-alpha", bytes: grayAlpha16, intent: "Absolute" },
  ...[0, 1, 2, 3, undefined].map(intent => ({ name: `rgba-${intent}`, intent: "Perceptual",
    bytes: new Uint8Array(Buffer.concat([PNG_SIGNATURE, ...rgbChunks.flatMap(chunk =>
      chunk.type === "sRGB" ? intent === undefined ? [] : [makeChunk("sRGB", Uint8Array.of(intent))] : [makeChunk(chunk.type, chunk.data)])])) }))];
for (const { name, bytes, intent } of inputs) {
  for (const route of ["sync", "async", "retained", "command"] as const) {
    it.each([false, true])(`preserves PNG intent and 16-bit alpha in MIFF (${name}, ${route}, override=%s)`, async override => {
      const files = new Map<string, Uint8Array>([["/input.png", bytes]]);
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/input.png", bytes);
      const args = ["/input.png", ...(override ? ["-intent", "Relative"] : []), "/output.miff"];
      let stderr = "";
      const argumentValues = createCommandArguments(args);
      const result = route === "sync" ? runMagickCliSync(args, files)
        : route === "async" || route === "retained" ? await runMagickCli(args, route === "retained" ? { filesystem: fs, cwd: "/" } : files)
        : await createMagickCommand().execute({ command: "magick", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(data) { stderr += new TextDecoder().decode(data); } } });
      expect(result.exitCode, "stderr" in result ? result.stderr : stderr).toBe(0);
      const output = decodeImage(route === "command" || route === "retained" ? await readFuseFile(fs, "/output.miff") : files.get("/output.miff")!);
      const input = decodePngImage(bytes);
      const identifyArgs = ["-verbose", "/input.png"];
      let stdout = "";
      const identifyArguments = createCommandArguments(identifyArgs);
      const identified = route === "sync" ? runIdentifyCliSync(identifyArgs, files)
        : route === "async" || route === "retained" ? await runIdentifyCli(identifyArgs, route === "retained" ? { filesystem: fs, cwd: "/" } : files)
        : await createIdentifyCommand().execute({ command: "identify", args: identifyArguments.args, argumentValues: identifyArguments, fs:fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write(data) { stdout += new TextDecoder().decode(data); } }, stderr: { async write() {} } });
      expect(identified.exitCode).toBe(0);
      const verbose = "stdout" in identified ? identified.stdout : stdout;
      expect(verbose).toContain(`Rendering intent: ${intent}\n`);
      if (input.properties?.["png:sRGB"]) expect(verbose).toContain(`png:sRGB: ${input.properties["png:sRGB"]}\n`);
      else expect(verbose).not.toContain("png:sRGB:");
      expect(Array.from(route === "command" || route === "retained" ? await readFuseFile(fs, "/input.png") : files.get("/input.png")!)).toEqual(Array.from(bytes));
      expect(output.renderingIntent?.toLowerCase()).toBe(override ? "relative" : intent.toLowerCase());
      expect(output.data16).toBeDefined();
      expect(input.data16).toBeDefined();
      expect(createHash("sha256").update(new Uint8Array(output.data16!.buffer)).digest("hex")).toBe(createHash("sha256").update(new Uint8Array(input.data16!.buffer)).digest("hex"));
      expect(output.hasAlpha).toBe(true);
    });
  }
}
