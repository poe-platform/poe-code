import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, RGB8 for the three-pixel input below.
const elevation30 = "1f1f1f3f3f3f9d9d9d", elevation60 = "969696b0b0b0ececec";

    it.each([
        { angle: "30x30", expected: elevation30 + elevation30 },
        { angle: "30x60", expected: elevation60 + elevation60 },
        { angle: "30x%[fx:30*n]", expected: elevation60 + elevation60 },
        { angle: "30x%[fx:30*(t+1)]", expected: elevation30 + elevation60 },
        { angle: "30x%[fx:20*u[1].w]", expected: elevation60 + elevation60 },
        { angle: "30x%[fx:20*w]", expected: elevation60 + elevation60 },
    ])(`sync: shades the full image list with $angle`, async ({ angle, expected }) => {

        const files = new Map<string, Uint8Array>();
        const argv = ["xc:#304050", "xc:#789890", "xc:#987038", "+append", "-duplicate", "1",
            "-shade", angle, "-depth", "8", "rgb:/out.rgb"];

        const result = runMagickCliSync(argv, files);
        expect({ ...result }).toMatchObject({ exitCode: 0, stderr: "" });
        const bytes = files.get("/out.rgb")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
