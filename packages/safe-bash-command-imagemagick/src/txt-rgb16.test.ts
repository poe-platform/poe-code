import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";
import native from "./txt-rgb16-fixtures.json" with { type: "json" };

// Independent ImageMagick 7.1.2-35 Q16-HDRI fixtures and TXT output.
// RGB samples: 3C311857B2CB 2D367ED3501F 230E9262332C; RGBA adds alpha 6666.

    for (const fixture of native.fixtures) {
        it.each(native.cases)(`sync preserves ${fixture.name} samples: $name`, async ({ args: options, expected }) => {
            const bytes = Uint8Array.from(atob(fixture.base64), char => char.charCodeAt(0));
            const path = `/${fixture.name}`;

            const files = new Map([[path, bytes]]);

            const args = [path, ...options, "-write", "/out.txt", "txt:-"];

            const result = runConvertCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            expect(result.stdout).toBe(expected[fixture.alpha ? 1 : 0]);
            const output = files.get("/out.txt");
            expect(new TextDecoder().decode(output)).toBe(expected[fixture.alpha ? 1 : 0]);
        });
    }
