import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const original = "d02030302050e07030903060c01060e0112233508080804080a080b090102080";
// Reference bytes: ImageMagick 7.1.2-35 Q16-HDRI.

it.each([
    { alpha: "deactivate", blur: ["-rotational-blur", "60"], after: "extract", expected: "303030ff707070ff606060ffe0e0e0ff505050ff404040ffb0b0b0ff808080ff" },
    { alpha: "deactivate", blur: ["-rotational-blur", "60"], after: "activate", expected: "842131302050e07030903060b71054e0362232508080804080a080b0a4103a80" },
    { alpha: "deactivate", blur: ["-rotational-blur", "60"], after: "on", expected: "842131ff2050e0ff309030ffb71054ff362232ff808080ff80a080ffa4103aff" },
    { alpha: "deactivate", blur: ["-motion-blur", "2x1+35"], after: "activate", expected: "a25e5e30546fa67060502860b2104de04352555082877640866d5eb090102080" },
    { alpha: "deactivate", blur: ["-motion-blur", "2x1+35"], after: "extract", expected: "303030ff707070ff606060ffe0e0e0ff505050ff404040ffb0b0b0ff808080ff" },
    { alpha: "deactivate", blur: ["-motion-blur", "2x1+35"], after: "on", expected: "a25e5eff546fa6ff605028ffb2104dff435255ff828776ff866d5eff901020ff" },
    { alpha: "deactivate", blur: [], after: "extract", expected: "303030ff707070ff606060ffe0e0e0ff505050ff404040ffb0b0b0ff808080ff" },
    { alpha: "deactivate", blur: [], after: "activate", expected: original },
    { alpha: "off", blur: ["-rotational-blur", "60"], after: "activate", expected: "992131002050e00030903000b2104e00482132008080800080a080009e103200" },
    { alpha: "opaque", blur: ["-rotational-blur", "60"], after: "activate", expected: "992131ff2050e0ff309030ffb2104eff482132ff808080ff80a080ff9e1032ff" },
    { alpha: "off", blur: ["-rotational-blur", "0"], after: "activate", expected: "d02030002050e00030903000c0106000112233008080800080a0800090102000" },
    { alpha: "off", blur: [], after: "activate", expected: "d02030002050e00030903000c0106000112233008080800080a0800090102000" }
])(`preserves inactive alpha ($alpha) with $blur / $after via sync`, async ({ alpha, blur, after, expected }) => {
    const input = Buffer.concat([
        Buffer.from("P7\nWIDTH 4\nHEIGHT 2\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
        Buffer.from("d02030302050e07030903060c01060e0112233508080804080a080b090102080", "hex")
    ]);
    const files = new Map([["/in.pam", input], ["/out", Buffer.from("KEEP")]]);

    const argv = ["/in.pam", "-alpha", alpha, ...blur, "-alpha", after, "-depth", "8", "rgba:/out"];

    const stderr = "";
    const result = runConvertCliSync(argv, files);
    expect(result.exitCode, stderr).toBe(0);
    expect(Buffer.from(files.get("/out")!).toString("hex")).toBe(expected);
});
