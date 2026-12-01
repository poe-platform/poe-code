import { deflateSync } from "node:zlib";
import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { makeChunk, PNG_SIGNATURE } from "../../image-ast/src/codecs/png-chunks.js";
import { decodePngImage } from "../../image-ast/src/codecs/png.js";
import { createIdentifyCommand, runIdentifyCli, runIdentifyCliSync } from "./index.js";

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
    const fs = new MemoryFileSystem();
    await fs.writeFile("/input.png", bytes);
    const run = async (args: string[]) => {
      if (route === "sync") return runIdentifyCliSync(args, files);
      if (route === "async") return runIdentifyCli(args, files);
      const argumentValues = createCommandArguments(args);
      let stdout = "", stderr = "";
      const result = await createIdentifyCommand().execute({ command: "identify", args: argumentValues.args, argumentValues, fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write(data) { stdout += new TextDecoder().decode(data); } }, stderr: { async write(data) { stderr += new TextDecoder().decode(data); } } });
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
    for (const [name, value] of [["sRGB", srgbValue], ["tRNS", trnsValue]]) {
      if (value) expect(verbose.stdout).toContain(`png:${name}: ${value}\n`);
      else expect(verbose.stdout).not.toContain(`png:${name}:`);
    }
    if (!alpha) expect(verbose.stdout).toContain("png:PLTE.number_colors: 1\n");
    expect(Array.from(decodePngImage(bytes).data)).toEqual([17, 34, 51, trnsValue || alpha ? 0 : 255]);
  });
}
