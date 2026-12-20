import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCliSync, runMagickCli } from "./index.js";

const header = Buffer.from("P7\nWIDTH 4\nHEIGHT 3\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n");
const base = "141e0aff471e1bff7a1e2cffad1e3dff146121ff476132ff7a6143ffad6154ff14a438ff47a449ff7aa45affada46bff";
const map = "00ff80ff55aa80ffaa5580ffff0080ff555580ffaa0080ffffff80ff00aa80ffaaff80ffffaa80ff005580ff550080ff";

// Recorded ImageMagick 7.1.2-35 and 7.1.2-38 Q16-HDRI agree on the full-size map.
const nearest = "146121ff141e0affad1e3dffad1e3dff146121ff7a1e2cffada46bff476132ff47a449ffada46bff14a438ff7a6143ff";
const bilinear = "146121ff253417ff9c1e37ffad1e3dff144b19ff691e26ffada46bff47773aff36a443ffada46bff148e30ff8b6149ff";

it.each([
    { settings: ["-interpolate", "NearestNeighbor"], expected: nearest },
    { settings: ["-interpolate", "Bilinear"], expected: bilinear },
    { settings: [], expected: bilinear },
    { settings: ["-interpolate", "NearestNeighbor", "+interpolate"], expected: bilinear },
])("Displace honors $settings", ({ settings, expected }) => {
    const files = new Map([
        ["/base.pam", Buffer.concat([header, Buffer.from(base, "hex")])],
        ["/map.pam", Buffer.concat([header, Buffer.from(map, "hex")])],
    ]);
    const result = runConvertCliSync(["/base.pam", "/map.pam", ...settings, "-virtual-pixel", "edge",
        "-define", "compose:args=2x1", "-compose", "Displace", "-geometry", "+0+0", "-composite", "-depth", "8", "rgba:-"], files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe(expected);
});

it("retained Displace matches the recorded nearest-neighbor pixels", async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/base.pam", Buffer.concat([header, Buffer.from(base, "hex")]));
    await writeFuseFile(filesystem, "/map.pam", Buffer.concat([header, Buffer.from(map, "hex")]));
    const result = await runMagickCli(["/base.pam", "/map.pam", "-interpolate", "NearestNeighbor",
        "-define", "compose:args=2x1", "-compose", "Displace", "-composite", "-depth", "8", "rgba:-"], { filesystem, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe(nearest);
});

// A four-pixel strip has its center at 1.5: nearest selects blue, bilinear mixes green/blue.
it.each([
    { settings: ["-interpolate", "NearestNeighbor"], pixel: "0000ffff" },
    { settings: ["-interpolate", "Bilinear"], pixel: "008080ff" },
    { settings: [], pixel: "008080ff" },
    { settings: ["-interpolate", "NearestNeighbor", "+interpolate"], pixel: "008080ff" },
])("Distort honors $settings at the absolute center", ({ settings, pixel }) => {
    const result = runConvertCliSync(["xc:red", "xc:lime", "xc:blue", "xc:white", "+append",
        "-size", "4x1", "xc:white", ...settings, "-define", "compose:args=0x0", "-compose", "Distort", "-composite", "-depth", "8", "rgba:-"], new Map());
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe(pixel.repeat(4));
});

for (const compose of ["Displace", "Distort"])
it.each([8, 16])(`${compose} retains nearest color, map alpha and offset at depth %s`, async depth => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const result = await runMagickCli(["xc:#ff000080", "xc:#00ff0040", "xc:#0000ffc0", "+append",
        "-size", "1x1", "xc:#ffffff80", "-interpolate", "NearestNeighbor", "-define", "compose:args=0.75x0",
        "-compose", compose, "-geometry", "+1+0", "-composite", "-depth", String(depth), "-endian", "MSB", "rgba:-"], { filesystem, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const expected = depth === 8 ? "ff0000800000ff6000000000" : "ffff00000000808000000000ffff60c10000000000000000";
    expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe(expected);
});

it("Displace keeps disabled alpha out of bilinear color weights", () => {
    const result = runConvertCliSync(["xc:#ff000000", "xc:#0000ffff", "+append", "-alpha", "off",
        "-size", "2x1", "xc:white", "-define", "compose:args=0.5x0", "-compose", "Displace", "-composite",
        "-depth", "16", "-endian", "MSB", "rgb:-"], new Map());
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(Buffer.from(result.stdoutBytes!).toString("hex")).toBe("800100007fff00000000ffff");
});
