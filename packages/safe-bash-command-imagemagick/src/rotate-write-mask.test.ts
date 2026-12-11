import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const input = Buffer.concat([Buffer.from("P6\n4 3\n255\n"), Buffer.from(Array.from({ length: 36 }, (_, i) => i * 7))]);
const mask = Buffer.concat([Buffer.from("P5\n4 3\n255\n"), Buffer.from("00ff00000000000000000000", "hex")]);
// Native ImageMagick 7.1.2-35 Q16-HDRI RGB8 outputs.
const cases = [
    { angle: "90", negate: true, hex: "57afb6ab5b62ff070e42c4cb967077151c232dd9e081858cd5313818eef56c9aa1c0464d" },
    { angle: "180", negate: true, hex: "18eef52dd9e042c4cb57afb66c9aa181858c967077ab5b62c0464dd53138151c23ff070e" },
    { angle: "270", negate: true, hex: "c0464d6c9aa118eef5d5313881858c2dd9e0151c2396707742c4cbff070eab5b6257afb6" },
    { angle: "90", hex: "a8afb6545b6200070ebdc4cb697077151c23d2d9e07e858c2a3138e7eef5939aa13f464d" },
    { angle: "180", hex: "e7eef5d2d9e0bdc4cba8afb6939aa17e858c697077545b623f464d2a3138151c2300070e" },
    { angle: "270", hex: "3f464d939aa1e7eef52a31387e858cd2d9e0151c23697077bdc4cb00070e545b62a8afb6" },
    { angle: "90", negate: true, unmasked: true, hex: "57afb6ab5b62ff070e42c4cb967077ea1c232dd9e081858cd5313818eef56c9aa1c0464d" },
    { roll: "+2-1", negate: true, hex: "81858cea1c23ab5b629670772dd9e018eef557afb642c4cbd53138c0464dff070e151c23" },
];

    it.each(cases)(`sync: transforms write mask ($angle, $roll, negate=$negate, unmasked=$unmasked)`, async ({ angle, roll, negate, unmasked, hex }) => {
        const files = new Map([["/in.ppm", input], ["/mask.pgm", mask], ["/out", Buffer.from("KEEP")]]);

        const args = ["/in.ppm", ...(unmasked ? [] : ["-write-mask", "/mask.pgm"]),
            ...(roll ? ["-roll", roll] : ["-rotate", angle!]),
            ...(negate ? ["-channel", "R", "-negate", "+channel"] : []),
            "+write-mask", "-depth", "8", "rgb:/out"];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        expect(result, stderr).toMatchObject({ exitCode: 0 });
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("");
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(hex);
    });
