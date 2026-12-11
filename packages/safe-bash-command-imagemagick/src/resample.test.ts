import { expect, it } from "vitest";
import { decodeImage, readImageMetadata } from "@poe-code/image-ast";
import { runConvertCliSync, runMogrifyCli } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: 2x1 red/blue, 144x72 PPI,
// Point filtering with independent horizontal and vertical resampling.
const fixtures = [
  {
    "format": "tiff",
    "base64": "SUkqAA4AAAD/AAAAAP8UAAABAwABAAAAAgAAAAEBAwABAAAAAQAAAAIBAwADAAAAJAEAAAMBAwABAAAAAQAAAAYBAwABAAAAAgAAAAoBAwABAAAAAQAAABEBBAABAAAACAAAABIBAwABAAAAAQAAABUBAwABAAAAAwAAABYBAwABAAAAAQAAABcBBAABAAAABgAAABoBBQABAAAABAEAABsBBQABAAAADAEAABwBAwABAAAAAQAAAB4BBQABAAAAFAEAAB8BBQABAAAAHAEAACgBAwABAAAAAgAAACkBAwACAAAAAAABAD4BBQACAAAAWgEAAD8BBQAGAAAAKgEAAAAAAACQAAAAAQAAAEgAAAABAAAAAAAAAAEAAAAAAAAAAQAAAAgACAAIAIXrUQAAAIAAw/WoAAAAAALNzEwAAAAAAc3MTAAAAIAAzcxMAAAAAAKPwvUAAAAAEDcaoAAAAAACK4cKAAAAIAA=",
    "cases": [
      {
        "density": "72x36",
        "width": 1,
        "height": 1,
        "resolution": {
          "x": 72,
          "y": 36,
          "unit": "inch"
        },
        "row": "0000ffff"
      },
      {
        "density": "288",
        "width": 4,
        "height": 4,
        "resolution": {
          "x": 288,
          "y": 288,
          "unit": "inch"
        },
        "row": "ff0000ffff0000ff0000ffff0000ffff"
      },
      {
        "density": "72x144",
        "width": 1,
        "height": 2,
        "resolution": {
          "x": 72,
          "y": 144,
          "unit": "inch"
        },
        "row": "0000ffff"
      }
    ]
  },
  {
    "format": "png",
    "base64": "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABAQMAAADO7O3JAAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAAGUExURf8AAAAA/2yh/Y4AAAAJcEhZcwAAFiUAAAsSAc2rtOcAAAAHdElNRQfqDAsWEgQOyJNMAAAAJXRFWHRkYXRlOmNyZWF0ZQAyMDI2LTEyLTExVDIyOjE4OjA0KzAwOjAw4VSR1gAAACV0RVh0ZGF0ZTptb2RpZnkAMjAyNi0xMi0xMVQyMjoxODowNCswMDowMJAJKWoAAAAodEVYdGRhdGU6dGltZXN0YW1wADIwMjYtMTItMTFUMjI6MTg6MDQrMDA6MDDHHAi1AAAACklEQVQI12NwAAAAQgBBg7nsrQAAAABJRU5ErkJggg==",
    "cases": [
      {
        "density": "72x36",
        "width": 3,
        "height": 1,
        "resolution": {
          "x": 7200,
          "y": 3600,
          "unit": "meter"
        },
        "row": "ff0000ff0000ffff0000ffff"
      },
      {
        "density": "288",
        "width": 10,
        "height": 10,
        "resolution": {
          "x": 28800,
          "y": 28800,
          "unit": "meter"
        },
        "row": "ff0000ffff0000ffff0000ffff0000ffff0000ff0000ffff0000ffff0000ffff0000ffff0000ffff"
      },
      {
        "density": "72x144",
        "width": 3,
        "height": 5,
        "resolution": {
          "x": 7200,
          "y": 14400,
          "unit": "meter"
        },
        "row": "ff0000ff0000ffff0000ffff"
      }
    ]
  }
];

for (const { format, base64, cases } of fixtures) {
  it.each(cases)(`${format}: resamples each density axis to $density`, ({ density, width, height, resolution, row }) => {
    const input = `/input.${format}`, output = `/output.${format}`;
    const bytes = Buffer.from(base64, "base64");
    const files = new Map([[input, new Uint8Array(bytes)]]);
    expect(runConvertCliSync([input, "-filter", "Point", "-resample", density, output], files))
      .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const result = files.get(output)!;
    expect(readImageMetadata(result)).toMatchObject({ width, height, resolution });
    expect(Buffer.from(decodeImage(result).data).toString("hex")).toBe(row.repeat(height));
    expect(files.get(input)).toEqual(new Uint8Array(bytes));
  });

  it(`${format}: resamples in place through mogrify`, async () => {
    const input = `/input.${format}`, files = new Map([[input, new Uint8Array(Buffer.from(base64, "base64"))]]);
    const { density, width, height, resolution, row } = cases[0]!;
    expect(await runMogrifyCli(["-filter", "Point", "-resample", density, input], files))
      .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const result = files.get(input)!;
    expect(readImageMetadata(result)).toMatchObject({ width, height, resolution });
    expect(Buffer.from(decodeImage(result).data).toString("hex")).toBe(row.repeat(height));
  });
}
