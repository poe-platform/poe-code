import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";
import fixtures from "../../../tests/fixtures/media/xwd-fixtures.json" with { type: "json" };

for (const [layout, encoded] of Object.entries(fixtures)) {

    it(`converts ${layout} XWD to PNG with native pixels (sync)`, async () => {
      const input = Buffer.from(encoded, "base64"), files = new Map<string, Uint8Array>([["/in.xwd", input]]);

      const args = ["/in.xwd", "/out.png"];
      {
        expect(runConvertCliSync(args, files))
          .toEqual({ exitCode: 0, stdout: "", stderr: "" });
      }
      const image = decodeImage(files.get("/out.png")!);
      expect(image).toMatchObject({ width: 7, height: 3 });
      const rgb = image.data.filter((_, i) => i % 4 !== 3);
      expect(rgb.length).toBe(63);
      expect(createHash("sha256").update(rgb).digest("hex")).toBe("bed3a6dc1b82cf207d47ca34c4763d6756229e52f04bf5fb9dd50f8dd5a852a6");
      expect(image.data.filter((_, i) => i % 4 === 3).every(alpha => alpha === 255)).toBe(true);
    });

}
