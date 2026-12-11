import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const input = Uint8Array.from(Buffer.from("50350a3320320a3235350a112233445566", "hex"));

  for (const beforeInput of [false, true]) {
    for (const setting of [["-set", "option:orient", "RightTop"], ["-orient", "RightTop"]]) {
      it.each([
        { operation: [], output: ["-format", "%wx%h:%[orientation]", "info:/out"], expected: "3x2:RightTop" },
        { operation: ["-auto-orient"], output: ["-format", "%wx%h:%[orientation]", "info:/out"], expected: "2x3:RightTop" },
        { operation: ["-auto-orient"], output: ["-depth", "8", "gray:/out"], expected: "441155226633" }
      ])(`sync beforeInput=${beforeInput} ${setting.join(" ")} $output after $operation`, async ({ operation, output, expected }) => {
        const files = new Map([["/in.pgm", input]]);

        const args = [...(beforeInput ? [...setting, "/in.pgm"] : ["/in.pgm", ...setting]), ...operation, ...output];
        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        const bytes = files.get("/out")!;
        expect(Buffer.from(bytes).toString(output.includes("gray:/out") ? "hex" : "utf8")).toBe(expected);
      });
    }
  }
