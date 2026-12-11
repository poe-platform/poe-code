import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick metadata and RGB playback, including a frame after the restored transition.
for (const trailing of [false, true])

  for (const disposal of ["Previous", "None"]) {
    for (const options of [[], ["-coalesce", "-layers", "OptimizeFrame"], ["-layers", "Optimize"]]) {
      for (const pixels of [false, true]) {
        if (!pixels && options.length === 0) continue;
        it(`sync: transient ${disposal}, ${options.join(" ")}, pixels=${pixels}, trailing=${trailing}`, async () => {

          const args = ["-size", "1x1", "-delay", "7",
            "(", "xc:red", "-repage", "3x1+0+0", "-set", "dispose", "None", ")",
            "(", "xc:lime", "-repage", "3x1+1+0", "-set", "dispose", disposal, ")",
            "(", "xc:blue", "-repage", "3x1+2+0", "-set", "dispose", "None", ")",
            ...(trailing ? ["(", "xc:yellow", "-repage", "3x1+1+0", "-set", "dispose", "None", ")"] : []),
            ...options, ...(pixels
              ? ["-coalesce", "-background", "white", "-alpha", "remove", "-depth", "8", "rgb:-"]
              : ["-format", "%wx%h:%g:%D:%T;", "info:"])];
          let stdout = "";
          const result = runMagickCliSync(args, new Map());
          expect(result.exitCode).toBe(0);
          expect(result.stderr).toBe("");
          if (typeof result.stdout === "string") stdout = pixels ? Buffer.from("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array()).toString("hex") : result.stdout;
          expect(stdout).toBe(pixels
            ? (disposal === "Previous" ? "ff0000ffffffffffffff000000ff00ffffffff0000ffffff0000ff" : "ff0000ffffffffffffff000000ff00ffffffff000000ff000000ff") + (trailing ? "ff0000ffff000000ff" : "")
            : `3x1:3x1+0+0:None:7;1x1:3x1+1+0:${disposal}:7;1x1:3x1+2+0:${trailing ? "None" : disposal}:7;${trailing ? "1x1:3x1+1+0:None:7;" : ""}`);
        });
      }
    }
  }
