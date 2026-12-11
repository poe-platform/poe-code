import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

{

    async function run(options: string[], format = "%[intent]") {
        const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

        const args = ["xc:#2060b080", ...options, "-format", format, "info:/out"];

        const result = runMagickCliSync(args, files);
        return { ...result, output: new TextDecoder().decode(files.get("/out")) };
    }

    it.each(["saturation", "Perceptual", "Relative", "Absolute", "Undefined", "pErCePtUaL"])(`preserves rendering intent spelling (sync): %s`, async intent => {
        expect(await run(["-intent", intent], "%[intent]|%[option:intent]")).toEqual({
            exitCode: 0, stdout: "", stderr: "", output: `${intent}|${intent}`
        });
    });

    it(`resets rendering intent (sync)`, async () => {
        expect(await run(["-intent", "saturation", "+intent"])).toEqual({ exitCode: 0, stdout: "", stderr: "", output: "undefined" });
    });

    it.each(["xxx", "RelativeColorimetric"])(`rejects unknown intents without replacing output (sync): %s`, async intent => {
        const result = await run(["-intent", intent]);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain(`unrecognized intent type '-intent' '${intent}'`);
        expect(result.output).toBe("KEEP");
    });

    it(`keeps an unset intent unknown (sync)`, async () => {
        const result = await run([]);
        expect(result.exitCode).toBe(0);
        expect(result.output).toBe("");
        expect(result.stderr).toContain("unknown image property '%[intent]'");
    });

}
