import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";
import fixtures from "./txt-native-colorspaces-fixtures.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI: xc:#3685c3 -colorspace SPACE -depth DEPTH txt:-.
// The 16-bit fixtures set 37% alpha before conversion. Expected output comes from
// reading the same native bytes with -format '%[colorspace]/%[pixel:p{0,0}]' info:.

  for (const prefix of ["", "txt:"]) {
    it.each(fixtures)(`reads native $space TXT at $depth bits (sync, ${prefix || "signature"})`, async fixture => {
      const bytes = new TextEncoder().encode(fixture.text);
      const files = new Map([["/native.dat", bytes]]);

      const args = [prefix + "/native.dat", "-format", "%[colorspace]/%[pixel:p{0,0}]", "info:"];
      let result;
      {
        result = runConvertCliSync(args, files);
      }
      expect(result).toMatchObject({ exitCode: fixture.exitCode, stdout: fixture.stdout });
      if (fixture.exitCode === 0) expect(result.stderr).toBe("");
      else expect(result.stderr).toContain("Unsupported TXT colorspace: ohta");
    });
  }
