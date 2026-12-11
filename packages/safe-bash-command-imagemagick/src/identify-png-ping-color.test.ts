import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";
import fixtures from "./identify-png-ping-color-fixtures.json" with { type: "json" };

// WPT a785869af4629047f4ba3a2682c950f9cbb16d4c, css/CSS2/i18n/visuren/support/
// direction-unicode-bidi-012.png and native derivatives. ImageMagick 7.1.2-31 Q16-HDRI oracle.
// pdfium a84323421e94f484faca52dd9d027934eba42ab8:
// testing/resources/pixel/bug_1072440_expected_skia.pdf.0.png and posterize 4/2
// indexed derivatives. Opaque palette ping precision: ImageMagick 7.1.2-32.

for (const depthOnly of [false, true])
for (const { options, ping } of [
    { options: ["-ping"], ping: true },
    { options: ["+ping", "-ping"], ping: true },
    { options: [], ping: false },
    { options: ["+ping"], ping: false },
    { options: ["-ping", "+ping"], ping: false },
    { options: ["-ping", "-verbose"], ping: false }
])
it.each(fixtures)(`sync PNG statistics ${options}, depthOnly=${depthOnly}: $name`, async ({ base64, full, ping: metadata }) => {
    const bytes = new Uint8Array(Buffer.from(base64, "base64")), original = bytes.slice();
    const path = "/input.png", files = new Map([[path, bytes]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, path, bytes);
    const args = ["identify", ...options, "-format", depthOnly ? "%[bit-depth]" : "%k|%[k]|%[colors]|%[mean]|%[min]|%[max]|%[type]|%[bit-depth]|%[opaque]|%[gamma]|%z", path];

    const result = runMagickCliSync(args, files);
    const expected = ping ? metadata : full;
    expect(result).toEqual({ exitCode: 0, stderr: "", stdout:
        depthOnly ? expected.split("|")[7] : expected });
    expect(files.get(path)).toEqual(original);
    expect(await readFuseFile(filesystem, path)).toEqual(original);
});
