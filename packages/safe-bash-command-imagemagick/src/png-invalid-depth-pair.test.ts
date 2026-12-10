import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, statFusePath } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodePngImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["command", "buffered", "retained", "sync"] as const) {
  for (const destination of ["/out.png", "PNG00:/out.png", "PNG8:/out.png", "PNG24:/out.png", "PNG32:/out.png", "PNG48:/out.png", "PNG64:/out.png"]) {
    for (const write of [false, true]) {
      for (const regard of [false, true]) {
        const explicitPairs = ["/out.png", "PNG00:/out.png", "PNG8:/out.png"].includes(destination) ? [[3, 16], [2, 1], [2, 2], [2, 4], [6, 1], [6, 2], [6, 4]] : [[4, 1], [4, 2], [4, 4], [2, 1], [2, 2], [2, 4], [6, 1], [6, 2], [6, 4]];
        const impliedPairs = destination.startsWith("PNG8:") ? [[undefined, 16]] : ["/out.png", "PNG00:/out.png"].includes(destination) ? [] : [[undefined, 1], [undefined, 2], [undefined, 4]];
        it.each([...explicitPairs, ...impliedPairs])(`preserves output for color %s/depth %i (${mode}, write=${write}, regard=${regard}, output=${destination})`, async (color, depth) => {
          const sentinel = Buffer.from("QA destination sentinel");
          const files = new Map<string, Uint8Array>([["/out.png", sentinel]]);
          const filesystem = createMemoryFuseFileSystem();
          onTestFinished(() => filesystem.destroy());
          await writeFuseFile(filesystem, "/out.png", sentinel);
          const argv = ["xc:black", "xc:white", "+append", ...(regard ? ["-regard-warnings"] : []), ...(color === undefined ? [] : ["-define", `png:color-type=${color}`]), "-define", `png:bit-depth=${depth}`, ...(write ? ["-write", destination, "-define", "png:bit-depth=8", "/final.png"] : [destination])];
          const errors: Uint8Array[] = [];
          const argumentValues = createCommandArguments(argv);
          const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes.slice()); } }
          }) : mode === "sync" ? runMagickCliSync(argv, files)
            : await runMagickCli(argv, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
          expect(result.exitCode).toBe(1);
          expect("stderr" in result ? result.stderr : Buffer.concat(errors).toString()).toContain("Invalid color type/bit depth combination in IHDR");
          const output = mode === "command" || mode === "retained" ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")!;
          expect(Buffer.from(output)).toEqual(sentinel);
          if (mode === "command" || mode === "retained") {
            await expect(statFusePath(filesystem, "/final.png")).rejects.toThrow();
          } else {
            expect(files.has("/final.png")).toBe(false);
          }
        });
      }
    }
  }
}

for (const mode of ["buffered", "retained", "sync"] as const) {
  it.each([[3, 2], [3, 4], [2, 8], [2, 16]])(`accepts color %s/depth %i (${mode})`, async (color, depth) => {
    const argv = ["xc:red", "xc:blue", "+append", "-regard-warnings", "-define", `png:color-type=${color}`, "-define", `png:bit-depth=${depth}`, "png:-"];
    const fixtureFs1 = createMemoryFuseFileSystem();
    onTestFinished(() => fixtureFs1.destroy());
    const result = mode === "sync" ? runMagickCliSync(argv, new Map())
      : await runMagickCli(argv, mode === "buffered" ? new Map() : { filesystem: (fixtureFs1), cwd: "/" });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(Array.from(result.stdoutBytes!.subarray(24, 26))).toEqual([depth, color]);
  });
}

for (const mode of ["command", "buffered", "retained", "sync"] as const) {
  for (const write of [false, true]) {
    it.each([[2, 8, "PNG24", 2], [3, 16, "PNG24", 2], ...["PNG24", "PNG32", "PNG48", "PNG64"].flatMap(coder => [8, 16].map(depth => [undefined, depth, coder, coder === "PNG32" || coder === "PNG64" ? 6 : 2] as const)), [undefined, 8, "PNG8", 3]] as const)(`accepts color %s/depth %i with %s (${mode}, write=${write})`, async (color, depth, coder, outputColor) => {
      const files = new Map<string, Uint8Array>();
      const filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      const argv = ["xc:red", "xc:blue", "+append", ...(color !== 3 ? ["-regard-warnings"] : []), ...(color === undefined ? [] : ["-define", `png:color-type=${color}`]), "-define", `png:bit-depth=${depth}`, ...(write ? ["-write", `${coder}:/out.png`, "null:"] : [`${coder}:/out.png`])];
      const errors: Uint8Array[] = [];
      const argumentValues = createCommandArguments(argv);
      const result = mode === "command" ? await createMagickCommand().execute({
        command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes.slice()); } }
      }) : mode === "sync" ? runMagickCliSync(argv, files)
        : await runMagickCli(argv, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
      expect(result.exitCode).toBe(0);
      expect("stderr" in result ? result.stderr : Buffer.concat(errors).toString()).toBe(color === 3 ? "magick: Cannot write image with defined png:bit-depth or png:color-type\n" : "");
      const output = mode === "command" || mode === "retained" ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")!;
      expect(Array.from(output.subarray(24, 26))).toEqual([depth, outputColor]);
      expect(Array.from(decodePngImage(output).data)).toEqual([255, 0, 0, 255, 0, 0, 255, 255]);
    });
  }
}
