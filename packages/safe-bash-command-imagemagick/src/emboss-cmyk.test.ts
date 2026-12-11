import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, depth 8 raw output.
const cases = [
    { name: "unchanged black", operations: ["-colorspace", "CMYK", "-channel", "K", "-separate", "+channel"], format: "gray", expected: "9f7f6f" },
    { name: "embossed black", operations: ["-colorspace", "CMYK", "-channel", "K", "-emboss", "1x1", "-separate", "+channel"], format: "gray", expected: "ffaa55" },
    { name: "unchanged conversion", operations: ["-colorspace", "CMYK", "+channel", "-colorspace", "sRGB"], format: "rgba", expected: "305060ff507080ff908050ff" },
    { name: "black conversion", operations: ["-colorspace", "CMYK", "-channel", "K", "-emboss", "1x1", "+channel", "-colorspace", "sRGB"], format: "rgba", expected: "000000ff354a55ffaa975eff" },
    { name: "default inks", operations: ["-colorspace", "CMYK", "-emboss", "1x1", "+channel", "-colorspace", "sRGB"], format: "rgba", expected: "000000ff000000ff000000ff" },
    { name: "sRGB control", operations: ["-colorspace", "sRGB", "-emboss", "1x1", "+channel", "-colorspace", "sRGB"], format: "rgba", expected: "005555ff55aaffffffaa00ff" },
    ...[
        ["C", "305060ff007080ff908050ff"],
        ["M", "300060ff505580ff903050ff"],
        ["Y", "305060ff507080ff908000ff"],
        ["CMYK", "000000ff003955ffaa3900ff"],
        ["A", "305060ff507080ff908050ff"],
    ].map(([channel, expected]) => ({
        name: `${channel} selection`, operations: ["-colorspace", "CMYK", "-channel", channel!, "-emboss", "1x1", "+channel", "-colorspace", "sRGB"], format: "rgba", expected,
    })),
];

it.each(cases)(`matches native $name (sync)`, async ({ operations, format, expected }) => {

    const files = new Map<string, Uint8Array>();
    const args = ["xc:#305060", "xc:#507080", "xc:#908050", "+append", ...operations, "-depth", "8", `${format}:/out.raw`];
    const result = runMagickCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0 });
    const output = files.get("/out.raw")!;
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
