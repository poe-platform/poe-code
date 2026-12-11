import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, one thread and seed 42; complete RGB rasters.
const input = Buffer.concat([
    Buffer.from("P6\n5 3\n255\n"),
    Buffer.from(Array.from({ length: 15 }, (_, i) => [i * 17, (i * 47) % 256, 200 - i * 7]).flat())
]);
const cases = [
    { radius: "1:", hex: "0000c81336c0aa77824152ada18d86a15a8691178c5489a6c49c77ab9e8290a68daad6826e3b9be3956b868d91" },
    { radius: "1:1", hex: "0000c81336c0aa77824152ada18d86a15a8691178c5489a6c49c77ab9e8290a68daad6826e3b9be3956b868d91" },
    { radius: "2:", hex: "0000c8153abfec8e674a2ba9df6d6cbc067bae158040b2ade0956cb6997d7f8594aad6822f7cb5dc976e418aad" },
    { radius: "2:1", hex: "0000c8153abfec8e674a2ba9df6d6cbc067bae158040b2ade0956cb6997d7f8594aad6822f7cb5dc976e418aad" }
];

    it.each(cases)(`sync: matches native spread radius $radius`, async ({ radius, hex }) => {

        const files = new Map([["/in.ppm", input]]);
        const args = ["-limit", "thread", "1", "-seed", "42", "/in.ppm", "-spread", radius, "-depth", "8", "rgb:-"];
        const stdout: Uint8Array[] = [];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(stdout);
        expect(Buffer.from(bytes).toString("hex")).toBe(hex);
    });
