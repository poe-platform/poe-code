import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";
import fixture from "../../../tests/fixtures/media/sixel-fixture.json" with { type: "json" };

  it(`decodes a native SIXEL graphic and reports its raster (sync)`, async () => {
    const bytes = new TextEncoder().encode(fixture.sixel);
    const files = new Map<string, Uint8Array>([["/native.sixel", bytes]]);

    const args = ["/native.sixel", "-depth", "8", "-write", "rgb:/out.raw", "-format", "%wx%h:%k", "info:"];
    {
      expect(runConvertCliSync(args, files))
        .toEqual({ exitCode: 0, stdout: "256x128:227", stderr: "" });
    }
    const output = files.get("/out.raw")!;
    expect(createHash("sha256").update(output).digest("hex")).toBe(fixture.rgbSha256);
  });
