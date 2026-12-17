import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast/portable";
import { heifFixtures } from "@poe-code/image-ast/heif-fixtures";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { runSipsCli } from "./index.js";

it.each(["heic", "heif", "avif", "png"] as const)("advertises and writes real %s pixels", async format => {
  const formats = await runSipsCli(["--formats"], new Map());
  expect(formats.exitCode).toBe(0);
  expect(formats.stdout.split("\n").find(line => line.startsWith(`public.${format} `))?.trim().endsWith("Writable")).toBe(true);
  const input = encodeImage(decodeImage(undefined, { create: { width: 16, height: 16, channels: 3, background: "red" } }), { format: "png" }).data;
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.png", input);
  expect(await runSipsCli(["-s", "format", format, "/in.png", "--out", `/out.${format}`], { filesystem: fs, cwd: "/" }))
    .toEqual({ exitCode: 0, stdout: `/in.png\n  /out.${format}\n`, stderr: "" });
  const bytes = await readFuseFile(fs, `/out.${format}`);
  expect(new TextDecoder().decode(bytes)).not.toContain("POEHEIF1");
  const output = decodeImage(bytes);
  expect(output).toMatchObject({ width: 16, height: 16 });
  expect(output.data[0]).toBeGreaterThan(250);
  expect(output.data[1]).toBeLessThan(5);
  expect(output.data[2]).toBeLessThan(5);
  expect(await readFuseFile(fs, "/in.png")).toEqual(input);
});

it.each(["heic", "avif"] as const)("converts recorded %s primary pixels to PNG", async format => {
  const input = Uint8Array.from(Buffer.from(heifFixtures[format], "base64"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, `/in.${format}`, input);
  expect(await runSipsCli(["-s", "format", "png", `/in.${format}`, "--out", "/out.png"], { filesystem: fs, cwd: "/" }))
    .toEqual({ exitCode: 0, stdout: `/in.${format}\n  /out.png\n`, stderr: "" });
  const output = decodeImage(await readFuseFile(fs, "/out.png"));
  expect(output).toMatchObject({ format: "png", width: 70, height: 46 });
  // Pillow 12.1 / libavif and pillow-heif 1.1.1 recorded pixel at (35, 23).
  const pixel = format === "heic" ? [225, 56, 61, 255] : [228, 61, 63, 255];
  for (let channel = 0; channel < 4; channel++)
    expect(Math.abs(output.data[(23 * 70 + 35) * 4 + channel]! - pixel[channel]!)).toBeLessThanOrEqual(2);
  expect(await readFuseFile(fs, `/in.${format}`)).toEqual(input);
});

// macOS 15.7.7 / sips 10.4.4 rejects these documented legacy names (status 13).
it.each(["jp2", "pict", "qtif", "psd", "sgi", "tga"])("rejects unavailable legacy output %s without writes", async format => {
  const input = encodeImage(decodeImage(undefined, { create: { width: 2, height: 2, channels: 3, background: "red" } }), { format: "png" }).data;
  const files = new Map([["/in.png", input]]);
  expect((await runSipsCli(["-s", "format", format, "/in.png", "--out", "/out"], files)).exitCode).not.toBe(0);
  expect([...files]).toEqual([["/in.png", input]]);
});
