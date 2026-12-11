import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runConvertCliSync } from "./index.js";

  for (const operation of ["OptimizeFrame", "OptimizePlus", "Optimize"]) {
    it.each([false, true])(`sync ${operation} preserves initial playback (opaque=%s)`, async opaque => {

      const files = new Map<string, Uint8Array>();
      const input = ["-size", "3x2", "-delay", "5", opaque ? "xc:red" : "xc:none", "-delay", "6", "xc:blue", "-layers", operation];
      const run = async (output: string[]) => {
        const args = [...input, ...output];

        return runConvertCliSync(args, files);
      };
      expect(await run(["-format", "%wx%h %g %T %D;", "info:"])).toMatchObject({
        exitCode: 0, stderr: "", stdout: `${opaque ? "3x2 3x2+0+0" : "1x1 3x2-1-1"} 5 None;3x2 3x2+0+0 6 None;`,
      });
      expect(await run(["out.gif"])).toMatchObject({ exitCode: 0, stderr: "" });
      const bytes = files.get("out.gif")!;
      expect(decodeImage(bytes, { page: 0, coalesce: false })).toMatchObject({ width: opaque ? 3 : 1, height: opaque ? 2 : 1 });
      const decoded = decodeImage(bytes, { animated: true });
      expect(decoded.delay).toEqual([50, 60]);
      expect(decoded.data).toEqual(new Uint8Array([
        ...Array.from({ length: 6 }, () => opaque ? [255, 0, 0, 255] : [0, 0, 0, 0]).flat(),
        ...Array.from({ length: 6 }, () => [0, 0, 255, 255]).flat(),
      ]));
    });
  }
