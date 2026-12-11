import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runIdentifyCliSync, runMagickCliSync } from "./index.js";

const tile = new TextEncoder().encode("P3\n3 2\n255\n255 0 0  0 255 0  0 0 255\n0 0 0  255 255 255  128 64 32\n");
const format = "%[fx:page.width]|%[fx:page.height]|%[fx:page.x]|%[fx:page.y]|%w|%h";

  it.each([
    { canvas: undefined, expected: "3|2|0|0|3|2" },
    { canvas: { width: 9, height: 7, x: 2, y: 1 }, expected: "9|7|2|1|3|2" },
    { canvas: { width: 9, height: 7, x: -2, y: -1 }, expected: "9|7|-2|-1|3|2" }
  ])(`sync: FX reports page metadata independently of raster dimensions ($expected)`, async ({ canvas, expected }) => {
    // The first two outputs match ImageMagick 7.1.2-35 Q16-HDRI.
    const input = canvas ? encodeImage({ ...decodeImage(tile), virtualCanvas: canvas }, { format: "png" }).data : tile;
    const filename = canvas ? "/placed.png" : "/tile.ppm";
    const files = new Map([[filename, input]]);

    const args = ["-format", format, filename];

    const result = runIdentifyCliSync(args, files);
    expect(result).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
  });

  it.each([
    { template: "begin:%[fx:page.z]:end", expected: "begin::endbegin::end", exitCode: 1 },
    { template: "%[fx:page.z]", expected: "", exitCode: 1 },
    { template: "begin:%[fx:badprop]:end", expected: "begin::endbegin::end", exitCode: 1 },
    { template: "begin:%[fx:page.width]:end", expected: "begin:8:endbegin:11:end", exitCode: 0 }
  ])(`sync: writes every image's info format even with invalid FX ($template)`, async ({ template, expected, exitCode }) => {
    // Expected status and bytes from ImageMagick 7.1.2-35 Q16-HDRI.
    const original = new TextEncoder().encode("KEEP");
    const files = new Map([["/out", original]]);

    const args = ["-size", "3x2", "xc:red", "-repage", "8x6+1+2",
      "(", "-size", "1x2", "xc:white", "-repage", "11x12-3+4", ")", "-format", template, "info:/out"];

    const result = runMagickCliSync(args, files);
    expect(result.exitCode).toBe(exitCode);
    expect(result.stdout).toBe("");
    const output = files.get("/out");
    expect(output).toEqual(new TextEncoder().encode(expected));
    expect(result.stderr).toBe(exitCode === 0 ? ""
      : template.includes("page.z") ? "magick: Bad channel qualifier: z\nmagick: Bad channel qualifier: z\n"
      : "magick: Expected operand at 'badprop'\nmagick: Expected operand at 'badprop'\n");
  });

  it(`sync: -fx reads the current page after -repage without changing raster geometry`, async () => {
    const files = new Map([["/tile.ppm", tile]]);

    const args = ["/tile.ppm", "-repage", "9x7-2+1", "-channel", "R", "-fx", "(page.width+page.height+page.x+page.y)/30", "/out.png"];

    const result = runMagickCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const output = decodeImage(files.get("/out.png")!);
    expect([output.width, output.height]).toEqual([3, 2]);
    expect(output.virtualCanvas).toEqual({ width: 9, height: 7, x: -2, y: 1 });
    expect([...output.data]).toEqual([...decodeImage(tile).data].map((value, index) => index % 4 === 0 ? 128 : value));
  });

  it.each([
    { expression: "page.w", pixel: undefined },
    { expression: "page.h", pixel: undefined },
    { expression: "page.width", pixel: 204 },
    { expression: "page.height", pixel: 153 },
    { expression: "w", pixel: 77 },
    { expression: "h", pixel: 51 },
  ])(`sync: -fx $expression validates page dimensions before writing pixels`, async ({ expression, pixel }) => {
    const original = new TextEncoder().encode("KEEP");
    const files = new Map([["/out", original]]);

    const args = ["-size", "3x2", "xc:#80402060", "-repage", "8x6+1+2", "-fx", `${expression}/10`, "-depth", "8", "gray:/out"];

    const result = runMagickCliSync(args, files);
    expect(result.exitCode).toBe(pixel === undefined ? 1 : 0);
    expect(result.stderr).toEqual(pixel === undefined ? expect.stringContaining("page.") : "");
    const output = files.get("/out")!;
    expect([...output]).toEqual(pixel === undefined ? [...original] : Array(6).fill(pixel));
  });

  it.each(["page.w", "page.h"])(`sync: format rejects %s`, async expression => {
    const original = new TextEncoder().encode("KEEP");
    const files = new Map([["/out", original]]);

    const args = ["-size", "3x2", "xc:#80402060", "-repage", "8x6+1+2", "-format", `%[fx:${expression}]`, "info:/out"];

    const result = runMagickCliSync(args, files);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(expression);
    const output = files.get("/out")!;
    expect(output.byteLength).toBe(0);
  });
