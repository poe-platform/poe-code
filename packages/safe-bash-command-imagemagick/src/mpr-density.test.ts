import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

  it.each([
    {
      name: "uses the active density when reading every saved frame",
      inputs: ["-density", "72", "xc:red", "-density", "120", "xc:blue", "-write", "mpr:seq", "-delete", "0-1", "-density", "144", "mpr:seq"],
      expected: "144/144;144/144;",
    },
    {
      name: "keeps the density when no new setting follows the write",
      inputs: ["-density", "72", "xc:red", "-density", "120", "xc:blue", "-write", "mpr:seq", "-delete", "0-1", "mpr:seq"],
      expected: "120/120;120/120;",
    },
    {
      name: "updates the existing list without an MPR round trip",
      inputs: ["-density", "72", "xc:red", "-density", "120", "xc:blue"],
      expected: "120/120;120/120;",
    },
    {
      name: "applies separate axes to selected saved frames",
      inputs: ["-density", "120", "xc:red", "xc:blue", "-write", "mpr:seq", "-delete", "0-1", "-density", "144x96", "mpr:seq[1,0,1]"],
      expected: "144/96;144/96;144/96;",
    },
    {
      name: "preserves saved density without an active density setting",
      inputs: ["xc:red", "-set", "density", "120x96", "-write", "mpr:seq", "+delete", "mpr:seq"],
      expected: "120/96;",
    },
  ])(`$name (sync)`, async ({ inputs, expected }) => {

    const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

    const args = [...inputs, "-format", "%x/%y;", "info:/out"];

    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = files.get("/out")!;
    expect(new TextDecoder().decode(output)).toBe(expected);
  });
