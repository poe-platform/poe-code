import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

  // Native ImageMagick 7.1.2-35 Q16-HDRI: activate exposes uninitialized RGB canvas alpha.
  it.each([
    { size: "1x1", input: "xc:#2060b0", operations: ["-alpha", "activate"], expected: "2060b000" },
    { size: "3x2", input: "xc:#d04080", operations: ["-alpha", "activate"], expected: "d0408000".repeat(6) },
    { size: "1x1", input: "xc:#2060b0", operations: ["-alpha", "on"], expected: "2060b0ff" },
    { size: "1x1", input: "xc:#2060b0", operations: ["-alpha", "set"], expected: "2060b0ff" },
    { size: "1x1", input: "xc:#2060b038", operations: ["-alpha", "activate"], expected: "2060b038" },
    { size: "1x1", input: "canvas:#2060b0", operations: ["-alpha", "activate"], expected: "2060b000" },
    { size: "1x1", input: "xc:#2060b0ff", operations: ["-alpha", "activate"], expected: "2060b0ff" },
    { size: "1x1", input: "xc:#20206060b0b0ffff", operations: ["-alpha", "activate"], expected: "2060b0ff" },
    { size: "1x1", input: "xc:rgba(32,96,176,1)", operations: ["-alpha", "activate"], expected: "2060b0ff" },
    { size: "1x1", input: "xc:#2060b0", operations: [], expected: "2060b0ff" },
    { size: "1x1", input: "xc:#2060b0", operations: ["-alpha", "on", "-alpha", "deactivate", "-alpha", "activate"], expected: "2060b0ff" },
    { size: "1x1", input: "xc:#2060b038", operations: ["-alpha", "deactivate", "-alpha", "activate"], expected: "2060b038" },
  ])(`sync: $size $input $operations`, async ({ size, input, operations, expected }) => {
    const argv = ["-size", size, input, ...operations, "-depth", "8", "rgba:/out"];
    const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

    const stderr = "";

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode, stderr).toBe(0);
    const bytes = files.get("/out")!;
    expect(Buffer.from(bytes).toString("hex")).toBe(expected);
  });
