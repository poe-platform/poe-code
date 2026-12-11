import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI clamps 300 to 255 and preserves green/blue.

  for (const red of [255, 300]) {
    it.each(["raw", "fx"])(`clamps TXT channels (sync, red=${red}, %s)`, async output => {
      const bytes = new TextEncoder().encode(`# ImageMagick pixel enumeration: 1,1,0,255,srgb\n0,0: (${red},2,3)\n`);
      const files = new Map([["/in.txt", bytes]]);
      const args = output === "raw" ? ["/in.txt", "-depth", "8", "rgb:/out.rgb"]
        : ["/in.txt", "-format", "%[fx:p.r],%[fx:p.g],%[fx:p.b]", "info:"];

      const result = runConvertCliSync(args, files);
      expect(result).toEqual({ exitCode: 0, stderr: "", stdout: output === "fx" ? "1,0.00784314,0.0117647" : "" });
      if (output === "raw") {
        const raw = files.get("/out.rgb")!;
        expect(Buffer.from(raw).toString("hex")).toBe("ff0203");
      }
    });
  }
