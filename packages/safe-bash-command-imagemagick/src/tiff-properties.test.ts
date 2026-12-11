import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Uncompressed 4x3 RGB TIFFs with inline Artist and offset Model/Copyright ASCII tags.
const fixtures = [
  "SUkqACwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAANAAABBAABAAAABAAAAAEBBAABAAAAAwAAAAIBAwADAAAAzgAAAAMBAwABAAAAAQAAAAYBAwABAAAAAgAAAA4BAgAFAAAA1AAAABABAgAIAAAA2QAAABEBBAABAAAACAAAABUBAwABAAAAAwAAABYBBAABAAAAAwAAABcBBAABAAAAJAAAADsBAgAEAAAAUGF0AJiCAgAMAAAA4QAAAAAAAAAIAAgACABMZWFmAE1vZGVsNDIAQ29weXJpZ2h0IEEA",
  "TU0AKgAAACwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADQEAAAQAAAABAAAABAEBAAQAAAABAAAAAwECAAMAAAADAAAAzgEDAAMAAAABAAEAAAEGAAMAAAABAAIAAAEOAAIAAAAFAAAA1AEQAAIAAAAIAAAA2QERAAQAAAABAAAACAEVAAMAAAABAAMAAAEWAAQAAAABAAAAAwEXAAQAAAABAAAAJAE7AAIAAAAEUGF0AIKYAAIAAAAMAAAA4QAAAAAACAAIAAhMZWFmAE1vZGVsNDIAQ29weXJpZ2h0IEEA"
];
const format = "%[tiff:artist]|%[tiff:model]|%[tiff:rows-per-strip]|%[tiff:photometric]|%[tiff:copyright]|%c|%[tiff:endian]";

for (const [index, fixture] of fixtures.entries()) {
  const expected = `Pat|Model42|3|RGB|Copyright A|Leaf|${index === 0 ? "lsb" : "msb"}`;
  const bytes = Uint8Array.from(Buffer.from(fixture, "base64"));

    it(`formats TIFF tags (${index}, sync)`, async () => {
      const files = new Map([["/tags.tif", bytes]]);

      const args = ["identify", "-format", format, "/tags.tif"];
      const result = runMagickCliSync(args, files);
      expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: expected });
    });

}
