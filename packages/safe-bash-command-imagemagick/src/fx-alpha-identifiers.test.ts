import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI treats these names as user variables, not channels.

  for (const operation of ["fx", "format"] as const) {
    it.each([
      { expression: "alpha", valid: false },
      { expression: "opacity", valid: false },
      { expression: "u.alpha", valid: false },
      { expression: "u.opacity", valid: false },
      { expression: "alpha=0.5;alpha", valid: true },
      { expression: "opacity=0.5;opacity", valid: true },
      { expression: "a", valid: true }
    ])(`sync: ${operation} $expression`, async ({ expression, valid }) => {

      const files = new Map<string, Uint8Array>();
      const args = [expression === "a" ? "xc:#12345680" : "xc:#123456", ...(operation === "fx"
        ? ["-fx", expression, "-depth", "8", "rgb:/out"]
        : ["-format", `%[fx:${expression}]`, "info:/out"])];

      const stdout = "", stderr = "";
      const result = runMagickCliSync(args, files);
      const output = typeof result.stdout === "string" && true && typeof result.stderr === "string" ? result : { ...result, stdout, stderr };
      expect(output.exitCode, typeof output.stderr === "string" ? output.stderr : stderr).toBe(valid ? 0 : 1);
      expect(output.stdout).toBe("");
      expect(output.stderr).toEqual(valid ? "" : expect.stringContaining(expression.split(".").at(-1)!));
      const bytes = files.get("/out");
      if (!valid && operation === "fx") expect(bytes).toBeUndefined();
      else if (operation === "format") {
        expect(bytes).toBeDefined();
        expect(new TextDecoder().decode(bytes)).toBe(valid ? expression === "a" ? "0.501961" : "0.5" : "");
      }
      else expect(Array.from(bytes!)).toEqual([128, 128, 128]);
    });
  }
