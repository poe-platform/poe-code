import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

    it.each([
        { inputs: ["-dispose", "pReViOuS", "xc:red", "xc:blue"], expected: "Previous|pReViOuS|pReViOuS;Previous|pReViOuS|pReViOuS;" },
        { inputs: ["-dispose", "2", "xc:red", "xc:blue"], expected: "Background|2|2;Background|2|2;" },
        { inputs: ["-dispose", "Previous", "xc:red", "-dispose", "None", "xc:blue"], expected: "Previous|None|None;None|None|None;" },
        { inputs: ["-dispose", "Previous", "xc:red", "+dispose", "xc:blue"], expected: "Previous|undefined|undefined;Undefined|undefined|undefined;" },
        { inputs: ["xc:red", "xc:blue", "-dispose", "Previous"], expected: "Undefined|Previous|Previous;Undefined|Previous|Previous;" },
        { inputs: ["xc:red", "xc:blue", "-set", "dispose", "Previous"], expected: "Previous||;Previous||;" },
        { inputs: ["xc:red", "xc:blue"], expected: "Undefined||;Undefined||;" }
    ])(`sync: active disposal option for $inputs`, async ({ inputs, expected }) => {
        const args = [...inputs, "-format", "%D|%[dispose]|%[option:dispose];", "info:-"];

        const result = runMagickCliSync(args, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe(expected);
    });

    it(`sync: preserves per-frame GIF disposal`, async () => {
        const files = new Map<string, Uint8Array>();

        const args = ["-dispose", "Previous", "xc:red", "-dispose", "None", "xc:blue", "/out.gif"];
        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("/out.gif")!;
        expect([0, 1].map(page => decodeImage(output, { page, coalesce: false }).disposal)).toEqual([3, 1]);
    });
