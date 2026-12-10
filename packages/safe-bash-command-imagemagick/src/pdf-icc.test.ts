import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { PdfDocument, dictGet, type PdfCosStream } from "@poe-code/pdf-ast";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

const input = readFileSync(new URL("../../image-ast/src/fixtures/png_rgb_romm_16bit.png", import.meta.url));
const profile = decodeImage(input).icc!;

for (const mode of ["sync", "buffered", "stored", "command"] as const) {
    it.each(["preserve", "strip", "resize"])(`${mode} PDF %s keeps ICC metadata consistent with pixels`, async operation => {
        const files = new Map<string, Uint8Array>([["/in.png", input]]), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.png", input);
        const argv = ["/in.png", ...(operation === "strip" ? ["-strip"] : operation === "resize" ? ["-resize", "50%", "-write", "/resized.png"] : []), "/out.pdf"];
        let stderr = "";
        const args = createCommandArguments(argv);
        const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs:fs,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        }) : mode === "sync" ? runMagickCliSync(argv, files) : await runMagickCli(argv, mode === "stored" ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode).toBe(0);
        expect("stderr" in result ? result.stderr : stderr).toBe("");
        const read = async (path: string) => mode === "command" || mode === "stored" ? readFuseFile(fs, path) : files.get(path)!;
        const document = PdfDocument.load(await read("/out.pdf"));
        const objects = document.cos.resolveDict(dictGet(document.getPage(0).getResourcesDict(), "XObject"))!;
        const image = document.cos.resolve(objects.entries[0]!.value) as PdfCosStream;
        const space = document.cos.resolve(dictGet(image.dict, "ColorSpace"));
        if (operation === "strip") expect(space).toMatchObject({ kind: "name", decoded: "DeviceRGB" });
        else {
            expect(space).toMatchObject({ kind: "array", items: [{ kind: "name", decoded: "ICCBased" }, { kind: "ref" }] });
            if (space?.kind !== "array") throw new Error("Missing ICC color space");
            const stream = document.cos.resolve(space.items[1]) as PdfCosStream;
            expect(new Uint8Array(document.cos.decodeStream(stream))).toEqual(profile);
            expect(dictGet(stream.dict, "N")).toMatchObject({ kind: "number", value: 3 });
        }
        if (operation === "resize") {
            const resized = decodeImage(await read("/resized.png"));
            expect(resized).toMatchObject({ width: 50, height: 50, depth: "ushort", icc: profile });
        }
    });
}
