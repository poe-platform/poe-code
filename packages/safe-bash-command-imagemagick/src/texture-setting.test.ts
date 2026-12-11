import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

  it.each([
    ["xc:red", "xc:lime"],
    ["xc:red", "xc:lime", "-texture", "xc:blue"],
    ["xc:red", "xc:lime", "-texture", "in.ppm"],
    ["xc:red", "xc:lime", "-texture", "missing.ppm"],
    ["xc:red", "xc:lime", "+texture"],
    ["-texture", "xc:blue", "xc:red", "+texture", "xc:lime"],
    ["xc:red", "(", "-texture", "in.ppm", "xc:lime", "+texture", ")"]
  ])(`accepts texture settings without adding or changing pixels (sync): %j`, async (...inputs) => {
    const argv = [...inputs, "+append", "-depth", "8", "rgb:-"];
    const texture = Uint8Array.from([...new TextEncoder().encode("P6\n1 1\n255\n"), 1, 2, 3]);

    const files = new Map([["in.ppm", texture]]);

    const result = runMagickCliSync(argv, files);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const output = Buffer.from("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : []);
    expect(output.toString("hex")).toBe("ff000000ff00");
  });
