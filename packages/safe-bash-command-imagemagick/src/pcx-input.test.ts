import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";
import fixtures from "../../../tests/fixtures/media/pcx-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-35: magick in.ppm -units PixelsPerInch -density 36x72 native.pcx
// P6 input: 3x2, maxval 255, followed by the RGB samples asserted below.

  it(`reads native PCX pixels independently of PCX encoding (sync)`, async () => {
    const input = Buffer.from(fixtures.rgb, "base64"), files = new Map<string, Uint8Array>([["/in.pcx", input]]);

    const args = ["/in.pcx", "-depth", "8", "rgb:/out.raw"];
    {
      expect(runConvertCliSync(args, files))
        .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    }
    const output = files.get("/out.raw")!;
    expect(Buffer.from(output).toString("hex")).toBe("ff000000ff000000ffffee00991177245384");
  });

  it(`reports native PCX resolution (sync)`, async () => {
    const input = Buffer.from(fixtures.rgb, "base64"), files = new Map<string, Uint8Array>([["/in.pcx", input]]);

    const args = ["/in.pcx", "-format", "%x %y %U", "info:"];
    expect(runConvertCliSync(args, files))
      .toEqual({ exitCode: 0, stdout: "36 72 PixelsPerInch", stderr: "" });
  });
