import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCliSync, runMagickCli } from "./index.js";

const header = Buffer.from("P7\nWIDTH 4\nHEIGHT 3\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n");
const base = "141e0aff471e1bff7a1e2cffad1e3dff146121ff476132ff7a6143ffad6154ff14a438ff47a449ff7aa45affada46bff";
const map = "00ff80ff55aa80ffaa5580ffff0080ff555580ffaa0080ffffff80ff00aa80ffaaff80ffffaa80ff005580ff550080ff";

// Recorded upstream ImageMagick Q16-HDRI WASM outputs. The full-size map
// isolates sampling beyond the destination from placement outside the map.
const cases = [
    { compose: "Displace", mode: "edge", hex: "146121ff253417ff9c1e37ffad1e3dff144b19ff691e26ffada46bff47773aff36a443ffada46bff148e30ff8b6149ff" },
    { compose: "Displace", mode: "tile", hex: "7a6143ff253417ff9c4b47ff47a449ff7a4b3bff691e26ff14a438ff47773aff361e15ffad775cff148e30ff8b6149ff" },
    { compose: "Displace", mode: "mirror", hex: "476132ff253417ff9c1e37ff7a1e2cff144b19ff691e26ffada46bff47773aff36a443ffada46bff148e30ff8b6149ff" },
    { compose: "Displace", mode: "transparent", hex: "00000000253417ff9c1e37aa00000000144b1955691e26ffada46b0047773aff36a44300ada46baa148e30ff8b6149ff" },
    { compose: "Displace", mode: "background", hex: "80402080253417ff962533d5804020804a451daa691e26ff8040208047773aff80402080a4905cd5148e30ff8b6149ff" },
    { compose: "Distort", mode: "edge", hex: "14a438ff3e7737ff824b3effad1e3dff3e4b27ff821e2fffada46bff147729ff82a45dffad775cff144b19ff3e1e18ff" },
    { compose: "Distort", mode: "tile", hex: "61a451ff3e7737ff824b3eff611e24ff3e4b27ff821e2fff61a452ff617742ff82a45dff617742ff614b33ff3e1e18ff" },
    { compose: "Distort", mode: "mirror", hex: "14a438ff3e7737ff824b3effad1e3dff3e4b27ff821e2fffada46bff147729ff82a45dffad775cff144b19ff3e1e18ff" },
    { compose: "Distort", mode: "transparent", hex: "14a438803e7737ff824b3effad1e3d803e4b27ff821e2fffada46b801477298082a45dffad775c80144b19803e1e18ff" },
    { compose: "Distort", mode: "background", hex: "388330c03e7737ff824b3eff9e2933c03e4b27ff821e2fff9e8352c0386526c082a45dff9e6548c038471cc03e1e18ff" },
];

for (const retained of [false, true])
it.each(retained ? cases.filter(({ mode }) => mode === "tile" || mode === "transparent") : cases)(
    `${retained ? "retained" : "map"}: $compose samples $mode virtual pixels`, async ({ compose, mode, hex }) => {
        const files = new Map([
            ["/base.pam", Buffer.concat([header, Buffer.from(base, "hex")])],
            ["/map.pam", Buffer.concat([header, Buffer.from(map, "hex")])],
        ]);
        const filesystem = retained ? createMemoryFuseFileSystem() : undefined;
        if (filesystem) {
            onTestFinished(() => filesystem.destroy());
            for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
        }
        const args = ["/base.pam", "/map.pam", "-interpolate", "Bilinear", "-virtual-pixel", mode,
            "-background", "#80402080", "-define", "compose:args=2x1", "-compose", compose,
            "-geometry", "+0+0", "-composite", "-depth", "8", "rgba:-"];
        const result = filesystem ? await runMagickCli(args, { filesystem, cwd: "/" }) : runConvertCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe(hex);
    },
);
