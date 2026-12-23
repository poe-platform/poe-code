import { expect, it, vi } from "vitest";
import type { RgbaImage } from "../ast.js";
import { encodeMiffFromStorage, encodeMiffImage } from "./miff.js";

const image: RgbaImage = {
    width: 2, height: 1, format: "png", space: "srgb", channels: 4,
    depth: "uchar", density: 72, hasAlpha: true,
    data: Uint8Array.of(17, 34, 51, 0, 68, 85, 102, 127)
};
const defaults = { "red-primary": [0.64, 0.33], "green-primary": [0.3, 0.6], "blue-primary": [0.15, 0.06], "white-point": [0.3127, 0.329] };

// ImageMagick 7.1.2-35 coders/miff.c gates the entire block on white_point.x.
it.each<{
    name: string;
    space?: RgbaImage["space"];
    chromaticity?: RgbaImage["chromaticity"];
    omitted?: boolean;
}>([
    { name: "default sRGB" },
    { name: "custom white point", chromaticity: { "white-point": [0.3457, 0.3585] } },
    { name: "reset white point", chromaticity: { "white-point": [0, 0] }, omitted: true },
    { name: "zero white x", chromaticity: { "white-point": [0, 0.3585] }, omitted: true },
    { name: "zero white y", chromaticity: { "white-point": [0.3457, 0] } },
    { name: "reset red primary", chromaticity: { "red-primary": [0, 0] } },
    { name: "untagged Gray", space: "b-w", omitted: true },
    { name: "untagged Gray16", space: "grey16", omitted: true },
    { name: "custom Gray white point", space: "b-w", chromaticity: { "white-point": [0.3457, 0.3585] } }
])("writes eligible MIFF chromaticity without changing pixels: $name", ({ space, chromaticity, omitted }) => {
    const frame = { ...image, space: space ?? image.space, chromaticity };
    const output = encodeMiffImage(frame);
    const end = output.indexOf(26);
    const header = new TextDecoder().decode(output.subarray(0, end));
    for (const [key, pair] of Object.entries({ ...defaults, ...chromaticity })) {
        if (omitted) expect(header).not.toContain(`${key}=`);
        else expect(header).toContain(`${key}=${pair.join(",")}\n`);
    }
    expect(output.subarray(end + 1)).toEqual(space ? Uint8Array.of(17, 0, 68, 127) : image.data);
    expect(frame.chromaticity).toEqual(chromaticity);
});

it("omits reset chromaticity in retained MIFF output without changing pixels", async () => {
    const frame = { ...image, position: 0, chromaticity: { "white-point": [0, 0] as const } };
    const storage = { allocate: vi.fn(), write: vi.fn(), read: vi.fn(async (position: number, length: number) => image.data.subarray(position, position + length)) };
    const chunks: Uint8Array[] = [];
    for await (const chunk of encodeMiffFromStorage(frame, storage, new AbortController().signal)) chunks.push(chunk);
    const header = new TextDecoder().decode(chunks[0]);
    for (const key of Object.keys(defaults)) expect(header).not.toContain(`${key}=`);
    expect(Buffer.concat(chunks.slice(1))).toEqual(Buffer.from(image.data));
    expect(frame.chromaticity["white-point"]).toEqual([0, 0]);
});
