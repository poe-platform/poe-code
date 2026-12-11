import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

  for (const target of ["info:", "info:out"]) {
    it.each([
      { options: ["-fuzz", "20%"], value: "20%" },
      { options: ["-fuzz", "20%", "-fuzz", "0%"], value: "0%" },
      { options: ["-fuzz", "20%", "-fuzz", "0%", "+fuzz"], value: "0" },
      { options: ["+fuzz"], value: "0" },
      { options: ["-fuzz", "3276.75"], value: "3276.75" },
      { options: ["-fuzz", "01.50%"], value: "01.50%" },
      { options: [], value: undefined }
    ])(`formats the active fuzz value (sync, ${target}): $options`, async ({ options, value }) => {

      const keep = new TextEncoder().encode("KEEP");

      const files = new Map([["out", keep]]);
      const args = ["xc:#2060b080", ...options, "-format", "a:%[fuzz]:b", target];
      let result;
      {
        result = runMagickCliSync(args, files);
      }
      const expected = `a:${value ?? ""}:b`;
      expect(result).toEqual({
        exitCode: 0, stdout: target === "info:" ? expected : "",
        stderr: value === undefined ? "magick: unknown image property '%[fuzz]'\n" : ""
      });
      const output = files.get("out");
      expect(new TextDecoder().decode(output)).toBe(target === "info:" ? "KEEP" : expected);
    });
  }
