import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Complete gray8 rasters from ImageMagick 7.1.2-35 Q16-HDRI, also used
// for equivalent EXIF orientations and inverse-transform round trips.
const rolled = "ffff0000ff00000000000000000000ffff0000ff";
const mirrored = "ff0000ffff00000000000000000000ff0000ffff";
const clockwise = "ff0000ffff0000ff0000000000000000ff0000ff";
const counterclockwise = "ff0000ff0000000000000000ff0000ffff0000ff";
const cases: { operations: string[]; gray: string; roll?: boolean }[] = [
    { operations: [], gray: rolled },
    { operations: ["-flip"], gray: rolled },
    { operations: ["-flop"], gray: mirrored },
    { operations: ["-rotate", "90"], gray: clockwise },
    { operations: ["-rotate", "180"], gray: mirrored },
    { operations: ["-rotate", "270"], gray: counterclockwise },
    { operations: ["-rotate", "-90"], gray: counterclockwise },
    { operations: ["-transpose"], gray: clockwise },
    { operations: ["-transverse"], gray: counterclockwise },
    { operations: ["-flop", "-flop"], gray: rolled },
    { operations: ["-rotate", "90", "-rotate", "270"], gray: rolled },
    ...([
        ["TopLeft", rolled], ["TopRight", mirrored], ["BottomRight", mirrored], ["BottomLeft", rolled],
        ["LeftTop", clockwise], ["RightTop", clockwise], ["RightBottom", counterclockwise], ["LeftBottom", counterclockwise],
    ] as const).map(([orientation, gray]) => ({ operations: ["-orient", orientation, "-auto-orient"], gray })),
    { operations: ["-flop"], roll: false, gray: "000000000000ffffff0000ffffff000000000000" },
];

    it.each(cases)(`keeps all wrapped region pixels through $operations (sync)`, async ({ operations, gray, roll }) => {
        const files = new Map<string, Uint8Array>();

        const args = ["-size", "5x4", "xc:black", "-region", "3x2+1+1",
            ...(roll === false ? [] : ["-roll", "+3+2"]), ...operations, "-negate", "+region", "-depth", "8", "gray:/output.gray"];

        const result = runConvertCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0 });
        expect(result.stderr).toBe("");
        const output = files.get("/output.gray")!;
        expect(Buffer.from(output).toString("hex")).toBe(gray);
    });
