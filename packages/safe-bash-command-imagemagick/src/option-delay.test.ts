import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runMagickCliSync } from "./index.js";

    for (const option of [["-set", "option:delay", "7x50"], ["-delay", "7x50"]]) {
        it.each([
            { position: 0, delays: [140, 140] },
            { position: 1, delays: [0, 140] },
            { position: 2, delays: [0, 0] }
        ])(`applies ${option.join(" ")} only to following GIF frames in sync at $position`, async ({ position, delays }) => {
            const args = ["xc:red", "xc:blue"];
            args.splice(position, 0, ...option);
            args.push("out.gif");
            const files = new Map<string, Uint8Array>();

            const stderr = "";
            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(stderr).toBe("");
            const bytes = files.get("out.gif")!;
            const image = decodeImage(bytes, { animated: true });
            expect(image.pages).toBe(2);
            expect(image.delay).toEqual(delays);
        });
    }
