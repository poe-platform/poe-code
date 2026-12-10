import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { deflateSync } from "node:zlib";
import { onTestFinished, expect, it } from "vitest";

import { decodeImage } from "@poe-code/image-ast/portable";
import { makeChunk, PNG_SIGNATURE } from "../tests/png-chunk.js";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// Pillow's raw EXIF profile on an asymmetric two-pixel PNG.
const header = Buffer.from("00000002000000010802000000", "hex");
const input = new Uint8Array(Buffer.concat([
  PNG_SIGNATURE, makeChunk("IHDR", header),
  makeChunk("tEXt", Buffer.from("Raw profile type exif\0\nexif\n      32\n4578696600004d4d002a00000008000101120003000000010003000000000000\n")),
  makeChunk("IDAT", deflateSync(Uint8Array.of(0, 255, 0, 0, 0, 0, 255))),
  makeChunk("IEND", new Uint8Array())
]));

for (const mode of ["buffered", "retained", "sync", "command"] as const) {
  it(`identifies raw PNG EXIF and normalizes it after auto-orient (${mode})`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", input);
    const files = new Map([["/input.png", input]]);
    const run = async (args: string[]) => {
      if (mode !== "command") return mode === "sync" ? runMagickCliSync(args, files)
        : runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
      let stdout = "", stderr = "";
      const argumentValues = createCommandArguments(args);
      const result = await createMagickCommand().execute({
        command: "magick", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      return { ...result, stdout, stderr };
    };
    const format = "%[orientation]|%[exif:*]";
    expect(await run(["identify", "-format", format, "/input.png"]))
      .toEqual({ exitCode: 0, stdout: "BottomRight|exif:Orientation=3\n", stderr: "" });
    expect(await run(["/input.png", "-auto-orient", "/output.png"]))
      .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const output = mode === "retained" || mode === "command" ? await readFuseFile(fs, "/output.png") : files.get("/output.png")!;
    const decoded = decodeImage(output);
    expect(decoded).toMatchObject({ width: 2, height: 1, orientation: 1 });
    expect(Array.from(decoded.data)).toEqual([0, 0, 255, 255, 255, 0, 0, 255]);
    expect(await run(["identify", "-format", format, "/output.png"]))
      .toEqual({ exitCode: 0, stdout: "TopLeft|exif:Orientation=1\n", stderr: "" });
    expect(await run(["/output.png", "-auto-orient", "/again.png"]))
      .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const again = mode === "retained" || mode === "command" ? await readFuseFile(fs, "/again.png") : files.get("/again.png")!;
    expect(decodeImage(again).data).toEqual(decoded.data);
  });
}
