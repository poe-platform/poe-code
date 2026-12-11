import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

    for (const prefix of [[], ["--"]]) {
        it(`preserves preceding effects when the final output is missing (sync, prefix=${prefix.join(" ")})`, async () => {
            const input = await sharp(Uint8Array.from([255, 0, 0, 255, 0, 255, 0, 255]), { raw: { width: 2, height: 1, channels: 4 } }).png().toBuffer();
            for (const effects of [[], ["-write", "/copy.png"], ["-print", "QA prior output\\n"], ["-write", "/copy.png", "-print", "QA prior output\\n"]]) {
                for (const tail of [["-strip"], ["-exit"], ["null:"], ["-strip", "null:"], ["-resize", "50%"], ["-print", "-exit"], ["-set", "comment", "-exit"], ["--", "-exit"]]) {
                    const sentinel = new TextEncoder().encode("preserve existing output");
                    const files = new Map<string, Uint8Array>([["/input.png", input], ["50%", sentinel]]);

                    const args = [...prefix, "/input.png", ...effects, ...tail];

                    const result = runMagickCliSync(args, files);
                    const read = async (path: string) => files.get(path);
                    const succeeds = tail.at(-1) === "null:" || tail.length === 1 && tail[0] === "-exit";
                    expect(result.exitCode).toBe(succeeds ? 0 : tail.length > 1 ? 11 : 1);
                    expect(result.stdout).toBe(effects.includes("-print") ? "QA prior output\n" : "");
                    if (!succeeds) expect(result.stderr).toContain(tail.length === 1 ? "missing output filename '-strip'" : `missing argument '${tail[0]}'`);
                    if (effects.includes("-write")) expect(decodeImage((await read("/copy.png"))!).data).toEqual(decodeImage(input).data);
                    expect(await read("/input.png")).toEqual(input);
                    expect(await read("50%")).toEqual(sentinel);
                    const expected = ["50%", "input.png", ...(effects.includes("-write") ? ["copy.png"] : [])].sort();
                    expect([...files.keys()].map(path => path.startsWith("/") ? path.slice(1) : path).sort()).toEqual(expected);
                }
            }
        });
    }
