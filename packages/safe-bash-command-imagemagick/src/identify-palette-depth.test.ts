import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { readImageMetadata } from "@poe-code/image-ast/portable";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, createMagickCommand, runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Native ImageMagick: magick rose: -colors 8 pal.png (4-bit indices, 8-bit colours).
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAEYAAAAuBAMAAABnp3KAAAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAAYUExURTMzLVNMOGBQQ8JHQ902MIyFkm6TVtXT2SEWeJMAAAAHdElNRQfqCx0EJDB+kFXBAAAAJXRFWHRkYXRlOmNyZWF0ZQAyMDI2LTExLTI5VDA0OjM2OjQ4KzAwOjAwJk8lOAAAACV0RVh0ZGF0ZTptb2RpZnkAMjAyNi0xMS0yOVQwNDozNjo0OCswMDowMFcSnYQAAAAodEVYdGRhdGU6dGltZXN0YW1wADIwMjYtMTEtMjlUMDQ6MzY6NDgrMDA6MDAAB7xbAAAC20lEQVQ4y12UX27iMBDGHXqB2FXZ13iipK9tbPYAdfYABRleC1W8B0Csr7/fjBMojASKkp/mm/9K3Uzr1o1jcGLv/KbqIsWTumMIjBCte5NXbaTujlGVbj2YwTlyjbxZRVuZO0axGBgictuZ2U7be6Yy0CEaqN3sm8Lk+MCoqmWGqI37U2FiPD4yUCFL1E8xsaNVStMjowyEtKN+EyXndUrpKNkUFzVShZQb2kDfUqa3qk+TsPrKrDw+eJRxwB8XSseYcxJGlwqqJ1eYERUQ5neG7UWr2yK+ClLOC8IUF9NvmcnCvOZoVW2kXWIcjPStMIhUdznHZhXd4mRuGuwgjAYE5hLhJCxI8KX7m1dhrBYmX3zwo78yZUTiL2EIaXWHS9zhg3PymaGitvlbGGs1xbj1M8Pml0nbHHJkhq2DG6S7pCWO2NMftCKyH4aiD8H5ErPnJ3Z1dh9g0uwHDLwvHtzC+HdmIhirO9YK1+q4Elc4jwMziRkT4+HMtRch7tZc7NEsDCI+5MuuiIVblYILFSMaQ4XMwUylzC74W7E/bJ/SiZSGm4hWELr4yLzVPIeYMT0BituZufUMT81qL/Hwvs6MTM3VoK1e/hVGETNYF2nCFULR39X02RfGdOyGvIyEn9W4X8061cLgEBC80Lc0MoxzvcPQOtrXaqkPTNNu+Tz/2dZNmPKfjH6WLzJ/HDAWscWMz0zPjNVPojXiaPDQ8rK6ZH5oAdPz3shF4Ltg2oGON60+wVG7iFDxywzWoS9aMJouSj1LYkOhtHFUV+UoqBOETliMT1XtuO1DIawZ4KVW6yP7gRBh/C91l51EK0q6snIp1sf+VBhetSN20pVjiHXS86Vca3MEc6KeVzbhd5ZLZwGZNF9Rs/4Ck6jLi53ZD2+cXq5yZRqpYboy2ZWYNX0t12/VSA1/MHnQnFa9bpaTXXGx75mcLQds7PWM1pxXPz0y2lA5gLUyVfMfVdVEaKV/XfMAAAAASUVORK5CYII=", "base64");

it("keeps palette index depth separate from decoded colour sample depth", () => {
    expect(readImageMetadata(png)).toMatchObject({ depth: "uchar", bitsPerSample: 4, isPalette: true });
});

for (const route of ["sync", "map", "sdk", "identify", "magick"] as const) {
    it.each([
        { args: [], expected: "/pal.png PNG 70x46 70x46+0+0 8-bit sRGB 8c 1037B 0.000u 0:00.000\n" },
        { args: ["-verbose"], expected: "  Depth: 4/8-bit\n" },
        { args: ["-format", "%z colors=%k type=%[type]"], expected: "4 colors=8 type=Palette" }
    ])(`reports indexed PNG depths consistently (${route}): $args`, async ({ args, expected }) => {
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const files = new Map([["/pal.png", png]]);
        await writeFuseFile(filesystem, "/pal.png", png);
        const argv = [...args, "/pal.png"];
        let result;
        if (route === "identify" || route === "magick") {
            const command = route === "identify" ? createIdentifyCommand() : createMagickCommand();
            const argumentValues = createCommandArguments(route === "magick" ? ["identify", ...argv] : argv);
            let stdout = "", stderr = "";
            const status = await command.execute({ command: command.name, args: argumentValues.args, argumentValues,
                fs: filesystem, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
                stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
            result = { ...status, stdout, stderr };
        } else result = route === "sync" ? runIdentifyCliSync(argv, files) : await runIdentifyCli(argv, route === "map" ? files : { filesystem:filesystem, cwd: "/" });
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        if (args[0] === "-verbose") expect(result.stdout).toContain(expected);
        else expect(result.stdout).toBe(expected);
    });
}
