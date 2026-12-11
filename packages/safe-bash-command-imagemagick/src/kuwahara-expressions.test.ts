import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    it.each([
        ["%[fx:w/4]x1", "2x1"],
        ["%[fx:w/4]x%[fx:h/8]", "2x1"],
    ])(`expands Kuwahara %s before filtering via sync`, async (expression, literal) => {
        const input = new Uint8Array(await readFile(new URL("./fixtures/kuwahara-expression-input.png", import.meta.url)));
        const files = new Map([["/input.png", input]]);

        for (const [value, path] of [[literal, "/literal.png"], [expression, "/expression.png"]]) {
            const args = ["/input.png", "-kuwahara", value!, `PNG32:${path}`];

            const result = runConvertCliSync(args, files);
            expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        }
        const literalImage = decodeImage(files.get("/literal.png")!);
        const expressionImage = decodeImage(files.get("/expression.png")!);
        expect([expressionImage.width, expressionImage.height]).toEqual([8, 8]);
        expect(expressionImage.data).toEqual(literalImage.data);
    });
