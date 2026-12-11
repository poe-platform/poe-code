import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, complete RGB8 output for the inline Gray fixture.

    it.each(["R", "G", "B", "A", "default", "control"])(`matches native Gray local contrast with %s selection via sync`, async channel => {

        const files = new Map<string, Uint8Array>();
        const argv = ["xc:#385060", "xc:#b09070", "xc:#807090", "+append", "-colorspace", "Gray", "-virtual-pixel", "edge",
            ...(["default", "control"].includes(channel) ? [] : ["-channel", channel]),
            ...(channel === "control" ? [] : ["-local-contrast", "100x60"]), "+channel", "-depth", "8", "rgb:/out.raw"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("/out.raw")!;
        expect(Buffer.from(output).toString("hex")).toBe(channel === "control" ? "4c4c4c949494767676" : "7a7a7aeeeeeebcbcbc");
    });
