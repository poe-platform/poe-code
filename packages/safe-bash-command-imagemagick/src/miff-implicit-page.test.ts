import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const input = Buffer.concat([Buffer.from("P6\n7 5\n255\n"), Buffer.from(Array.from({ length: 105 }, (_, i) => (13 * i + 9) % 256))]);

    it.each([
        { options: [], page: "7x5+0+0", geometry: "7x5|7x5+0+0" },
        { options: ["-resize", "7x9!"], page: "7x9+0+0", geometry: "7x9|504x648+0+0" },
        { options: ["-wave", "2"], page: "7x9+0+0", geometry: "7x9|504x648+0+0" },
        { options: ["-resize", "7x9!", "-repage", "20x30+1+2"], page: "20x30+1+2", geometry: "7x9|20x30+1+2" },
        { options: ["-wave", "2", "-repage", "20x30+1+2"], page: "20x30+1+2", geometry: "7x9|20x30+1+2" },
        { options: ["-resize", "7x9!", "+repage"], page: undefined, geometry: "7x9|7x9+0+0" },
        { options: ["+repage", "-resize", "7x9!"], page: undefined, geometry: "7x9|7x9+0+0" },
    ])(`sync writes native MIFF page for $options`, async ({ options, page }) => {
        const files = new Map<string, Uint8Array>([["/in.ppm", input]]);

        const args = ["/in.ppm", ...options, "/out.miff"];
        const result = runConvertCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0 });
        const bytes = files.get("/out.miff")!;
        const header = new TextDecoder().decode(bytes.subarray(0, bytes.indexOf(26)));
        if (page === undefined) expect(header).not.toContain("page=");
        else expect(header).toContain(`page=${page}\n`);

    });
