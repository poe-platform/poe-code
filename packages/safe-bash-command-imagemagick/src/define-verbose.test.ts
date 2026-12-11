import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

 for (const restore of [false, true]) it(`clears and restores verbose without clearing mean-color (sync, restore=${restore})`, async () => {
  const args = ["xc:red", "xc:blue", "+append", "-define", "connected-components:mean-color=true",
   "-define", "connected-components:verbose=true", "+define", "connected-components:verbose",
   ...(restore ? ["-define", "connected-components:verbose=true"] : []), "-connected-components", "4", "out.png"];
  const files = new Map<string, Uint8Array>();

  const result = runConvertCliSync(args, files);
  expect(result).toEqual({ exitCode: 0, stderr: "", stdout: restore
   ? "Objects (id: bounding-box centroid area mean-color):\n  0: 1x1+0+0 0.0,0.0 1 srgb(255,0,0)\n  1: 1x1+1+0 1.0,0.0 1 srgb(0,0,255)\n"
   : "" });
  expect([...decodeImage(files.get("out.png")!).data])
   .toEqual([255,0,0,255,0,0,255,255]);
 });
