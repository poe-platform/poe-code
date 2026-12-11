import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

  for (const disposal of ["Background", "None"]) {
    for (const options of [["-coalesce"], ["-coalesce", "-layers", "OptimizeFrame"], ["-layers", "Optimize"]]) {
      for (const pixels of [false, true]) {
        it(`sync preserves positioned middle ${disposal} disposal (${options.join(" ")}, pixels=${pixels})`, async () => {
          const args = ["-size", "1x1", "-delay", "7",
            "(", "xc:red", "-repage", "3x1+0+0", "-set", "dispose", "None", ")",
            "(", "xc:lime", "-repage", "3x1+1+0", "-set", "dispose", disposal, ")",
            "(", "xc:blue", "-repage", "3x1+2+0", "-set", "dispose", "None", ")",
            ...options, ...(pixels ? ["-coalesce", "-background", "white", "-alpha", "remove", "-depth", "8", "rgb:-"]
              : ["-format", "%wx%h:%g:%D:%T;", "info:"])];

          const chunks: Uint8Array[] = [];

          const result = runConvertCliSync(args, new Map());
          expect(result.exitCode).toBe(0);
          expect(result.stderr).toBe("");
          if (pixels) {
            const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(chunks);
            expect(Buffer.from(bytes).toString("hex")).toBe("ff0000ffffffffffffff000000ff00ffffffff0000" +
              (disposal === "Background" ? "ffffff" : "00ff00") + "0000ff");
          } else {
            const secondDisposal = disposal === "Background" ? "Background" : "None";
            const second = options.length === 1 ? "3x1:3x1+0+0" : "1x1:3x1+1+0";
            const third = options.length === 1 ? "3x1:3x1+0+0" : "1x1:3x1+2+0";
            expect(result.stdout).toBe(
              `3x1:3x1+0+0:None:7;${second}:${secondDisposal}:7;${third}:${secondDisposal}:7;`);
          }
        });
      }
    }
  }
