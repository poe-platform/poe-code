import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

for (const append of [false, true])
for (const scene of [undefined, 0, 5])
for (const format of ["%s;", "%[scene]:%p:%n:%[fx:t]:%N;"])
it(`sync: formats scene ${scene} with append=${append} using ${format}`, async () => {
    const files = new Map([["out", new TextEncoder().encode("KEEP")]]);

    const sceneArgs = scene === undefined ? [] : ["-scene", String(scene)];
    const argv = [
        ...(append ? sceneArgs : []),
        "-size", "2x3", "xc:#8040c080", "-size", "3x2", "xc:#30905040",
        ...(append ? ["-append"] : sceneArgs), "-format", format, "info:out"
    ];
    let stdout = "", stderr = "";

    const result = runMagickCliSync(argv, files);
    stdout = String(result.stdout);
    stderr = String(result.stderr);
    expect({ exitCode: result.exitCode, stdout, stderr }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const output = files.get("out")!;
    const start = scene ?? 0;
    expect(new TextDecoder().decode(output)).toBe(format === "%s;"
        ? append ? `${start};` : `${start};${start + 1};`
        : append ? `${start}:0:1:0:1\n;` : `${start}:0:2:0:;${start + 1}:1:2:1:2\n;`);
});
