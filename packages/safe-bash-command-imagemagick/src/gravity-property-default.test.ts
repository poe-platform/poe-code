import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

  it.each([
    ["-set", "gravity", "Static"],
    ["-gravity", "SouthEast", "-set", "option:gravity", "Static"],
    ["-gravity", "SouthEast", "-set", "option:gravity", "none"],
    [],
  ].map(setting => ({ setting })))(`sync: defaults to upper-left placement for $setting`, async ({ setting }) => {
    const args = ["xc:red", "xc:blue", "+append", "-background", "black", ...setting,
      "-extent", "4x2", "-depth", "8", "rgb:/out"];
    const files = new Map<string, Uint8Array>();

    let exitCode: number, stderr = "";
    {
      const result = runMagickCliSync(args, files);
      ({ exitCode, stderr } = result);
    }
    expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
    const output = files.get("/out")!;
    expect(Buffer.from(output).toString("hex")).toBe("ff00000000ff000000000000000000000000000000000000");
  });
