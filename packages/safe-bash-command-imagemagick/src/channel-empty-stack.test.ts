import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI status and destination bytes.

    it.each([
        { args: ["-channel", "R", "xc:red"], option: "-channel", hex: "4b454550" },
        { args: ["+channel", "xc:red"], option: "+channel", hex: "4b454550" },
        { args: ["xc:red", "xc:blue", "-delete", "0--1", "-channel", "B", "xc:green"], option: "-channel", hex: "4b454550" },
        { args: ["xc:red", "-delete", "0", "+channel", "xc:green"], option: "+channel", hex: "4b454550" },
        { args: ["xc:red", "-channel", "R"], option: "", hex: "ff0000" },
        { args: ["xc:red", "-channel", "R", "+channel"], option: "", hex: "ff0000" },
    ])(`sync: requires a current image for $args`, async ({ args, option, hex }) => {
        const keep = new TextEncoder().encode("KEEP");
        const files = new Map([["/dest", keep]]);

        const argv = [...args, "-depth", "8", "rgb:/dest"];
        let stderr = "";
        const result = runMagickCliSync(argv, files);
        stderr = typeof result.stderr === "string" ? result.stderr : stderr;
        const output = files.get("/dest")!;
        expect(result.exitCode, stderr).toBe(option ? 1 : 0);
        expect(Buffer.from(output).toString("hex")).toBe(hex);
        if (option) expect(stderr).toContain(`no images found for operation '${option}'`);
        else expect(stderr).toBe("");
    });
