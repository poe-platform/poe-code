import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// Opaque 7x5 PNG; native ImageMagick preserves every RGBA byte through these round trips.
const input = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAcAAAAFCAIAAAAG+GGPAAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAAGYktHRAD/AP8A/6C9p5MAAAAJcEhZcwAAEnQAAA3XAUw2FB8AAAASdEVYdGNvbW1lbnQAZ3JpZCBwcm9vZjVd8xcAAAAldEVYdGRhdGU6Y3JlYXRlADIwMjYtMTEtMDdUMjI6MzM6MTUrMDA6MDBcZPzEAAAAJXRFWHRkYXRlOm1vZGlmeQAyMDI2LTExLTA3VDIyOjMzOjE1KzAwOjAwLTlEeAAAACh0RVh0ZGF0ZTp0aW1lc3RhbXAAMjAyNi0xMS0wN1QyMjozMzoxNSswMDowMHosZacAAAAQY2FOdgAAAA4AAAAKAAAAAgAAAAPfN6NYAAAAJklEQVQI12NklecX1xdGQ4zLMqZgEXXfKIlF9MWveVhEO52VMUUBkxwQyZFY9/UAAAAASUVORK5CYII=", "base64"));

    for (const space of ["HSL", "RGB"]) {
        it.each(["7x5", "9x7"])(`sync: retains ${space} through extent %s`, async geometry => {
            const argv = ["in.png", "-colorspace", space, "-background", "none", "-extent", geometry, "-colorspace", "sRGB", "PNG32:out.png"];
            const files = new Map([["in.png", input]]);

            const stderr = "";
            const result = runConvertCliSync(argv, files);
            expect(result.exitCode, stderr).toBe(0);
            const output = decodeImage(files.get("out.png")!);
            const source = decodeImage(input);
            const width = geometry === "7x5" ? 7 : 9, height = geometry === "7x5" ? 5 : 7;
            const expected = new Uint8Array(width * height * 4);
            for (let y = 0; y < source.height; y++) expected.set(source.data.subarray(y * 7 * 4, (y + 1) * 7 * 4), y * width * 4);
            expect([output.width, output.height]).toEqual([width, height]);
            expect(output.data).toEqual(expected);
        });
    }
