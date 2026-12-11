import { expect, it } from "vitest";

import { isCompareNativeOracle } from "../testing/compare-native-oracle.js";

const version = "Version: ImageMagick 7.1.2-35 Q16-HDRI x86_64 https://imagemagick.org\nCopyright: ImageMagick Studio LLC\n";

it("accepts the documented Linux Q16-HDRI compare oracle", () => {
    expect(isCompareNativeOracle("linux", 0, version)).toBe(true);
});

it.each([
    ["darwin", 0, version],
    ["win32", 0, version],
    ["linux", 0, version.replace("7.1.2-35", "7.1.2-32")],
    ["linux", 0, version.replace("7.1.2-35", "7.1.2-350")],
    ["linux", 0, version.replace("Q16-HDRI", "Q16")],
    ["linux", 0, version.replace("Q16-HDRI", "Q8-HDRI")],
    ["linux", 1, version],
    ["linux", null, ""],
    ["linux", 0, ""],
] as const)("rejects unsupported compare oracle %s / %s / %s", (platform, status, stdout) => {
    expect(isCompareNativeOracle(platform, status, stdout)).toBe(false);
});
