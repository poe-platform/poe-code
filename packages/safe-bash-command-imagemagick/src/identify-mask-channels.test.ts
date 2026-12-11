import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2: five distinct RGBA colors, including transparency.
const colors = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAYAAAABCAYAAAD9yd/wAAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAAGYktHRAD/AP8A/6C9p5MAAAAldEVYdGRhdGU6Y3JlYXRlADIwMjYtMTEtMDdUMDk6Mzc6MTUrMDA6MDBTKCewAAAAJXRFWHRkYXRlOm1vZGlmeQAyMDI2LTExLTA3VDA5OjM3OjE1KzAwOjAwInWfDAAAACh0RVh0ZGF0ZTp0aW1lc3RhbXAAMjAyNi0xMS0wN1QwOTozNzoxNSswMDowMHVgvtMAAAAhSURBVAjXY0hhYGBgSGFg4BKRa+ASkfvPJSLXwMDw/z8ALVkFeoo1BV0AAAAASUVORK5CYII=", "base64");
const mask = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAYAAAABAQAAAADVsuJdAAAAAmJLR0QAAd2KE6QAAAAHdElNRQfqCwcJJQ/mkW0VAAAAJXRFWHRkYXRlOmNyZWF0ZQAyMDI2LTExLTA3VDA5OjM3OjE1KzAwOjAwUygnsAAAACV0RVh0ZGF0ZTptb2RpZnkAMjAyNi0xMS0wN1QwOTozNzoxNSswMDowMCJ1nwwAAAAodEVYdGRhdGU6dGltZXN0YW1wADIwMjYtMTEtMDdUMDk6Mzc6MTUrMDA6MDB1YL7TAAAACklEQVQI12PQAAAAKgApwb9MMQAAAABJRU5ErkJggg==", "base64");

  it.each([
    { options: [], channels: 4 },
    { options: ["-read-mask", "/mask.png"], channels: 5 },
    { options: ["-write-mask", "/mask.png"], channels: 5 },
    { options: ["-read-mask", "/mask.png", "-write-mask", "/mask.png"], channels: 6 },
    { options: ["-read-mask", "/mask.png", "+read-mask"], channels: 4 },
    { options: ["-write-mask", "/mask.png", "+write-mask"], channels: 4 },
    { options: ["-read-mask", "/mask.png", "-write-mask", "/mask.png", "+read-mask"], channels: 5 },
    { options: ["-read-mask", "/mask.png", "-write-mask", "/mask.png", "+write-mask"], channels: 5 },
    { options: ["-read-mask", "/mask.png", "-write-mask", "/mask.png", "+read-mask", "+write-mask"], channels: 4 },
    { options: ["-read-mask", "/mask.png", "-read-mask", "/mask.png"], channels: 5 },
    { options: ["-write-mask", "/mask.png", "-write-mask", "/mask.png"], channels: 5 },
    { options: ["-clip-mask", "/mask.png"], channels: 5 },
    { options: ["-clip-mask", "/mask.png", "+clip-mask"], channels: 4 }
  ])(`counts attached mask planes without changing color count (sync): $options`, async ({ options, channels }) => {
    const files = new Map([["/colors.png", colors], ["/mask.png", mask]]);

    const args = ["/colors.png", ...options, "-format", "%[channels]|%k", "info:"];
    let result;
    {
      result = runMagickCliSync(args, files);
    }
    expect(result).toEqual({ exitCode: 0, stdout: `srgba ${channels}.0|5`, stderr: "" });
  });
