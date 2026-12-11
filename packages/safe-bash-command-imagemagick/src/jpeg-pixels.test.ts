import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, readImageMetadata } from "@poe-code/image-ast";

import { runConvertCli } from "./index.js";

for (const retained of [false, true]) {
    it(`matches native JPEG pixels at 19x19, retained=${retained}`, async () => {
        const png = readFileSync(new URL("./fixtures/jpeg-pixels19.png", import.meta.url));
        const expected = decodeImage(readFileSync(new URL("./fixtures/jpeg-pixels19.jpg", import.meta.url))).data;
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const files = new Map<string, Uint8Array>([["in.png", png]]);
        await writeFuseFile(fs, "/in.png", png);
        const result = await runConvertCli(["in.png", "-sampling-factor", "1x1", "-quality", "90", "-write", "copy.jpg", "out.jpg"], retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode, result.stderr).toBe(0);
        for (const path of ["copy.jpg", "out.jpg"]) {
            const output = retained ? await readFuseFile(fs, `/${path}`) : files.get(path)!;
            expect(readImageMetadata(output)).toMatchObject({ quality: 90, jpegSamplingFactor: "1x1,1x1,1x1" });
            expect(decodeImage(output).data).toEqual(expected);
        }
    });
}

// ImageMagick 7.1.2 native fixtures keep the regression active without a native binary.
const nativeFixtures = [
    {
        "size": 1,
        "png": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABAQMAAAAl21bKAAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAADUExURShktFy587QAAAAHdElNRQfqCwUXHTj1AjIQAAAAJXRFWHRkYXRlOmNyZWF0ZQAyMDI2LTExLTA1VDIzOjI5OjU2KzAwOjAwZVxbTAAAACV0RVh0ZGF0ZTptb2RpZnkAMjAyNi0xMS0wNVQyMzoyOTo1NiswMDowMBQB4/AAAAAodEVYdGRhdGU6dGltZXN0YW1wADIwMjYtMTEtMDVUMjM6Mjk6NTYrMDA6MDBDFMIvAAAACklEQVQI12NgAAAAAgAB4iG8MwAAAABJRU5ErkJggg==",
        "jpeg": "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAABAAEDAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAAB//EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAVAQEBAAAAAAAAAAAAAAAAAAAHCP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/ABxQocf/2Q=="
    },
    {
        "size": 8,
        "png": "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAMAAADz0U65AAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAADAUExURRERETZsRlvHe4AisKV95crYGu8zTxSOhDnpuV5E7oOfI6j6WM1VjfKwwhcL9zxmLGHBYYYclqt3y9DSAPUtNRqIaj/jn2Q+1ImZCa70PtNPc/iqqB0F3UJgEme7R4wWfLFxsdbM5vsnGyCCUEXdhWo4uo+T77TuJNlJWf6kjiP/w0ha+G21LZIQYrdrl9zGzAEhASZ8NkvXa3AyoJWN1broCt9DPwSedCn5qU5U3nOvE5gKSL1lfeLAsgcb5yx2HA8EifQAAAAHdElNRQfqCwUXHTmCBQKGAAAAJXRFWHRkYXRlOmNyZWF0ZQAyMDI2LTExLTA1VDIzOjI5OjU3KzAwOjAwwytQ+AAAACV0RVh0ZGF0ZTptb2RpZnkAMjAyNi0xMS0wNVQyMzoyOTo1NyswMDowMLJ26EQAAAAodEVYdGRhdGU6dGltZXN0YW1wADIwMjYtMTEtMDVUMjM6Mjk6NTcrMDA6MDDlY8mbAAAAUElEQVQI12NgYGRiZmFlY2fg4OTi5uHl42cQEBQSFhEVE2eQkJSSlpGVk2dQUFRSVlFVU2fQ0NTS1tHV02cwMDQyNjE1M2ewsLSytrG1swcAu/gH4YyumyAAAAAASUVORK5CYII=",
        "jpeg": "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAIAAgDAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAAA//EABwQAAIDAAMBAAAAAAAAAAAAAAIDAQQFBhESI//EABUBAQEAAAAAAAAAAAAAAAAAAAAD/8QAHhEAAwADAAIDAAAAAAAAAAAAAQIDBBESACIFIzH/2gAMAwEAAhEDEQA/ADtDlMygy86ynD41FcD02nTmu6mt7OlgSvkaxRcXIikYn1DYieok/ccY1Qm9vsoPxODwCkSS7T0xi1Yvs5CMQgQvyHdT4lTHOC8/jyRjKPexJ1blfZE2GJFYuA7kB6OOFBXnv//Z"
    }
];
for (const fixture of nativeFixtures) for (const retained of [false, true]) {
    it(`matches frozen native JPEG pixels at ${fixture.size}x${fixture.size}, retained=${retained}`, async () => {
        const png = Buffer.from(fixture.png, "base64");
        const files = new Map<string, Uint8Array>([["in.png", png]]), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.png", png);
        const result = await runConvertCli(["in.png", "-sampling-factor", "1x1", "-quality", "90", "out.jpg"], retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode, result.stderr).toBe(0);
        const output = retained ? await readFuseFile(fs, "/out.jpg") : files.get("out.jpg")!;
        expect(decodeImage(output).data).toEqual(decodeImage(Buffer.from(fixture.jpeg, "base64")).data);
    });
}
