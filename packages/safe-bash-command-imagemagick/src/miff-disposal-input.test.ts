import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Uncompressed MIFF for the native 4x2 RGBA disposal repro. Native ImageMagick
// reports Previous for dispose=Previous and Undefined when the field is absent.
function frame(dispose?: string) {
    const header = `id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=True\ncolumns=4 rows=2 depth=8\ncolorspace=sRGB compression=None\n${dispose === undefined ? "" : `dispose=${dispose}\n`}\f\n:\x1a`;
    const row = [0x12, 0x34, 0xab, 0xcd, 0xff, 0, 0x80, 0xff, 0x12, 0x34, 0xab, 0xcd, 0x55, 0x66, 0, 0x80];
    return new Uint8Array([...new TextEncoder().encode(header), ...row, ...row]);
}

    it.each([
        { inputs: ["previous.miff"], expected: "Previous" },
        { inputs: ["plain.miff"], expected: "Undefined" },
        { inputs: ["undefined.miff"], expected: "Undefined" },
        { inputs: ["none.miff"], expected: "None" },
        { inputs: ["background.miff"], expected: "Background" },
        { inputs: ["sequence.miff"], expected: "PreviousUndefinedBackgroundNone" },
        { inputs: ["sequence.miff[2]"], expected: "Background" },
        { inputs: ["previous.miff", "plain.miff"], expected: "PreviousUndefined" },
        { inputs: ["-dispose", "None", "previous.miff"], expected: "None" },
        { inputs: ["previous.miff", "-set", "dispose", "Background"], expected: "Background" }
    ])(`reads MIFF frame disposal (sync): $inputs`, async ({ inputs, expected }) => {
        const files = new Map([
            ["previous.miff", frame("Previous")], ["plain.miff", frame()],
            ["undefined.miff", frame("Undefined")], ["none.miff", frame("None")],
            ["background.miff", frame("Background")],
            ["sequence.miff", new Uint8Array([...frame("Previous"), ...frame(), ...frame("Background"), ...frame("None")])]
        ]);

        const args = [...inputs, "-format", "%D", "info:"];

        const result = runMagickCliSync(args, files);
        expect({ ...result }).toMatchObject({ exitCode: 0, stdout: expected, stderr: "" });
    });
