import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["command", "buffered", "retained", "sync"] as const) {
  for (const destination of ["/out.png", "PNG00:/out.png", "PNG8:/out.png", "PNG24:/out.png", "PNG32:/out.png", "PNG48:/out.png", "PNG64:/out.png"]) {
    for (const write of [false, true]) {
      for (const regard of [false, true]) {
        it.each(["/out.png", "PNG00:/out.png", "PNG8:/out.png"].includes(destination) ? [[3, 16], [2, 1], [2, 2], [2, 4], [6, 1], [6, 2], [6, 4]] : [[4, 1], [4, 2], [4, 4], [2, 1], [2, 2], [2, 4], [6, 1], [6, 2], [6, 4]])(`preserves output for color %i/depth %i (${mode}, write=${write}, regard=${regard}, output=${destination})`, async (color, depth) => {
          const sentinel = Buffer.from("QA destination sentinel");
          const files = new Map<string, Uint8Array>([["/out.png", sentinel]]);
          const filesystem = new MemoryFileSystem();
          await filesystem.writeFile("/out.png", sentinel);
          const argv = ["xc:black", "xc:white", "+append", ...(regard ? ["-regard-warnings"] : []), "-define", `png:color-type=${color}`, "-define", `png:bit-depth=${depth}`, ...(write ? ["-write", destination, "-define", "png:bit-depth=8", "/final.png"] : [destination])];
          const errors: Uint8Array[] = [];
          const argumentValues = createCommandArguments(argv);
          const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes.slice()); } }
          }) : mode === "sync" ? runMagickCliSync(argv, files)
            : await runMagickCli(argv, mode === "buffered" ? files : { filesystem, cwd: "/" });
          expect(result.exitCode).toBe(1);
          expect("stderr" in result ? result.stderr : Buffer.concat(errors).toString()).toContain("Invalid color type/bit depth combination in IHDR");
          const output = mode === "command" || mode === "retained" ? await filesystem.readFile("/out.png") : files.get("/out.png")!;
          expect(Buffer.from(output)).toEqual(sentinel);
          if (mode === "command" || mode === "retained") {
            await expect(filesystem.stat("/final.png")).rejects.toThrow();
          } else {
            expect(files.has("/final.png")).toBe(false);
          }
        });
      }
    }
  }
}

for (const mode of ["buffered", "retained", "sync"] as const) {
  it.each([[3, 2], [3, 4], [2, 8], [2, 16]])(`accepts color %i/depth %i (${mode})`, async (color, depth) => {
    const argv = ["xc:red", "xc:blue", "+append", "-regard-warnings", "-define", `png:color-type=${color}`, "-define", `png:bit-depth=${depth}`, "png:-"];
    const result = mode === "sync" ? runMagickCliSync(argv, new Map())
      : await runMagickCli(argv, mode === "buffered" ? new Map() : { filesystem: new MemoryFileSystem(), cwd: "/" });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(Array.from(result.stdoutBytes!.subarray(24, 26))).toEqual([depth, color]);
  });
}

for (const mode of ["command", "buffered", "retained", "sync"] as const) {
  for (const write of [false, true]) {
    it.each([[2, 8], [3, 16]])(`accepts color %i/depth %i with PNG24 (${mode}, write=${write})`, async (color, depth) => {
      const files = new Map<string, Uint8Array>();
      const filesystem = new MemoryFileSystem();
      const argv = ["xc:red", "xc:blue", "+append", ...(color === 2 ? ["-regard-warnings"] : []), "-define", `png:color-type=${color}`, "-define", `png:bit-depth=${depth}`, ...(write ? ["-write", "PNG24:/out.png", "null:"] : ["PNG24:/out.png"])];
      const errors: Uint8Array[] = [];
      const argumentValues = createCommandArguments(argv);
      const result = mode === "command" ? await createMagickCommand().execute({
        command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes.slice()); } }
      }) : mode === "sync" ? runMagickCliSync(argv, files)
        : await runMagickCli(argv, mode === "buffered" ? files : { filesystem, cwd: "/" });
      expect(result.exitCode).toBe(0);
      expect("stderr" in result ? result.stderr : Buffer.concat(errors).toString()).toBe(color === 3 ? "magick: Cannot write image with defined png:bit-depth or png:color-type\n" : "");
      const output = mode === "command" || mode === "retained" ? await filesystem.readFile("/out.png") : files.get("/out.png")!;
      expect(Array.from(output.subarray(24, 26))).toEqual([depth, 2]);
    });
  }
}
