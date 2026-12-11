import { expect, it } from "vitest";
import { encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    it.each([false, true])(`labels linear RGB TXT samples through sync, alpha=%s`, async hasAlpha => {
        const { data } = encodeImage({ width: 2, height: 1, data: Uint8Array.of(18, 52, 86, hasAlpha ? 128 : 255, 171, 205, 239, hasAlpha ? 64 : 255), format: "png", space: "srgb", channels: hasAlpha ? 4 : 3, depth: "uchar", density: 72, hasAlpha }, { format: "png" });
        const files = new Map([["/in.png", data]]);

        const args = ["/in.png", "-colorspace", "RGB", "txt:-"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe(hasAlpha
            ? "# ImageMagick pixel enumeration: 2,1,0,255,rgba\n0,0: (2,9,24,128)  #02091880  rgba(0.604883%,3.43398%,9.3059%,0.501961)\n1,0: (104,156,220,64)  #689CDC40  rgba(40.724%,61.0496%,86.3157%,0.25098)\n"
            : "# ImageMagick pixel enumeration: 2,1,0,255,rgb\n0,0: (2,9,24)  #020918  rgb(0.604883%,3.43398%,9.3059%)\n1,0: (104,156,220)  #689CDC  rgb(40.724%,61.0496%,86.3157%)\n");
    });
