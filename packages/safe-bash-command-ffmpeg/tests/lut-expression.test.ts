import { beforeEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/index.js";
import * as syntax from "../src/filter-expression-syntax.js";

vi.mock("../src/filter-expression-syntax.js", async importOriginal => {
  const actual = await importOriginal<typeof syntax>();
  return { ...actual, compileFilterExpressionSteps: vi.fn(actual.compileFilterExpressionSteps) };
});
beforeEach(() => vi.clearAllMocks());

for (const format of ["gray", "gray16le", "rgba", "rgba64le"]) {
  for (const frames of [1, 3]) {
    it(`parses one component once for ${frames} ${format} frames with exact output`, async () => {
      const gray = format.startsWith("gray");
      const bytes = format === "gray" || format === "rgba" ? 1 : 2;
      const channels = gray ? 1 : 4;
      const maximum = gray ? 255 * (bytes === 2 ? 256 : 1) : 2 ** (bytes * 8) - 1;
      const input = Uint8Array.from({ length: 8 * 6 * channels * bytes * frames }, (_, i) => (29 * i + 47) % 256);
      const expected = input.slice();
      const view = new DataView(expected.buffer);
      for (let i = 0; i < expected.length; i += channels * bytes) {
        const value = bytes === 2 ? view.getUint16(i, true) : expected[i]!;
        const result = Math.max(0, maximum - value);
        if (bytes === 2) view.setUint16(i, result, true);
        else expected[i] = result;
      }
      const fs = createMemoryFuseFileSystem();
      let diagnostic = "";
      try {
        await writeFuseFile(fs, "/in", input);
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", "8x6", "-framerate", "4", "-i", "/in", "-vf",
            `${gray ? "lut" : "lutrgb"}=c0=maxval-val`, "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
          cwd: "/", env: {}, fs, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(value) { diagnostic += new TextDecoder().decode(value); } }
        });
        expect(result.exitCode, diagnostic).toBe(0);
        expect(await readFuseFile(fs, "/out")).toEqual(expected);
        expect(vi.mocked(syntax.compileFilterExpressionSteps).mock.calls.length).toBe(1);
        expect(syntax.compileFilterExpressionSteps).toHaveBeenCalledWith("maxval-val", gray ? "lut" : "lutrgb");
      } finally { await fs.destroy(); }
    });
  }
}

it("retains separate component registers while filling tables and keeps frame dimensions", async () => {
  const fs = createMemoryFuseFileSystem();
  let diagnostic = "";
  try {
    await writeFuseFile(fs, "/in", Uint8Array.from([0, 0, 0, 255, 1, 1, 1, 255]));
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba",
        "-video_size", "2x1", "-i", "/in", "-vf",
        "lutrgb=r='st(0,ld(0)+1)':g='st(0,ld(0)+2)':b=w+h", "-pix_fmt", "rgba", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(value) { diagnostic += new TextDecoder().decode(value); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(await readFuseFile(fs, "/out")).toEqual(Uint8Array.from([1, 2, 3, 255, 2, 4, 3, 255]));
    expect(vi.mocked(syntax.compileFilterExpressionSteps).mock.calls.length).toBe(3);
  } finally { await fs.destroy(); }
});
