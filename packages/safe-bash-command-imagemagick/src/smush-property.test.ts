import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { runConvertCliSync } from "./index.js";
import fixtures from "./smush-fixtures.json" with { type: "json" };

    for (const operation of ["+smush", "-smush"]) {
        const fixture = fixtures.find(value => value.name === `${operation} 2`)!;
        it.each([
            { gap: "%[fx:1+1]", settings: [] },
            { gap: "%w", settings: [] },
            { gap: "%h", settings: [] },
            { gap: "%[fx:w]", settings: [] },
            { gap: "%[fx:mean.r*2]", settings: [] },
            { gap: "%[mygap]", settings: ["-set", "option:mygap", "2"] },
            { gap: "%[option:mygap]", settings: ["-set", "option:mygap", "2"] },
            { gap: "%[mygap]", settings: ["-set", "mygap", "2"] },
        ])(`sync ${operation} expands $gap against the first image`, async ({ gap, settings }) => {
            const argumentValues = createCommandArguments([
                ...fixture.args.slice(0, -2), ...settings, operation, gap,
                "-set", "option:mygap", "9", "out.png",
            ]);

            const files = new Map<string, Uint8Array>();

            const result = runConvertCliSync(argumentValues.args, files);
            expect(result.stderr).toBe("");
            expect(result.exitCode).toBe(0);
            const image = decodeImage(files.get("out.png")!);
            expect([image.width, image.height]).toEqual([fixture.width, fixture.height]);
            expect([...image.data]).toEqual(fixture.pixels);
        });

        it.each(["2bad", "", "9007199254740992"])(`sync ${operation} preserves the destination for invalid expanded gap %s`, async gap => {
            const original = new TextEncoder().encode("keep existing output");

            const files = new Map([["out.png", original]]);

            const argumentValues = createCommandArguments([
                ...fixture.args.slice(0, -2), "-set", "option:mygap", gap, operation, "%[mygap]", "out.png",
            ]);

            const result = runConvertCliSync(argumentValues.args, files);
            expect(result.exitCode).not.toBe(0);
            expect(result.stderr).toContain("Invalid smush geometry");
            expect(files.get("out.png")).toEqual(original);
        });
    }
