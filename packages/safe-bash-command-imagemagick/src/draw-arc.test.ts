import { expect, it } from "vitest";
import { runConvertCli } from "./index.js";

it.each([
    { arc: "10,10 90,70 0,270", ellipse: "50,40 40,30 0,270", fill: "yellow", stroke: "black", width: "1", pixel: [255, 255, 0, 255] },
    { arc: "20,20 80,60 45,180", ellipse: "50,40 30,20 45,180", fill: "none", stroke: "blue", width: "3", pixel: [255, 255, 255, 255] },
])("renders a filled or stroked arc: $arc", async ({ arc, ellipse, fill, stroke, width, pixel }) => {
    const files = new Map<string, Uint8Array>();
    for (const [name, primitive] of [["arc", arc], ["ellipse", ellipse]]) {
        const result = await runConvertCli(["-size", "100x80", "xc:white", "-fill", fill, "-stroke", stroke, "-strokewidth", width,
            "-draw", `${name} ${primitive}`, "-depth", "8", `${name}.rgba`], files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    }
    const pixels = files.get("arc.rgba")!;
    expect(pixels.length).toBe(100 * 80 * 4);
    expect(pixels).toEqual(files.get("ellipse.rgba"));
    for (const [x, y] of [[30, 25], [50, 40], [75, 60]] as const) {
        expect([...pixels.slice((y * 100 + x) * 4, (y * 100 + x + 1) * 4)]).toEqual(pixel);
    }
    expect(pixels.some((channel, index) => index % 4 !== 3 && channel !== 255)).toBe(true);
});
