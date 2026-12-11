import { expect, it } from "vitest";

import { decodeImage } from "@poe-code/image-ast/portable";

import { runConvertCliSync } from "./index.js";

  it.each(["none", "leading", "initializer"])(`matches native XBM comment acceptance (sync, %s)`, async comment => {
    const input = new TextEncoder().encode(`${comment === "leading" ? "/* bitmap */\n" : ""}#define tile_width 9\n#define tile_height 2\nstatic unsigned char tile_bits[] = {\n 0x81, 0x01,${comment === "initializer" ? " /* row two */" : ""} 0x02, 0x00 };`);
    const files = new Map([["/tile.xbm", input]]);

    const args = ["/tile.xbm", "-depth", "8", "gray:-"];
    let exitCode: number, stdout = "", stderr = "";
    {
      const result = runConvertCliSync(args, files);
      exitCode = result.exitCode;
      stderr = result.stderr;
      expect(result.stdout).toBe("");
      stdout = Buffer.from(result.stdoutBytes ?? []).toString("hex");
    }
    expect(exitCode).toBe(comment === "initializer" ? 1 : 0);
    expect(stdout).toBe(comment === "initializer" ? "" : "00ffffffffffff0000ff00ffffffffffffff");
    if (comment === "initializer") expect(stderr).toContain("improper image header");
    else expect(stderr).toBe("");
  });

  it(`reads byte-padded XBM scanlines (sync)`, async () => {
    const input = new TextEncoder().encode(`#define icon_width 13\n#define icon_height 5\nstatic unsigned char icon_bits[] = {\n0x07, 0x00, 0x07, 0x00, 0x07, 0x00, 0x07, 0x00, 0x00, 0x10 };`);
    const files = new Map([["/icon.xbm", input]]);

    const args = ["/icon.xbm", "/out.png"];
    {
      expect(runConvertCliSync(args, files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    }
    const output = decodeImage(files.get("/out.png")!);
    expect([output.width, output.height]).toEqual([13, 5]);
    for (let y = 0; y < 5; y++) for (let x = 0; x < 13; x++) {
      const value = (x < 3 && y < 4) || (x === 12 && y === 4) ? 0 : 255;
      expect([...output.data.subarray((y * 13 + x) * 4, (y * 13 + x + 1) * 4)]).toEqual([value, value, value, 255]);
    }
  });

  it.each(["2", ""])(`matches native XBM array declaration acceptance (sync, [%s])`, async size => {
    const input = new TextEncoder().encode(`#define cur_width 8\n#define cur_height 2\nstatic char cur_bits[${size}] = { 0x01, 0x80 };`);
    const files = new Map([["/in.xbm", input]]);

    const args = ["/in.xbm", "-depth", "8", "gray:/out.raw"];
    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(size ? 1 : 0);
    if (size) {
      expect(result.stderr).toContain("XBM");
      expect(files.has("/out.raw")).toBe(false);
    } else {
      expect(result.stderr).toBe("");
      const output = files.get("/out.raw")!;
      expect(Buffer.from(output).toString("hex")).toBe("00ffffffffffffffffffffffffffff00");
    }
  });
