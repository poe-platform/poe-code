import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createHash } from "node:crypto";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCli } from "./index.js";
const operators = [
    ["-annotate", "+3+4", "Hello"],
    ["-fill", "#12345680", "-gravity", "center", "-annotate", "-2-3", "Ab gy"],
    ["-density", "144", "-pointsize", "9", "-annotate", "+0+0", "?😀"],
    ["-density", "83", "-pointsize", "17", "-gravity", "southeast", "-annotate", "+1-3", "xy"],
    ["-pointsize", "3", "-annotate", "0x0+2+1", "i j"]
];
async function fixture(width = 13, height = 17) {
    return sharp(Uint8Array.from({ length: width * height * 4 }, (_, i) => i * 37 % 256), { raw: { width, height, channels: 4 } }).png().toBuffer();
}
it("preserves annotation pixel vectors", async () => {
    const bytes = await fixture(), hashes: string[] = [];
    for (const args of operators) {
        const files = new Map([["input", bytes]]);
        expect((await runConvertCli(["input", ...args, "out.png"], files)).exitCode).toBe(0);
        hashes.push(createHash("sha256").update(decodeImage(files.get("out.png")!).data).digest("hex"));
    }
    expect(hashes).toMatchInlineSnapshot(`
      [
        "c6b9759ab4603f808a6821c90204b9c3afb93500fac90e7402cdb9f24d918027",
        "943a770d2e042953a19473ce4cb93865c9d150d3e73b17855b46fc78de84e04e",
        "efb7ebcc125449f5a57f3e5ade22a07e0859fb58afbfa8654dca9b2b0cd41b28",
        "cd2c525115c589464a853485b7509f28a31690a0961c2cefc0e2a4ed9fe00e94",
        "29cd770db963239504d6c190a334b286126e495ef545da64fc9c025ca9d31127",
      ]
    `);
});
it.each(operators.flatMap(args => [[53, 37], [1031, 31], [1, 1]].map(([width, height]) => ({ width: width!, height: height!, args }))))("retains $width x $height $args", async ({ width, height, args }) => {
    const bytes = await fixture(width, height), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map([["input", bytes]]);
    await writeFuseFile(fs, "/input", bytes);
    const filesystem = new Proxy(fs, { get(target, key) {
        if (key === "readFile" || key === "writeFile") return () => { throw new Error("whole-file annotation I/O forbidden"); };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
    } });
    const argv = ["input", ...args, "out.png"];
    expect(await runConvertCli(argv, { filesystem, cwd: "/" })).toEqual(await runConvertCli(argv, files));
    expect(decodeImage(await readFuseFile(fs, "/out.png"))).toEqual(decodeImage(files.get("out.png")!));
});
