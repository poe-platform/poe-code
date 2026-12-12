import { createHash } from "node:crypto";

import { expect, it, vi } from "vitest";
import type { RgbaImage } from "../ast.js";
import { encodeMiffFromStorage, encodeMiffImage } from "./miff.js";

// MIFF bytes independently decoded by ImageMagick 7.1.2-35 Q16-HDRI.
// Recorded here so unit tests need no native executable.
const nativeMiffHashes: Record<string, string> = {
    "side A": "0ab3a5189d6d2b8fc2b75a34539a7f17a485d41514b91fde48bbe3498a55ef52",
    "braces {nested} and \\slashes\\": "b13916eef4b55d30a21a4278e830d38d5eca5bb8369ea3fdd5ac8bfe19e566d9",
    "": "356fe63f65406ac78df2a41e1560fea5b1c439bcba42f55422edb58d02e8bc94",
};

it.each([
    { comment: "side A", label: "badge" },
    { comment: "braces {nested} and \\slashes\\", label: 'quotes " and \nlines\t雪' },
    { comment: "", label: "" }
])("preserves MIFF properties in buffered and stored frames: %j", async properties => {
    const frame: RgbaImage = { width: 1, height: 1, format: "miff", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false, data: Uint8Array.of(18, 52, 86, 255), properties };
    const other = { ...frame, properties: { comment: "second", label: "frame" } };
    const buffered = encodeMiffImage({ ...frame, miffPages: [frame, other] });
    const storage = { allocate: vi.fn(), write: vi.fn(), read: vi.fn(async () => frame.data) };
    const chunks: Uint8Array[] = [];
    for await (const chunk of encodeMiffFromStorage({ ...frame, position: 0, storedMiffPages: { length: 2, async at(index) { return { ...(index === 0 ? frame : other), position: 0 }; } } }, storage, new AbortController().signal)) chunks.push(chunk);
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(buffered));
    expect(new TextDecoder().decode(buffered)).toContain("comment={");

    expect(createHash("sha256").update(buffered).digest("hex")).toBe(nativeMiffHashes[properties.comment]);
});
