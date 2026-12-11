import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const input = Uint8Array.from([
    ...new TextEncoder().encode("P6\n6 4\n255\n"),
    ...Array.from({ length: 72 }, (_, index) => index),
]);

const operation = "-posterize";

for (const grouped of [false, true])
it.each([
    { geometry: "6", levels: [6, 6] },
    { geometry: "%[fx:n+4]", levels: [6, 6] },
    { geometry: "%[fx:u[1].w]", levels: [6, 6] },
    { geometry: "%[fx:t+5]", levels: [5, 6] },
])(`sync, ${operation}, grouped=${grouped}: evaluates $geometry against the current image list`, async ({ geometry, levels }) => {
    const files = new Map([["/in.ppm", input]]);

    const argv = [
        ...(grouped ? ["-size", "1x1", "xc:red", "("] : []),
        "/in.ppm", grouped ? "/in.ppm" : "+clone", operation, geometry,
        ...(grouped ? [")", "-delete", "0"] : []),
        "-depth", "8", "rgb:/pixels",
    ];

    const result = runMagickCliSync(argv, files);
    expect({ ...result }).toMatchObject({ exitCode: 0, stderr: "" });
    const pixels = files.get("/pixels")!;
    expect(pixels).toHaveLength(144);
    if (levels.every(level => level === 6)) {
        // ImageMagick 7.1.2-35 Q16-HDRI, including the literal 6 control.
        expect(createHash("sha256").update(pixels).digest("hex")).toBe("f4ec45f4dc3a66bdc0b5911cacfa6b795195a78a23e778b0f563d880f2aec4d9");
    }
    const controls = levels.flatMap(level => {
        const control = new Map([["/in.ppm", input]]);
        expect(runMagickCliSync([
            "/in.ppm", operation, `${level}`, "-depth", "8", "rgb:/pixels",
        ], control).exitCode).toBe(0);
        return Array.from(control.get("/pixels")!);
    });
    expect(pixels).toEqual(Uint8Array.from(controls));
});
