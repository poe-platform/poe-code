import { expect, it, onTestFinished, vi } from "vitest";
import { encodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { bufferedImageBackend } from "./image-backend.js";
import { createSipsCommand, runSipsCli } from "./index.js";

for (const format of ["png", "tiff"] as const) {
  it.each([
    { channels: 1, depth: "ushort", space: "Gray", bits: 16 },
    { channels: 2, depth: "ushort", space: "Gray", bits: 16 },
    { channels: 3, depth: "ushort", space: "RGB", bits: 16 },
    { channels: 4, depth: "ushort", space: "RGB", bits: 16 },
    { channels: 1, depth: "uchar", space: "Gray", bits: 8 },
  ] as const)(`reports ${format} color space without decoding pixels: %j`, async ({ channels, depth, space, bits }) => {
    const data16 = new Uint16Array([12345, 12345, 12345, 65535]);
    const bytes = encodeImage({ width: 1, height: 1, format, channels, depth,
      space: channels < 3 ? "b-w" : "srgb", hasAlpha: channels % 2 === 0, density: 72,
      data: Uint8Array.from(data16, value => Math.round(value / 257)),
      ...(depth === "ushort" ? { data16 } : {}) }, { format }).data;
    const files = new Map([["in", bytes]]);
    const decode = vi.spyOn(bufferedImageBackend, "decode");
    onTestFinished(() => decode.mockRestore());
    const properties = ["-g", "space", "-g", "samplesPerPixel", "-g", "bitsPerSample"];
    for (const args of [properties, ["-g", "all"], ["-g", "allxml"], ["--oneLine", ...properties]]) {
      const result = await runSipsCli([...args, "in"], files);
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      if (args.includes("allxml")) {
        expect(result.stdout).toContain(`<key>space</key>\n  <string>${space}</string>`);
        expect(result.stdout).toContain(`<key>samplesPerPixel</key>\n  <integer>${channels}</integer>`);
        expect(result.stdout).toContain(`<key>bitsPerSample</key>\n  <integer>${bits}</integer>`);
      } else {
        expect(result.stdout).toContain(`space: ${space}`);
        expect(result.stdout).toContain(`samplesPerPixel: ${channels}`);
        expect(result.stdout).toContain(`bitsPerSample: ${bits}`);
      }
    }
    expect(decode).not.toHaveBeenCalled();
  });

  it(`reports Gray through the retained ${format} SDK and command`, async () => {
    const bytes = encodeImage({ width: 1, height: 1, format, channels: 1, depth: "ushort",
      space: "b-w", hasAlpha: false, density: 72, data: new Uint8Array([48, 48, 48, 255]),
      data16: new Uint16Array([12345, 12345, 12345, 65535]) }, { format }).data;
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in", bytes);
    const args = ["-g", "space", "-g", "samplesPerPixel", "-g", "bitsPerSample", "in"];
    const expected = "in\n  space: Gray\n  samplesPerPixel: 1\n  bitsPerSample: 16\n";
    expect(await runSipsCli(args, { filesystem: fs, cwd: "/" })).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
    const output: string[] = [], errors: string[] = [];
    expect(await createSipsCommand().execute({ command: "sips", args: createCommandArguments(args).args,
      cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { output.push(new TextDecoder().decode(bytes)); } },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
    })).toEqual({ exitCode: 0 });
    expect(output.join("")).toBe(expected);
    expect(errors.join("")).toBe("");
    expect(await readFuseFile(fs, "/in")).toEqual(bytes);
  });
}
