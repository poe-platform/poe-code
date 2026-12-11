import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

 for (const [name, adjustment, defines, expected] of [
  ["adjusted labels", ["-evaluate", "add", "10%"], [], "000000000000000100010001"],
  ["adjusted mean colors", ["-evaluate", "add", "10%"], ["-define", "connected-components:mean-color=true"], "30b157d872f3cf4f820242c3"],
  ["unadjusted labels", [], [], "000000000000000100010001"],
 ] as const) {
  it(`exports ${name} (sync)`, async () => {
   const files = new Map<string, Uint8Array>();

   const args = ["xc:#173e59", "xc:#b56829", "+append", ...adjustment, ...defines, "-connected-components", "4", "-depth", "16", "-endian", "MSB", "rgb:out.rgb"];

   const result = runConvertCliSync(args, files);
   expect(result.exitCode).toBe(0);
   expect(result.stderr).toBe("");
   const bytes = files.get("out.rgb")!;
   expect(Buffer.from(bytes).toString("hex")).toBe(expected);
  });
 }
