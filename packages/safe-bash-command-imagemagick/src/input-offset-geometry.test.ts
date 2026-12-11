import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick: four 4x3 red/lime/blue/yellow frames, delays 7/11/17/23.
const fixture = Uint8Array.from(Buffer.from("R0lGODlhBAADAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQABwAAACwAAAAABAADAAACA4SPVgAh+QQACwAAACwAAAAABAADAIAA/wAAAAACA4SPVgAh+QQAEQAAACwAAAAABAADAIAAAP8AAAACA4SPVgAh+QQAFwAAACwAAAAABAADAID//wAAAAACA4SPVgA7", "base64"));

    for (const [spec, width, height] of [
        ["", 4, 3], ["+2+1", 4, 3], ["+2", 4, 3], ["+0+0", 4, 3], ["2x1+1+1", 2, 1], ["2x1+1+1 ", 2, 1]
    ] as const) {
        it(`sync: read geometry [${spec}] preserve frame pixels, dimensions, delays`, async () => {
            const files = new Map([["in.gif", fixture], ["out.gif", fixture]]);

            const args = [spec ? `in.gif[${spec}]` : "in.gif", "out.gif"];
            const result = runConvertCliSync(args, files);
            const actual = files.get("out.gif")!;
            expect(result.exitCode).toBe(0);
            const decoded = decodeImage(actual, { animated: true });
            expect(decoded.pages ?? 1).toBe(4);
            for (const page of [0, 1, 2, 3]) {
                const frame = decodeImage(actual, { page, coalesce: false });
                const original = decodeImage(fixture, { page });
                expect([frame.width, frame.height]).toEqual([width, height]);
                expect(frame.data).toEqual(Uint8Array.from(Array(width * height).fill([...original.data.slice(0, 4)]).flat()));
            }
            expect(decoded.delay).toEqual([70, 110, 170, 230]);
        });
    }
