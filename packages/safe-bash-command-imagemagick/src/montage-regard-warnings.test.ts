import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

  it.each([
    { options: ["-bordercolor", "NoSuchColor"], exitCode: 0, warning: true },
    { options: ["-regard-warnings", "-bordercolor", "NoSuchColor"], exitCode: 1, warning: true },
    { options: ["+regard-warnings", "-bordercolor", "NoSuchColor"], exitCode: 0, warning: true },
    { options: ["-regard-warnings"], exitCode: 0, warning: false },
    { options: [], exitCode: 0, warning: false },
    { options: ["-regard-warnings", "+regard-warnings", "-bordercolor", "NoSuchColor"], exitCode: 1, warning: true },
    { options: ["-bordercolor", "NoSuchColor", "-regard-warnings"], exitCode: 1, warning: true },
  ])(`sync preserves formatted montage output for $options`, async ({ options, exitCode, warning }) => {
    const args = ["xc:red", "xc:blue", "-tile", "2x1", "-geometry", "+0+0", ...options, "-format", "%w", "info:"];

    let result;
    {
      const files = new Map<string, Uint8Array>();
      result = runMontageCliSync(args, files);
    }
    expect(result).toEqual({ exitCode, stdout: "2", stderr: warning ? "montage: unrecognized color `NoSuchColor'\n" : "" });
  });

  for (const output of ["ppm:-", "sheet.ppm", "info:width.txt"]) {
    it(`sync publishes ${output} before reporting a warning failure`, async () => {
      const args = ["xc:red", "xc:blue", "-tile", "2x1", "-geometry", "+0+0",
        "-regard-warnings", "-bordercolor", "NoSuchColor", "-format", "%w", output];

      const files = new Map<string, Uint8Array>();
      let result;
      {
        result = runMontageCliSync(args, files);
      }
      expect(result).toMatchObject({ exitCode: 1, stderr: "montage: unrecognized color `NoSuchColor'\n" });
      const path = output === "sheet.ppm" ? "sheet.ppm" : "width.txt";
      const bytes = output === "ppm:-" ? result.stdoutBytes!
        : files.get(path)!;
      if (output === "info:width.txt") expect(new TextDecoder().decode(bytes)).toBe("2");
      else {
        const image = decodeImage(bytes);
        expect([image.width, image.height]).toEqual([2, 1]);
        expect(image.data).toEqual(new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255]));
      }
    });
  }
