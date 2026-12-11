import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

  it.each([
    { transform: [], current: "3x2" },
    { transform: ["-transpose"], current: "2x3" },
    { transform: ["-transverse"], current: "2x3" },
    { transform: ["-crop", "1x1+0+0"], current: "1x1" },
    { transform: ["-resize", "1x1!"], current: "1x1" },
  ])(`sync preserves original geometry after $transform`, async ({ transform, current }) => {
    const args = ["-size", "3x2", "xc:#80402060", ...transform, "-format", "%G|%wx%h", "info:/out"];

    const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

    const result = runMagickCliSync(args, files);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(new TextDecoder().decode(files.get("/out")))
      .toBe(`3x2|${current}`);
  });
