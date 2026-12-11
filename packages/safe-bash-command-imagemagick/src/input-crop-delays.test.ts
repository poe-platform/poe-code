import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick: four 4x3 red/lime/blue/yellow frames, delays 7/11/17/23.
const fixture = Uint8Array.from(Buffer.from("R0lGODlhBAADAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQABwAAACwAAAAABAADAAACA4SPVgAh+QQACwAAACwAAAAABAADAIAA/wAAAAACA4SPVgAh+QQAEQAAACwAAAAABAADAIAAAP8AAAACA4SPVgAh+QQAFwAAACwAAAAABAADAID//wAAAAACA4SPVgA7", "base64"));

    for (const operator of [false, true]) {
        for (const [suffix, width, height] of [
            ["[2x1+99+99]", 1, 1], ["[2x1-1-1]", 1, 1],
            ["[2x1+1+1]", 2, 1], ["", 4, 3]
        ] as const) {
            it(`sync: ${operator ? "operator" : "input"} crop ${suffix} preserves stored frame delays`, async () => {
                const files = new Map([["in.gif", fixture], ["out.gif", fixture]]);

                const args = operator && suffix ? ["in.gif", "-crop", suffix.slice(1, -1), "out.gif"] : [`in.gif${suffix}`, "out.gif"];
                const result = runConvertCliSync(args, files);
                const actual = files.get("out.gif")!;
                expect(result.exitCode).toBe(0);
                const decoded = decodeImage(actual, { animated: true });
                expect(decoded.pages).toBe(4);
                expect(decoded.delay).toEqual([70, 110, 170, 230]);
                for (let page = 0; page < 4; page++) {
                    const frame = decodeImage(actual, { page, coalesce: false });
                    expect([frame.width, frame.height]).toEqual([width, height]);
                }
            });
        }
    }
