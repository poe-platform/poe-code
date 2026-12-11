import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const input = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAcAAAAFCAIAAAAG+GGPAAAAJUlEQVR4nGMUtojNxwCMMo5pWERVvTAF8xn1giuwiJrHNGKKAgAm2itiRBt5eAAAAABJRU5ErkJggg==", "base64");

for (const option of ["-wave", "-swirl", "-implode"]) {
    it.each(["2+1", "2-1", "%[fx:2]+1", "%[fx:2]-1", "bad", "", "2xbad", "NaN", "+1+2", "-1-2", "x", "++2", "--2", "+-2", "-+2", "+%[fx:1]+2", ...(option === "-wave" ? [] : ["x7"])])(`sync: rejects ${option} %j without replacing output`, async (argument) => {
        const destination = new TextEncoder().encode("KEEP");
        const files = new Map<string, Uint8Array>([["/input.png", input], ["/out.png", destination]]);

        const argv = ["/input.png", option, argument, "/out.png"];
        let stderr = "";
        const result = runConvertCliSync(argv, files);
        if (typeof result.stderr === "string") stderr = result.stderr;
        expect(result.exitCode).toBe(1);
        expect(stderr).toContain(`invalid argument for option '${option}'`);
        const output = files.get("/out.png")!;
        expect([...output]).toEqual([...destination]);
    });
}
