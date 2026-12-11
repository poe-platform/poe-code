import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

    for (const operands of [
        ["missing.png", "r.png", "r.png"],
        ["r.png", "missing.png", "r.png"],
        ["r.png", "r.png", "missing.png"],
        ["r.png", "-write", "before.png", "missing.png", "-write", "after.png"],
        ["--", "r.png", "missing.png"],
        ["r.png", "(", "missing.png", ")"],
    ]) {
        it(`sync: stops at missing input in ${operands.join(" ")}`, async () => {
            const files = new Map<string, Uint8Array>();
            runMagickCliSync(["-size", "1x1", "xc:red", "r.png"], files);
            runMagickCliSync(["-size", "1x1", "xc:blue", "b.png"], files);
            const destination = files.get("b.png")!.slice();

            const args = [...operands, "b.png"];

            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain("missing.png");
            const read = (path: string) => files.get(path);
            expect(await read("b.png")).toEqual(destination);
            if (operands.includes("before.png")) {
                expect([...decodeImage((await read("before.png"))!).data]).toEqual([255, 0, 0, 255]);
                expect(read("after.png")).toBeUndefined();
            }
        });
    }
