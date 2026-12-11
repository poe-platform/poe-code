import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    it(`expands filename properties at each output in sync`, async () => {
        const files = new Map<string, Uint8Array>();

        const args = ["-size", "1x1", "xc:red", "-set", "filename:foo", "hello",
            "-write", "%[filename:foo].png", "-set", "filename:foo", "tag",
            "+write", "PNG:%[filename:foo]-copy.png", "%[filename:foo].png"];
        const result = runConvertCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const names = [...files.keys()];
        expect(names.sort()).toEqual(["hello.png", "tag-copy.png", "tag.png"]);
        for (const name of names) {
            const bytes = files.get(name)!;
            expect([...decodeImage(bytes).data]).toEqual([255, 0, 0, 255]);
        }
    });
