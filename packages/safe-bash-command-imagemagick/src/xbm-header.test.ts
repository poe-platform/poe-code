import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

  for (const prefix of ["", "xbm:"]) {
    it.each(["include", "guard"])(`reads XBM with %s (sync, ${prefix || "automatic"})`, async kind => {
      const header = "#define tile_width 9\n#define tile_height 2\n";
      const bits = "static unsigned char tile_bits[] = { 0x81, 0x01, 0x02, 0x00 };\n";
      const input = new TextEncoder().encode(kind === "include"
        ? `${header}#include <stdint.h>\n${bits}`
        : `#ifndef TILE_ICON\n#define TILE_ICON\n${header}${bits}#endif\n`);
      const files = new Map([["/in.xbm", input]]);

      const args = [`${prefix}/in.xbm`, "-depth", "8", "gray:/out.raw"];
      {
        expect(runConvertCliSync(args, files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      }
      const output = files.get("/out.raw")!;
      expect(Buffer.from(output).toString("hex")).toBe("00ffffffffffff0000ff00ffffffffffffff");
    });
  }
  it.each([
    ["leading comment", "/* hand drawn */\n#define cur_width 8"],
    ["tab", "#define\tcur_width 8"],
    ["preprocessor whitespace", " \t# \tdefine\tcur_width 8"],
    ["comment tokens", "/* #define short { */\n#define cur_width 8"]
  ])(`reads XBM with %s (sync)`, async (_label, header) => {
    const input = new TextEncoder().encode(`${header}\n#define cur_height 2\nstatic char cur_bits[] = { 0x01, 0x80 };`);
    const files = new Map([["/in.xbm", input]]);

    const args = ["/in.xbm", "-depth", "8", "gray:/out.raw"];
    {
      expect(runConvertCliSync(args, files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    }
    const output = files.get("/out.raw")!;
    expect([...output]).toEqual([0, ...Array<number>(14).fill(255), 0]);
  });
