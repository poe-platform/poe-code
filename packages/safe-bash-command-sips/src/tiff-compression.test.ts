import { expect, it } from "vitest";
import sharp, { decodeImage, readImageMetadata } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { runSipsCli } from "./index.js";

// The sips manual lists lzw and packbits as TIFF formatOptions.
// TIFF tag 259 identifies LZW as 5, PackBits as 32773, and no compression as 1.
it.each([
  ["lzw", 5],
  ["packbits", 32773],
  ["default", 1]
] as const)("writes TIFF compression %s with unchanged pixels and input", async (option, compression) => {
  const input = await sharp({ create: { width: 7, height: 3, channels: 4, background: "#336699" } }).png().toBuffer();
  const original = Uint8Array.from(input);
  const files = new Map([["/in.png", input]]);
  expect(await runSipsCli(["-s", "format", "tiff", "-s", "formatOptions", option, "/in.png", "--out", "/out.tiff"], files))
    .toEqual({ exitCode: 0, stdout: "/in.png\n  /out.tiff\n", stderr: "" });
  const output = files.get("/out.tiff")!;
  expect(readImageMetadata(output)).toMatchObject({ format: "tiff", width: 7, height: 3, tiffCompression: compression });
  expect(decodeImage(output).data).toEqual(decodeImage(original).data);
  expect(files.get("/in.png")).toEqual(original);
  expect([...files.keys()]).toEqual(["/in.png", "/out.tiff"]);
});

it("changes retained TIFF compression in place without an explicit format", async () => {
  const input = await sharp({ create: { width: 7, height: 3, channels: 3, background: "#336699" } }).tiff().toBuffer();
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/in.tiff", input);
  expect(await runSipsCli(["-s", "formatOptions", "packbits", "/in.tiff"], { filesystem, cwd: "/" }))
    .toEqual({ exitCode: 0, stdout: "/in.tiff\n  /in.tiff\n", stderr: "" });
  const output = await readFuseFile(filesystem, "/in.tiff");
  expect(readImageMetadata(output).tiffCompression).toBe(32773);
  expect(decodeImage(output).data).toEqual(decodeImage(input).data);
});

it("keeps JPEG numeric and named quality options equivalent", async () => {
  const input = await sharp({ create: { width: 7, height: 3, channels: 3, background: "#336699" } }).png().toBuffer();
  const files = new Map([["/in.png", input]]);
  for (const option of ["low", "30"]) {
    expect(await runSipsCli(["-s", "format", "jpeg", "-s", "formatOptions", option, "/in.png", "--out", `/${option}.jpg`], files))
      .toEqual({ exitCode: 0, stdout: `/in.png\n  /${option}.jpg\n`, stderr: "" });
  }
  expect(files.get("/low.jpg")).toEqual(files.get("/30.jpg"));
  expect(readImageMetadata(files.get("/30.jpg")!)).toMatchObject({ format: "jpeg", width: 7, height: 3 });
});
