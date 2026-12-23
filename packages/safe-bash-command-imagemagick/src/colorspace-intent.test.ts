import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { decodeImage } from "@poe-code/image-ast";
import { runConvertCliSync, runMagickCli } from "./index.js";
import inputs from "./colorspace-intent-fixtures.json" with { type: "json" };
import profiles from "./icc-conversion-fixtures.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-35 Q16-HDRI intent transitions; authored RGBA/GrayAlpha PNGs.
for (const route of ["buffered", "retained"]) {
  for (const input of inputs) {
    it(`updates conversion intent at ${input.depth} bits, ${input.space}, ${input.intent}, ${route}`, async () => {
      const files = new Map<string, Uint8Array>([
        ["/in.png", Buffer.from(input.input, "hex")],
        ["/gray.icc", Buffer.from(profiles["default_gray.icc"], "base64")],
        ["/srgb.icc", Buffer.from(profiles["srgb.icc"], "base64")],
      ]);
      const filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      for (const [name, bytes] of files) await writeFuseFile(filesystem, name, bytes);
      const source = decodeImage(files.get("/in.png")!);
      const alpha = Array.from(source.data16 ?? source.data).filter((_, index) => index % 4 === 3);
      const cases: [string[], string][] = [
        [[], input.intent],
        [["-strip"], input.intent],
        [["-intent", "Relative"], "Relative"],
        [["+intent"], "Undefined"],
        [["-colorspace", "RGB"], "Undefined"],
        [["-colorspace", "LinearGray"], "Undefined"],
        [["-colorspace", "sRGB"], "Perceptual"],
        [["-colorspace", "RGB", "-colorspace", "sRGB"], "Perceptual"],
        [["-intent", "Relative", "-colorspace", "RGB"], "Relative"],
        [["-colorspace", "RGB", "-intent", "Absolute"], "Absolute"],
        [["-colorspace", "RGB", "-intent", "Absolute", "-colorspace", "RGB"], "Absolute"],
        [["-colorspace", "RGB", "-colorspace", "sRGB", "+intent"], "Undefined"],
        ...(input.space === "gray" ? [
          [["-profile", "/gray.icc", "-profile", "/srgb.icc"], "Perceptual"],
          [["-profile", "/gray.icc", "-intent", "Saturation", "-profile", "/srgb.icc"], "Saturation"],
        ] satisfies [string[], string][] : []),
      ];
      for (const [options, intent] of cases) {
        const args = ["/in.png", ...options, "-write", "/out.miff", "-verbose", "info:"];
        const result = route === "buffered" ? runConvertCliSync(args, files)
          : await runMagickCli(args, { filesystem, cwd: "/" });
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stdout, options.join(" ")).toContain(`Rendering intent: ${intent}\n`);
        const bytes = route === "buffered" ? files.get("/out.miff")! : await readFuseFile(filesystem, "/out.miff");
        const header = new TextDecoder().decode(bytes.subarray(0, bytes.indexOf(26)));
        if (intent === "Undefined") expect(header).not.toContain("rendering-intent=");
        else expect(header).toContain(`rendering-intent=${intent}\n`);
        const output = decodeImage(bytes);
        expect(output.hasAlpha).toBe(true);
        expect(Array.from(output.data16 ?? output.data).filter((_, index) => index % 4 === 3)).toEqual(alpha);
      }
    });
  }
}
