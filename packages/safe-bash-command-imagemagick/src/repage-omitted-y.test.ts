import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI PNGs with page 10x9+3+2 and 10x9-2-1.
const inputs = [
    { x: 3, y: 2, png: "iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAAGYktHRAD/AP8A/6C9p5MAAAAldEVYdGRhdGU6Y3JlYXRlADIwMjYtMTEtMDdUMTg6NDU6NDMrMDA6MDAVT+GjAAAAJXRFWHRkYXRlOm1vZGlmeQAyMDI2LTExLTA3VDE4OjQ1OjQzKzAwOjAwZBJZHwAAACh0RVh0ZGF0ZTp0aW1lc3RhbXAAMjAyNi0xMS0wN1QxODo0NTo0MyswMDowMDMHeMAAAAAQY2FOdgAAAAoAAAAJAAAAAwAAAAJsZOwtAAAAGklEQVQI12NkYOcThQGWkJAQOIdxxfptcA4AWb0FXC5SJiUAAAAASUVORK5CYII=" },
    { x: -2, y: -1, png: "iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAAGYktHRAD/AP8A/6C9p5MAAAAldEVYdGRhdGU6Y3JlYXRlADIwMjYtMTEtMDdUMTg6NDU6NDMrMDA6MDAVT+GjAAAAJXRFWHRkYXRlOm1vZGlmeQAyMDI2LTExLTA3VDE4OjQ1OjQzKzAwOjAwZBJZHwAAACh0RVh0ZGF0ZTp0aW1lc3RhbXAAMjAyNi0xMS0wN1QxODo0NTo0MyswMDowMDMHeMAAAAAQY2FOdgAAAAoAAAAJ/////v////+8zN4UAAAAGklEQVQI12NkYOcThQGWkJAQOIdxxfptcA4AWb0FXC5SJiUAAAAASUVORK5CYII=" },
];

    for (const fixture of inputs) {
        it.each([
            { geometry: "+1", x: 1, y: fixture.y },
            { geometry: "-1", x: -1, y: fixture.y },
            { geometry: "+1+0", x: 1, y: 0 },
            { geometry: "+1+2", x: 1, y: 2 },
            { geometry: "+1!", x: fixture.x + 1, y: fixture.y },
            { geometry: "+1+2!", x: fixture.x + 1, y: fixture.y + 2 },
        ])(`sync: repages Y=${fixture.y} with $geometry`, async ({ geometry, x, y }) => {
            const input = Buffer.from(fixture.png, "base64"), original = decodeImage(input);
            const files = new Map([["/input.png", input]]);

            const argv = ["/input.png", "-repage", geometry, "/out.png"];
            const stderr = "";

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
            const output = decodeImage(files.get("/out.png")!);
            expect(output.virtualCanvas).toEqual({ width: 10, height: 9, x, y });
            expect([output.width, output.height]).toEqual([4, 3]);
            expect(output.data).toEqual(original.data);
        });
    }
