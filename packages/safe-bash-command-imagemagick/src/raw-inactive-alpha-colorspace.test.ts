import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Exact output from ImageMagick 7.1.2-35 Q16-HDRI.

it.each([
    { space: "HSL", alpha: ["off"], after: [], depth: "8", coder: "rgba", expected: "1061a0ff" },
    { space: "Lab", alpha: ["off"], after: [], depth: "8", coder: "rgba", expected: "17609fff" },
    { space: "HSL", alpha: ["disassociate"], after: [], depth: "8", coder: "rgba", expected: "ff5f5fff" },
    { space: "Lab", alpha: ["disassociate"], after: [], depth: "8", coder: "rgba", expected: "ff0093ff" },
    { space: "HSL", alpha: ["off"], after: [], depth: "16", coder: "rgba", expected: "10106060a0a0ffff" },
    { space: "HSL", alpha: ["off"], after: [], depth: "8", coder: "rgb", expected: "1061a0" },
    { space: "HSL", alpha: ["on"], after: [], depth: "8", coder: "rgba", expected: "1061a080" },
    { space: "HSL", alpha: ["off", "on"], after: [], depth: "8", coder: "rgba", expected: "1061a0ff" },
    { space: "sRGB", alpha: ["off"], after: [], depth: "8", coder: "rgba", expected: "1060a0ff" },
    { space: "HSL", alpha: ["off"], after: ["-colorspace", "sRGB"], depth: "8", coder: "rgba", expected: "1060a0ff" },
])(`sync: $space $alpha $after $coder depth=$depth`, async ({ space, alpha, after, depth, coder, expected }) => {
    const files = new Map<string, Uint8Array>();

    const argv = ["xc:#1060A080", "-colorspace", space, ...alpha.flatMap(value => ["-alpha", value]),
        ...after, "-depth", depth, "-endian", "MSB", `${coder}:-`];
    const stdout: Uint8Array[] = [];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(stdout);
    expect(Buffer.from(bytes).toString("hex")).toBe(expected);
});

for (const space of ["HSL", "Lab"])
for (const depth of [8, 16])
it.each(["off", "disassociate"])(`sync: ${space} depth=${depth} %s exports opaque alpha without changing retained samples`, async alpha => {
    const files = new Map<string, Uint8Array>();

    const argv = ["xc:#1060A080", "-colorspace", space, "-alpha", alpha, "-depth", String(depth), "-endian", "MSB",
        "-write", "rgb:/rgb", "-write", "rgba:/opaque", "-alpha", "activate", "rgba:/active"];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
    const outputs: Buffer[] = [];
    for (const path of ["/rgb", "/opaque", "/active"]) {
        outputs.push(Buffer.from(files.get(path)!));
    }
    const [rgb, opaque, active] = outputs;
    expect(opaque!.toString("hex")).toBe(rgb!.toString("hex") + "ff".repeat(depth / 8));
    expect(active!.toString("hex")).toBe(rgb!.toString("hex") + (alpha === "off" ? "00" : "80").repeat(depth / 8));
});
