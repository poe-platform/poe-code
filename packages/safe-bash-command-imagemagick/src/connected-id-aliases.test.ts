import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const input = new TextEncoder().encode("P2\n5 4\n255\n0 0 0 0 255\n0 80 0 255 0\n0 0 80 0 0\n140 140 140 0 220\n");

 for (const [selector, ids, hex] of [
  ["keep", [0, 1], "00000000000000000001000000000000000000000000000000000000000000000000000000000000"],
  ["remove", [0, 4, 6, 2, 3, 5, 7], "00000000000000000000000000020000000300040000000000050004000400060006000600040007"],
 ] as const) for (const alias of [selector, `${selector}-ids`]) for (const reset of [false, true]) {
  it(`selects component ${alias}, reset=${reset} (sync)`, async () => {
   const files = new Map([["in.pgm", input], ["out.raw", new TextEncoder().encode("KEEP")]]);

   const args = ["in.pgm", "-define", "connected-components:verbose=true", "-define", `connected-components:${alias}=1`, ...(reset ? ["+define", `connected-components:${alias}`] : []), "-connected-components", "4", "-depth", "16", "-endian", "MSB", "gray:out.raw"];

   let stdout = "", stderr = "";
   const result = runMagickCliSync(args, files);
   if (typeof result.stdout === "string") stdout = result.stdout;
   if (typeof result.stderr === "string") stderr = result.stderr;
   expect(result.exitCode).toBe(0);
   expect(stderr).toBe("");
   expect(stdout.trim().split("\n").slice(1).map(line => Number(line.trim().split(":")[0]))).toEqual(reset ? [0, 4, 6, 1, 2, 3, 5, 7] : ids);
   const bytes = files.get("out.raw")!;
   expect(Buffer.from(bytes).toString("hex")).toBe(reset ? "00000000000000000001000000020000000300040000000000050004000400060006000600040007" : hex);
  });
 }
