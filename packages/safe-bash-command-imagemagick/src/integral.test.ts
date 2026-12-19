import { expect, it, onTestFinished } from "vitest";
import { encodeImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createMagickCommand, runMagickCli, runMagickCliSync, runMogrifyCli } from "./index.js";
import { createCommandArguments } from "safe-bash-contracts/command";
import { integralPixelSteps } from "./integral-kernel.js";
import fixture from "./integral-fixture.json" with { type: "json" };

const pixels = [10, 20, 30, 255, 60, 70, 80, 128, 150, 160, 170, 64, 200, 210, 220, 0];
const input = encodeImage({ width: 2, height: 2, data: Uint8Array.from(pixels), format: "png", density: 72,
  channels: 4, hasAlpha: true, space: "srgb", depth: "uchar" }, { format: "png" }).data;

for (const retained of [false, true]) {
  it(`matches recorded summed-area pixels and alpha (retained=${retained})`, async () => {
    const bytes = Buffer.from(fixture.input, "hex"), files = new Map([["/in.pam", bytes]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.pam", bytes);
    const result = await runMagickCli(fixture.args, retained ? { filesystem: fs, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(Buffer.from(retained ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!).toString("hex")).toBe(fixture.expected);
  });

  // Recorded upstream ImageMagick WASM 0.0.8, 2026-12-19: RGBA alpha is copied even when selected.
  it.each([
    { channel: undefined, expected: [10, 20, 30, 255, 70, 90, 110, 128, 160, 180, 200, 64, 420, 460, 500, 0] },
    { channel: "R", expected: [10, 20, 30, 255, 70, 70, 80, 128, 160, 160, 170, 64, 420, 210, 220, 0] },
    { channel: "A", expected: pixels },
    { channel: "RGBA", expected: [10, 20, 30, 255, 70, 90, 110, 128, 160, 180, 200, 64, 420, 460, 500, 0] },
  ])(`retains floating sums for channel $channel (retained=${retained})`, async ({ channel, expected }) => {
    const files = new Map([["/in.png", input]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.png", input);
    const args = ["/in.png", ...(channel ? ["-channel", channel] : []), "-integral", "+channel", "-define", "quantum:format=floating-point", "-depth", "64", "-endian", "LSB", "rgba:/out.raw"];
    const result = await runMagickCli(args, retained ? { filesystem: fs, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const output = retained ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!;
    const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
    expect(output.length).toBe(expected.length * 8);
    expected.forEach((value, index) => expect(view.getFloat64(index * 8, true) * 255).toBeCloseTo(value, 4));
  });

  it.each([
    ["-integral", "/in.png"],
    ["-size", "999999999999x999999999999", "xc:red", "-integral"],
    ["/in.png", "-integral", "-evaluate", "Divide", "bogus"],
  ])(`rejects invalid input before replacing output (retained=${retained}): %j`, async (...args) => {
    const keep = Uint8Array.of(42), files = new Map([["/in.png", input], ["/out.png", keep]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.png", input);
    await writeFuseFile(fs, "/out.png", keep);
    const result = await runMagickCli([...args, "/out.png"], retained ? { filesystem: fs, cwd: "/" } : files);
    expect(result.exitCode).not.toBe(0);
    expect(retained ? await readFuseFile(fs, "/out.png") : files.get("/out.png")).toEqual(keep);
  });
}

it("sync export clamps only after computing the integral", () => {
  const result = runMagickCliSync(["/in.png", "-integral", "-depth", "8", "rgba:-"], new Map([["/in.png", input]]));
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect([...result.stdoutBytes!]).toEqual([10, 20, 30, 255, 70, 90, 110, 128, 160, 180, 200, 64, 255, 255, 255, 0]);
});

it("carries sums across chunk boundaries and successive floating operations", () => {
  const result = runMagickCliSync(["-size", "513x3", "xc:rgb(1,2,3)", "-integral", "-evaluate", "Divide", "1539", "-depth", "16", "-endian", "MSB", "rgb:-"], new Map());
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const bytes = result.stdoutBytes!, view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let y = 0; y < 3; y++) for (let x = 0; x < 513; x++) for (let channel = 0; channel < 3; channel++)
    expect(view.getUint16(((y * 513 + x) * 3 + channel) * 2)).toBe(Math.round((x + 1) * (y + 1) * (channel + 1) * 257 / 1539));
});

it("recognizes the argument-free operation through mogrify", async () => {
  const files = new Map([["/in.png", input]]);
  expect(await runMogrifyCli(["-integral", "/in.png"], files)).toMatchObject({ exitCode: 0, stderr: "" });
  const result = runMagickCliSync(["/in.png", "-depth", "8", "rgba:-"], files);
  expect([...result.stdoutBytes!]).toEqual([10, 20, 30, 255, 70, 90, 110, 128, 160, 180, 200, 64, 255, 255, 255, 0]);
});

it("enforces configured input limits without replacing output", async () => {
  const fs = createMemoryFuseFileSystem(), keep = Uint8Array.of(42);
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.png", input);
  await writeFuseFile(fs, "/out.png", keep);
  const argumentValues = createCommandArguments(["/in.png", "-integral", "/out.png"]);
  await expect(createMagickCommand({ limits: { maxInputBytes: input.length - 1 } }).execute({
    command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write() {} }
  })).rejects.toThrow("input byte limit");
  expect(await readFuseFile(fs, "/out.png")).toEqual(keep);
});

it.each([0, -1, 0.5, Infinity, Number.MAX_SAFE_INTEGER])("rejects invalid dimensions before pixel reads or allocations: %s", width => {
  expect(() => integralPixelSteps({ width, height: 2, space: "srgb", hasAlpha: false }).next()).toThrow("dimensions exceed resource limits");
});

// Recorded upstream WASM behavior: CMYK's fifth alpha channel is summed.
it.each([[], ["-channel", "A"]])("sums CMYK alpha with selection %j", (...selection) => {
  const result = runMagickCliSync(["/in.png", "-colorspace", "CMYK", ...selection, "-integral", "-channel", "A", "-separate", "+channel",
    "-define", "quantum:format=floating-point", "-depth", "64", "-endian", "LSB", "gray:-"], new Map([["/in.png", input]]));
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const output = result.stdoutBytes!, view = new DataView(output.buffer, output.byteOffset, output.byteLength);
  [255, 383, 319, 447].forEach((value, index) => expect(view.getFloat64(index * 8, true) * 255).toBeCloseTo(value, 4));
});
