import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage, readImageMetadata } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: expressions produce the literal MIFF coordinates.
const input = Buffer.from("50360a3520330a3235350a" + "208040".repeat(15), "hex");
const settings = [
  { name: "red-primary", x: 0.68, y: 0.32 },
  { name: "green-primary", x: 0.265, y: 0.69 },
  { name: "blue-primary", x: 0.15, y: 0.07 },
  { name: "white-point", x: 0.3457, y: 0.3585 }
];

for (const retained of [false, true])
for (const expression of ["fx", "option"])
it.each(settings)(`expands $name ${expression} coordinates (retained=${retained})`, async ({ name, x, y }) => {
  const files = new Map<string, Uint8Array>([["/in.ppm", input]]);
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  if (retained) await writeFuseFile(fs, "/in.ppm", input);
  const value = `${x},${y}`;
  const argument = expression === "fx" ? `%[fx:${x}],%[fx:${y}]` : "%[option:coords]";
  const args = ["/in.ppm", "-set", "option:coords", value, `-${name}`, argument, "-depth", "8", "/out.miff"];
  const result = retained
    ? await runMagickCli(args, { filesystem: fs, cwd: "/" })
    : await runConvertCli(args, files);
  expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  const output = retained ? await readFuseFile(fs, "/out.miff") : files.get("/out.miff")!;
  expect(new TextDecoder().decode(output.subarray(0, output.indexOf(0x1a)))).toContain(`${name}=${value}`);
  expect(readImageMetadata(output).chromaticity).toMatchObject({ [name]: [x, y] });
  expect(decodeImage(output).data).toEqual(decodeImage(input).data);
});

for (const retained of [false, true])
it(`expands against the current image before capturing later input settings (retained=${retained})`, async () => {
  const files = new Map<string, Uint8Array>([["/in.ppm", input]]);
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  if (retained) await writeFuseFile(fs, "/in.ppm", input);
  const args = ["/in.ppm", "-resize", "4x2!", "-red-primary", "%[fx:w/10],%[fx:h/10]", "+delete", "/in.ppm", "-depth", "8", "/out.miff"];
  const result = retained
    ? await runMagickCli(args, { filesystem: fs, cwd: "/" })
    : await runConvertCli(args, files);
  expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  const output = retained ? await readFuseFile(fs, "/out.miff") : files.get("/out.miff")!;
  expect(readImageMetadata(output).chromaticity).toMatchObject({ "red-primary": [0.4, 0.2] });
});

it.each(settings)("rejects invalid expanded $name without replacing output", async ({ name }) => {
  const files = new Map([["/in.ppm", input], ["/out.miff", input]]);
  const result = await runConvertCli(["/in.ppm", "-set", "option:coords", "invalid", `-${name}`, "%[option:coords]", "/out.miff"], files);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(`invalid argument for option '-${name}': invalid`);
  expect(files.get("/out.miff")).toBe(input);
});
