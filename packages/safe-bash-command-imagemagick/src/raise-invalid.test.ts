import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    for (const option of ["-raise", "+raise"])
    for (const existing of [false, true]) {
        it.each(["oops", "2oops", "2x1junk", ""])(`rejects invalid ${option} %s without writing, sync, existing=${existing}`, async geometry => {
            const original = Uint8Array.of(1, 2, 3);
            const files = new Map<string, Uint8Array>();

            if (existing) {
                files.set("out.png", original);

            }
            const args = ["-size", "12x10", "xc:#204060", option, geometry, "out.png"];

            const result = runConvertCliSync(args, files);
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain(`invalid argument for option '${option}'`);
            const output = files.get("out.png");
            expect(output).toEqual(existing ? original : undefined);
        });
    }
