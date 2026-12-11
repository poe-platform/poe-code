import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

for (const write of [false, true])
for (const [pattern, name, scene, single] of [
    ["v%Q.gif", "v%Q-0.gif", 0, false],
    ["v%03X.gif", "v%03X-15.gif", 15, false],
    ["v%%.gif", "v%.gif", 0, false],
    ["out.gif", "out.gif", 0, false],
    ["v%Q.png", "v%Q.png", 0, true],
] as const)
it(`uses joined scene fallback: sync, write=${write}, ${pattern}`, async () => {

    const files = new Map<string, Uint8Array>();
    const args = ["-size", "1x1", "-delay", "4", "xc:red", ...(single ? [] : ["-delay", "8", "xc:lime", "-delay", "12", "xc:blue"]), "-scene", String(scene), ...(write ? ["-write", pattern, "null:"] : [pattern])];
    {
        expect(runConvertCliSync(args, files)).toMatchObject({ exitCode: 0 });
    }

    expect([...files.keys()]).toEqual([name]);
    const image = decodeImage(files.get(name)!, { animated: true });
    expect([...image.data]).toEqual(single ? [255, 0, 0, 255] : [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255]);
    if (!single) expect(image.delay).toEqual([40, 80, 120]);
});
