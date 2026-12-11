import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

  for (const operation of [["-layers", "RemoveDups"], ["-layers", "CompareAny"], ["-deconstruct"]]) {
    it.each([
      { settings: ["-fuzz", "5%"], collapse: true },
      { settings: ["-fuzz", "5%", "+fuzz"], collapse: false },
      { settings: ["-fuzz", "5%", "-fuzz", "0%"], collapse: false },
      { settings: ["-fuzz", "5%", "+fuzz", "-fuzz", "5%"], collapse: true },
    ])(`sync ${operation.join(" ")} applies $settings`, async ({ settings, collapse }) => {
      const input = encodeImage({ width: 1, height: 2, pageHeight: 1, pages: 2,
        format: "gif", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: false,
        data: new Uint8Array([100, 100, 100, 255, 110, 110, 110, 255]),
        delay: [30, 50], disposal: 1 }, { format: "gif", pageHeight: 1 }).data;
      const files = new Map([["in.gif", input]]);

      const args = ["in.gif", ...settings, ...operation, "out.gif"];

      const result = runConvertCliSync(args, files);
      expect(result.exitCode).toBe(0);
      const output = decodeImage(files.get("out.gif")!, { animated: true });
      expect(output.delay).toEqual(collapse ? [operation[1] === "RemoveDups" ? 80 : 30] : [30, 50]);
      expect([...output.data]).toEqual(collapse ? (operation[1] === "RemoveDups" ? [110, 110, 110, 255] : [100, 100, 100, 255])
        : [100, 100, 100, 255, 110, 110, 110, 255]);
    });
  }
