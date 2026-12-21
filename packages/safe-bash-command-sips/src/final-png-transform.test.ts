import { afterEach, expect, it, vi } from "vitest";
import { decodeImage, encodeImage, readImageMetadata, type ImageFormat } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { bufferedImageBackend } from "./image-backend.js";
import { runSipsCli, runSipsCliSync } from "./index.js";

afterEach(() => vi.restoreAllMocks());

function input(format: ImageFormat = "png", depth: "uchar" | "ushort" = "uchar", channels: 1 | 2 | 3 | 4 = 4): Uint8Array {
  const data16 = Uint16Array.from({ length: 7 * 5 * 4 }, (_, index) => {
    const pixel = Math.floor(index / 4), channel = index % 4;
    return channel === 3 && channels % 2 === 1 ? 65535 : ((channels <= 2 && channel < 3 ? pixel * 4 : index) * 7919) % 65536;
  });
  return encodeImage({ width: 7, height: 5, format, depth, channels, hasAlpha: channels % 2 === 0,
    space: channels <= 2 ? "b-w" : "srgb", density: 144,
    data: Uint8Array.from(data16, value => Math.round(value / 257)), ...(depth === "ushort" ? { data16 } : {}) }, {}).data;
}

it.each([
  { args: ["-r", "90"], encodes: 1 },
  { args: ["-r", "33"], encodes: 1 },
  { args: ["-f", "horizontal"], encodes: 1 },
  { args: ["-f", "vertical"], encodes: 1 },
  { args: ["-r", "90", "-f", "horizontal"], encodes: 2 },
  { args: ["-r", "90", "--resampleWidth", "9"], encodes: 1 },
  { args: ["--resampleWidth", "9", "-r", "90"], encodes: 2 },
  { args: ["-r", "90", "-c", "3", "5"], encodes: 3 },
  { args: ["-r", "90", "-s", "format", "public.png"], encodes: 1 },
  { args: ["-r", "90", "-s", "formatOptions", ""], encodes: 2 },
  { args: ["-r", "90", "-s", "formatOptions", "best"], encodes: 2 },
  { args: ["-r", "90", "-s", "format", "jpeg"], encodes: 2 },
])("keeps codec boundaries for $args", ({ args, encodes }) => {
  const files = new Map([["in", input()]]);
  const encode = vi.spyOn(bufferedImageBackend, "encode");
  expect(runSipsCliSync([...args, "in", "-o", "out"], files)).toMatchObject({ exitCode: 0, stderr: "" });
  expect(encode).toHaveBeenCalledTimes(encodes);
});

it.each(["jpeg", "tiff", "webp", "gif", "bmp"] as const)("keeps the intermediate %s encoding when output is PNG", format => {
  const files = new Map([["in", input(format)]]);
  const encode = vi.spyOn(bufferedImageBackend, "encode");
  expect(runSipsCliSync(["-f", "horizontal", "-s", "format", "png", "in", "-o", "out"], files).exitCode).toBe(0);
  expect(encode).toHaveBeenCalledTimes(2);
});

for (const depth of ["uchar", "ushort"] as const) for (const channels of [1, 2, 3, 4] as const) {
  it(`matches the PNG roundtrip for ${depth}, ${channels} channels`, async () => {
    const files = new Map([["in", input("png", depth, channels)]]);
    const original = files.get("in")!;
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", original);
      for (const args of [["-r", "90"], ["-r", "33"], ["-f", "horizontal"], ["-f", "vertical"], ["-r", "90", "-f", "horizontal"],
        ["-r", "90", "--resampleWidth", "9"], ["--resampleWidth", "9", "-r", "90"], ["-r", "90", "-c", "3", "5"]]) {
        const argv = [...args, "-s", "description", "output", "-d", "copyright", "in", "-o", "out"];
        // An explicit empty formatOptions keeps the old roundtrip and the default quality.
        const control = runSipsCliSync(["-s", "formatOptions", "", ...argv], files);
        const expected = files.get("out")!;
        expect(runSipsCliSync(argv, files)).toEqual(control);
        expect(files.get("out")).toEqual(expected);
        expect(await runSipsCli(["-s", "formatOptions", "", ...argv], { filesystem: fs, cwd: "/" })).toEqual(control);
        const retainedControl = await readFuseFile(fs, "/out");
        expect(await runSipsCli(argv, { filesystem: fs, cwd: "/" })).toEqual(control);
        const actual = await readFuseFile(fs, "/out");
        expect(actual).toEqual(retainedControl);
        expect(decodeImage(actual)).toEqual(decodeImage(expected));
        expect(readImageMetadata(actual)).toEqual(readImageMetadata(retainedControl));
        expect((await runSipsCli(["-g", "description", "-g", "copyright", "out"], { filesystem: fs, cwd: "/" })).stdout)
          .toBe("out\n  description: output\n  copyright: <nil>\n");
      }
      expect(await readFuseFile(fs, "/in")).toEqual(original);
    } finally { await fs.destroy(); }
  });
}

for (const args of [["-r", "33"], ["-f", "vertical"], ["-r", "90", "-f", "horizontal"]]) {
  for (const mode of ["success", "quota", "cancel", "publish failure"] as const) {
    it(`releases reservations after final PNG ${args.join(" ")}: ${mode}`, async () => {
      const fs = createMemoryFuseFileSystem(), bytes = input();
      const original = new Uint8Array([1, 2, 3]), reason = new Error(mode), controller = new AbortController();
      await writeFuseFile(fs, "/in", bytes);
      await writeFuseFile(fs, "/out", original);
      let live = 0, calls = 0;
      const memoryBudget = { reserve(size: number) {
        calls++;
        if (mode === "quota" && calls === 3) throw reason;
        live += size;
        return () => { live -= size; expect(live).toBeGreaterThanOrEqual(0); };
      } };
      if (mode === "cancel" || mode === "publish failure") fs.publish = async (_parent, _name, source) => {
        for await (const chunk of source) {
          expect(chunk.length).toBeGreaterThan(0);
          expect(live).toBeGreaterThan(0);
          if (mode === "cancel") controller.abort(reason);
          throw reason;
        }
        throw new Error("Expected output bytes");
      };
      try {
        const result = runSipsCli([...args, "in", "-o", "out"], { filesystem: fs, cwd: "/", memoryBudget }, controller.signal);
        if (mode === "success") expect((await result).exitCode).toBe(0);
        else {
          await expect(result).rejects.toBe(reason);
          expect(await readFuseFile(fs, "/out")).toEqual(original);
        }
        expect(calls).toBeGreaterThan(1);
        expect(live).toBe(0);
        expect(await readFuseFile(fs, "/in")).toEqual(bytes);
      } finally { await fs.destroy(); }
    });
  }
}

it.each([false, true])("retains PNG metadata normalization with synthesizeExif=%s", async synthesizeExif => {
  const { resolution: ignoredResolution, ...pixels } = decodeImage(input());
  const bytes = encodeImage({ ...pixels, density: 144, orientation: 6 }, { synthesizeExif }).data;
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", bytes);
    for (const args of [["-r", "0"], ["-r", "90"], ["-f", "horizontal"]]) {
      const files = new Map([["in", bytes]]), argv = [...args, "in", "-o", "out"];
      const control = runSipsCliSync(["-s", "formatOptions", "", ...argv], files), expected = files.get("out");
      const encode = vi.spyOn(bufferedImageBackend, "encode");
      expect(runSipsCliSync(argv, files)).toEqual(control);
      expect(files.get("out")).toEqual(expected);
      expect(encode).toHaveBeenCalledTimes(2);
      encode.mockRestore();
      expect(await runSipsCli(["-s", "formatOptions", "", ...argv], { filesystem: fs, cwd: "/" })).toEqual(control);
      const retained = await readFuseFile(fs, "/out");
      expect(await runSipsCli(argv, { filesystem: fs, cwd: "/" })).toEqual(control);
      expect(await readFuseFile(fs, "/out")).toEqual(retained);
    }
  } finally { await fs.destroy(); }
});
