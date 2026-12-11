import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

const input = Buffer.concat([
  Buffer.from("P6\n2 2\n65535\n"),
  Buffer.from("123456789abcdef013572468101121223132414251526162", "hex")
]);

// Exact native ImageMagick 7.1.2-35 Q16-HDRI output from the same 16-bit RGB input.

  it.each([
    { depth: "8", coder: "gray", hex: "4c3f1f4f" },
    { depth: "8", coder: "graya", hex: "4cff3fff1fff4fff" },
    { depth: "16", coder: "gray", hex: "e14cde3faa1e104f" },
    { depth: "8", coder: "rgb", hex: "12569ade1324102131415161" }
  ])(`sync: applies RGB depth before exporting $depth-bit $coder`, async ({ depth, coder, hex }) => {
    const args = ["/in.ppm", ...(["-tile", "1x", "-geometry", "+0+0"]), "-depth", depth, `${coder}:-`];

    let output: Uint8Array;
    {
      const files = new Map([["/in.ppm", input]]);
      const result = runMontageCliSync(args, files);
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      output = result.stdoutBytes!;
    }
    expect(Buffer.from(output).toString("hex")).toBe(hex);
  });
