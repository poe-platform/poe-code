import { encodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished, vi } from "vitest";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import type { CommandContext } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

const colors = [255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 255, 255, 255, 255, 0, 0, 0, 255];
const input = encodeImage({ width: 17, height: 11, data: Uint8Array.from({ length: 17 * 11 * 4 }, (_, i) => colors[i % colors.length]!), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png" }).data;

// ImageMagick 7.1.2-37 Q8 (@imagemagick/magick-wasm 0.0.47), RGBA colors above.
const referenceData = "c820830c020c32c8200320830c320032c8208300830c32c800c820830c020c32c8200320830c320032c8208300830c32c800c820830c02";
function checkCip(bytes: Uint8Array): void {
    const xml = new TextDecoder().decode(bytes);
    expect(xml).toContain("<CiscoIPPhoneImage>\n<Title>");
    expect(xml).toContain("<Width>18</Width>\n<Height>11</Height>\n<Depth>2</Depth>");
    expect(xml).toContain(`<Data>${referenceData}</Data>\n</CiscoIPPhoneImage>\n`);
}

for (const stored of [false, true]) {
    for (const target of ["/sample.cip", "cip:/prefcip", "CIP:/prefcip", "cip:-"]) {
        it(`writes CIP via ${target}, retained=${stored}`, async () => {
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            await writeFuseFile(fs, "/chart.png", input);
            const files = new Map([["/chart.png", input]]);
            const result = await runConvertCli(["/chart.png", target], stored ? { filesystem: fs, cwd: "/" } : files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            const path = target.includes(":") ? target.slice(target.indexOf(":") + 1) : target;
            checkCip(path === "-" ? result.stdoutBytes! : stored ? await readFuseFile(fs, path) : files.get(path)!);
            const paths = stored ? (await readFuseDirectory(fs, "/")).map(entry => "/" + new TextDecoder().decode(entry.name)) : [...files.keys()];
            expect(paths.sort()).toEqual(["/chart.png", ...(path === "-" ? [] : [path])].sort());
        });
    }
    it(`writes CIP with -write without altering subsequent output, retained=${stored}`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/chart.png", input);
        const files = new Map([["/chart.png", input]]);
        const result = await runConvertCli(["/chart.png", "-write", "cip:/out", "rgba:-"], stored ? { filesystem: fs, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        checkCip(stored ? await readFuseFile(fs, "/out") : files.get("/out")!);
        expect(result.stdoutBytes).toEqual(Uint8Array.from({ length: 17 * 11 * 4 }, (_, i) => colors[i % colors.length]!));
    });

}

it("writes CIP through the synchronous SDK", () => {
    const result = runConvertCliSync(["/chart.png", "cip:-"], new Map([["/chart.png", input]]));
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    checkCip(result.stdoutBytes!);
});

for (const refusal of ["cpu", "memory", "output", "cancel", "none"] as const) {
    it(`honors ${refusal} admission and preserves existing output on refusal`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/chart.png", input);
        const original = new TextEncoder().encode("KEEP");
        await writeFuseFile(fs, "/out.cip", original);
        const controller = new AbortController(), sentinel = new Error(`${refusal} refused CIP`);
        let live = 0, publishing = false, checks = 0, outputBytes = 0;
        const publish = fs.publish!.bind(fs);
        vi.spyOn(fs, "publish").mockImplementation((...args) => { publishing = true; return publish(...args); });
        const context: CommandContext = {
            command: "magick", args: ["/chart.png", "cip:/out.cip"], fs, cwd: "/", env: {},
            signal: controller.signal, stdin: (async function* () {})(),
            stdout: { write: vi.fn(async () => {}) }, stderr: { write: vi.fn(async () => {}) },
            registerCleanup() { return () => {}; },
            checkBudget() {
                if (publishing && ++checks === 3) {
                    if (refusal === "cpu") throw sentinel;
                    if (refusal === "cancel") controller.abort(sentinel);
                }
            },
            memoryBudget: { reserve(bytes) {
                if (publishing && refusal === "memory") throw sentinel;
                live += bytes;
                return () => { live -= bytes; };
            } },
        };
        bindFileOutputBudget(context, sink => ({ async write(bytes) {
            outputBytes += bytes.length;
            if (refusal === "output" && outputBytes > 2) throw sentinel;
            await sink.write(bytes);
        } }));
        if (refusal === "none") {
            expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 0 });
            checkCip(await readFuseFile(fs, "/out.cip"));
            expect(outputBytes).toBe((await readFuseFile(fs, "/out.cip")).length);
            expect(checks).toBeGreaterThan(3);
        } else {
            if (refusal === "output") expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 1 });
            else await expect(createMagickCommand().execute(context)).rejects.toBe(sentinel);
            expect(await readFuseFile(fs, "/out.cip")).toEqual(original);
        }
        expect(live).toBe(0);
        expect(context.stdout.write).not.toHaveBeenCalled();
        expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["chart.png", "out.cip"]);
    });
}

for (const [width, data] of [[1, "0002"], [2, "080c"], [3, "0803"], [4, "c820"], [5, "c800c800"], [8, "c820830c"], [17, "c820830c020c32c82003"]] as const) {
    it(`matches recorded partial-row packing at width ${width}`, async () => {
        const rgba = Uint8Array.from({ length: width * 2 * 4 }, (_, i) => colors[i % colors.length]!);
        const result = await runConvertCli(["-size", `${width}x2`, "-depth", "8", "rgba:/pixels", "-set", "label", `A<&>"'`, "-repage", "+3-2", "cip:-"], new Map([["/pixels", rgba]]));
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        expect(new TextDecoder().decode(result.stdoutBytes)).toBe(`<CiscoIPPhoneImage>\n<Title>A&lt;&amp;&gt;&quot;'</Title>\n<LocationX>3</LocationX>\n<LocationY>-2</LocationY>\n<Width>${width + width % 2}</Width>\n<Height>2</Height>\n<Depth>2</Depth>\n<Data>${data}</Data>\n</CiscoIPPhoneImage>\n`);
    });
}

it("matches the recorded 17 by 11 chart and filename title", async () => {
    const chart = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAABEAAAALCAYAAACZIGYHAAAACXBIWXMAAAPoAAAD6AG1e1JrAAADAklEQVR4nAH3Agj9AAEJAwEOMkoSG1uRIyiE2DQ1rR9FQtZmVk//rWdcKPR4aVE7iXZ6gpqDo8mrkMwQvJ31V82qHp7et0fl78RwLAHRmXMSAN7CuiPr6wE0+BRIRQU9j1YSZtZnH48deCy4ZIk54auaRgryq1MzObxgXIDNbYXH3nquDu+H11UBlACcEqEp4yOuUio0ALt7cUXIpLhW1c3/Z+L2RnjvH42J/EjUmglxG6sWmmK8I8OpzTDs8N49FTfvSj5+AVdnxRJkkAwjcblTNH7imkWLC+FWAJg0KGelXW94soa2ib+v/ZrM2ESr2QGLvOYq0s3zUxneAHxg7w2lpwEazu4SJ/c1IzQgfDRBScNFTnIKVlubUWdoxJh4AHXt34mCFiaajz9tq5xotLypkfvNtrpC3sPjie/QDNAB3TUXEupeXiP3h6U0BLDsRRHZM1YeAnpnKyvBeDhUCIlFfU+aAFKmlqtfz928bPgkzXkha96GSrLvk3P5AaCcQBKtxYcjuu7ONMcXFUXUQFxW4WmjZ+6S6nj7uzGJCOR4mhUNv6siNga8AC9fTc08iJTeSbHb71baIgFjA2kScCywI31V9zSKfj5Fl6eFVqTQzGex+RN4viJaictLoZrYdOir5Z0vvPLGds3/773eAAwYBO8ZQUsBJmqSEjOT2SNAvCA0TeVnRVoOrlZnN/VndGA8eIGJg4mOssqam9sRq6gEWLy1LZ/Nwlbm3s9/Le/cqHQBAOnRuxL2+gIjAyNJNBBMkEUddddWKp4eZzfHZXhE8KyJURnzml5COqtra4G8eJTIzYW9D96S5lbvnw+dAaw45BK5YSsjAMaKcjTTs7lF4NwAVu0FR2f6Lo54B1fViRSAHJohqWOrLtKqvDv78c1IJDjeVU1/72J2xgFvnw0SfMhUI4nxmzSWGuJFAKNDKVawbHBnvZW3eMq+/onX50Wa5BCMq/E507z+YhrNC4th3hi0qO8l3e8BMgY2Ej8vfSNMWMQ0WYELRWaqUlZz05lnX5hpDpV1YuwAAAAASUVORK5CYII="), c => c.charCodeAt(0));
    const files = new Map([["/chart.png", chart]]);
    const result = await runConvertCli(["/chart.png", "/sample.cip"], files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(new TextDecoder().decode(files.get("/sample.cip"))).toBe("<CiscoIPPhoneImage>\n<Title>sample</Title>\n<LocationX>0</LocationX>\n<LocationY>0</LocationY>\n<Width>18</Width>\n<Height>11</Height>\n<Depth>2</Depth>\n<Data>40299552010a95500901a9540995009452a5500242295501012995522a0094502995025009a550020a9550490129510aa5009552255402</Data>\n</CiscoIPPhoneImage>\n");
});

it("streams wide 16-bit rows without changing packing at span boundaries", async () => {
    const width = 1025, height = 2;
    const values = [0, 21844, 21845, 43689, 43690, 65535];
    const raw = new Uint8Array(width * height * 8), view = new DataView(raw.buffer);
    for (let i = 0; i < width * height; i++) {
        for (let c = 0; c < 3; c++) view.setUint16((i * 4 + c) * 2, values[i % values.length]!);
        view.setUint16((i * 4 + 3) * 2, 65535);
    }
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/pixels", raw);
    const args = ["-size", `${width}x${height}`, "-depth", "16", "-endian", "MSB", "rgba:/pixels", "cip:-"];
    const buffered = runConvertCliSync(args, new Map([["/pixels", raw]]));
    const stored = await runConvertCli(args, { filesystem: fs, cwd: "/" });
    expect(buffered).toMatchObject({ exitCode: 0, stderr: "" });
    expect(stored).toMatchObject({ exitCode: 0, stderr: "" });
    expect(stored.stdoutBytes).toEqual(buffered.stdoutBytes);
    const xml = new TextDecoder().decode(stored.stdoutBytes);
    const data = xml.slice(xml.indexOf("<Data>") + 6, xml.indexOf("</Data>"));
    expect(data.length).toBe(2 * Math.ceil(width / 4) * height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const offset = (y * Math.ceil(width / 4) + Math.floor(x / 4)) * 2;
        const packed = Number.parseInt(data.slice(offset, offset + 2), 16);
        expect((packed >>> (x % 4 * 2)) & 3).toBe([0, 0, 1, 1, 2, 3][(y * width + x) % values.length]);
    }
});
