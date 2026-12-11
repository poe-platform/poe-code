import { expect, it } from "vitest";

import { runIdentifyCliSync } from "./index.js";

it.each([
    // PNG pHYs fixtures checked with native identify: meters and unknown units.
    { path: "/tag.png", bytes: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAC4jAAAXEgGVQubbAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64"), units: "PixelsPerCentimeter" },
    { path: "/unknown.png", bytes: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAAEAAAAAgA0xQamAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64"), units: "Undefined" },
    { path: "/tile.ppm", bytes: Buffer.concat([Buffer.from("P6\n1 1\n255\n"), Buffer.from([255, 0, 0])]), units: "Undefined" }
])(`identify expands resolution units (sync): $path`, async ({ path, bytes, units }) => {
    const files = new Map([[path, bytes]]);

    const args = ["-format", "%U|%[units]|%%U", path];

    const result = runIdentifyCliSync(args, files);
    expect(result).toEqual({ exitCode: 0, stdout: `${units}|${units}|%U`, stderr: "" });
});
