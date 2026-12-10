import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { decodePngImage, encodePngImage } from "@poe-code/image-ast";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

const cases: { name: string; output: string; args: string[]; depth: number; color: number; reference: Uint8Array; source: Uint8Array }[] = [];
for (const alpha of [false, true]) {
  // More than 256 colors prevents automatic palette selection; cross a retained read window.
  const data = Uint8Array.from({ length: 1031 * 4 }, (_, i) => i % 4 === 3 ? alpha ? Math.floor(i / 4) % 256 : 255 : i % 4 === 0 ? Math.floor(i / 1024) : i % 256);
  for (const precise of [false, true]) {
    const data16 = Uint16Array.from(data, value => value * 257);
    if (precise) data16[data16.length - 4]! += 1;
    const color = alpha ? 6 : 2;
    const source = encodePngImage({ width: 1031, height: 1, data, data16, format: "png", space: "srgb", channels: alpha ? 4 : 3, hasAlpha: alpha, depth: "ushort", density: 72 }, { pngBitDepth: 16 });
    for (const request of ["automatic", "layout", "depth16", "depth8", "coder"] as const) {
      const args = request === "layout" ? ["-define", `png:color-type=${color}`] : request === "depth16" || request === "depth8" ? ["-define", `png:bit-depth=${request === "depth16" ? 16 : 8}`] : [];
      const reference = request === "depth8" ? encodePngImage(decodePngImage(source), { pngBitDepth: 8 }) : source;
      cases.push({ output: `${request === "coder" ? `png${alpha ? 64 : 48}:` : ""}/out.png`, name: `${alpha ? "RGBA" : "RGB"} ${precise ? "precise" : "reducible"} ${request}`, args, depth: request === "depth16" || request === "coder" || precise && request !== "depth8" ? 16 : 8, color, source, reference });
    }
  }
}

for (const mode of ["command", "retained", "buffered", "sync"] as const) {
  it.each(cases)(`${mode}: $name`, async ({ output: destination, args, depth, color, reference, source }) => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map([["/input.png", source.slice()]]);
    await writeFuseFile(fs, "/input.png", source);
    const argv = ["/input.png", ...args, destination];
    const argumentValues = createCommandArguments(argv);
    let stderr = "";
    const result = mode === "command" ? await createMagickCommand().execute({
      command: "magick", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    }) : mode === "sync" ? runMagickCliSync(argv, files)
      : await runMagickCli(argv, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
    expect(result.exitCode).toBe(0);
    expect("stderr" in result ? result.stderr : stderr).toBe("");
    const output = mode === "command" || mode === "retained" ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!;
    expect([output[24], output[25]]).toEqual([depth, color]);
    const actual = decodePngImage(output), expected = decodePngImage(reference);
    expect(Buffer.from((actual.data16 ?? Uint16Array.from(actual.data, value => value * 257)).buffer))
      .toEqual(Buffer.from((expected.data16 ?? Uint16Array.from(expected.data, value => value * 257)).buffer));
    expect(mode === "command" || mode === "retained" ? await readFuseFile(fs, "/input.png") : files.get("/input.png")).toEqual(source);
  });
}
