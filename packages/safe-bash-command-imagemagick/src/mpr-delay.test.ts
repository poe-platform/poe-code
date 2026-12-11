import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

  it.each([
    { operations: ["-write", "mpr:seq", "-delete", "0-1", "mpr:seq"], expected: "12;12;" },
    { operations: ["-write", "mpr:seq", "-delete", "0-1", "-delay", "19", "mpr:seq"], expected: "19;19;" },
    { operations: ["-write", "mpr:seq", "-delete", "0-1", "+delay", "mpr:seq"], expected: "0;0;" },
    { operations: [], expected: "7;12;" },
    { operations: ["-write", "mpr:seq", "-delay", "19", "mpr:seq", "+delay", "mpr:seq"], expected: "7;12;19;19;0;0;" },
  ])(`applies the active delay only to MPR reads (sync): $operations`, async ({ operations, expected }) => {
    const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

    const argv = ["-delay", "7", "xc:red", "-delay", "12", "xc:blue", ...operations, "-format", "%T;", "info:/out"];
    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    const output = files.get("/out")!;
    expect(new TextDecoder().decode(output)).toBe(expected);
  });
