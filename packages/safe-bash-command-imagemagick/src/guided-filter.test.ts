import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync, runMogrifyCli } from "./index.js";
import fixtures from "./guided-filter-fixtures.json" with { type: "json" };
import { guidedFilterPixelSteps, parseGuidedFilterGeometry } from "./guided-filter-kernel.js";

for (const retained of [false, true])
it.each(fixtures.cases)(`guided filter $name (retained=${retained})`, async fixture => {
    const pixels = Uint8Array.from(fixture.pixels), files = new Map([["/in.rgba", pixels]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.rgba", pixels);
    const result = await runMagickCli(["-size", `${fixture.width}x${fixture.height}`, "-depth", "8", "rgba:/in.rgba", ...fixture.options, "-guided-filter", fixture.geometry, "+channel", "rgba:/out.rgba"], retained ? { filesystem: fs, cwd: "/" } : files);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(Array.from(retained ? await readFuseFile(fs, "/out.rgba") : files.get("/out.rgba")!)).toEqual(fixture.expected);
});

for (const retained of [false, true])
it.each(["", "bad", "1x0", "1x-0.1", "-1x0.01", "1xInfinity", "1xNaN", "1x0.01+0", "1x0.01+2junk", "1x0.01x2x3", "1e300x0.01", "1x0.01+1e300"])(`rejects invalid guided geometry %s without writes (retained=${retained})`, async geometry => {
    const original = Uint8Array.of(1, 2, 3), files = new Map([["/out.rgba", original]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/out.rgba", original);
    const result = await runMagickCli(["-size", "2x2", "xc:red", "-guided-filter", geometry, "rgba:/out.rgba"], retained ? { filesystem: fs, cwd: "/" } : files);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("guided-filter");
    expect(retained ? await readFuseFile(fs, "/out.rgba") : files.get("/out.rgba")).toEqual(original);
});

it("requires an image and geometry operand", async () => {
    for (const args of [["-guided-filter", "1x0.01", "out.png"], ["xc:red", "-guided-filter"]]) {
        const result = await runMagickCli(args, new Map());
        expect(result.exitCode).not.toBe(0);
        expect(result.stderr).toContain("guided-filter");
    }
});

it("supports sync SDK and mogrify operand handling", async () => {
    const files = new Map<string, Uint8Array>();
    expect(runMagickCliSync(["-size", "2x2", "xc:red", "-guided-filter", "1", "/in.png"], files).exitCode).toBe(0);
    expect((await runMogrifyCli(["-guided-filter", "1x0.01", "/in.png"], files)).exitCode).toBe(0);
});

it("enforces the configured input budget before writing output", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const pixels = Uint8Array.from(fixtures.cases[0]!.pixels), original = Uint8Array.of(9);
    await writeFuseFile(fs, "/in.rgba", pixels); await writeFuseFile(fs, "/out.rgba", original);
    const args = createCommandArguments(["-size", "2x2", "-depth", "8", "rgba:/in.rgba", "-guided-filter", "1x0.01", "rgba:/out.rgba"]);
    let stderr = "";
    const result = await createMagickCommand({ limits: { maxInputBytes: pixels.length - 1 } }).execute({
        command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { write: async () => {} }, stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } },
    });
    expect(result.exitCode).not.toBe(0);
    expect(stderr).toContain("input byte limit");
    expect(await readFuseFile(fs, "/out.rgba")).toEqual(original);
});

it("bounds working memory before requesting pixels", () => {
    const steps = guidedFilterPixelSteps({ width: 1000000, height: 1000000, hasAlpha: false, space: "srgb" }, parseGuidedFilterGeometry("1"));
    expect(() => steps.next()).toThrow("working memory exceeds");
});

it("keeps reads and writes bounded and work linear even at a full-image radius", () => {
    const width = 2053, pixels = new Uint16Array(width * 4), output = new Uint16Array(pixels.length);
    for (let i = 0; i < width; i++) pixels.set([1234, 23456, 45678, 65535], i * 4);
    const pauses: number[] = [];
    for (const radius of [1, width]) {
        const steps = guidedFilterPixelSteps({ width, height: 1, hasAlpha: false, space: "srgb" }, parseGuidedFilterGeometry(`${radius}`));
        let next = steps.next(), count = 0;
        while (!next.done) {
            const request = next.value;
            if (!request) { count++; next = steps.next(); }
            else if (request.kind === "read") {
                expect(request.length).toBeLessThanOrEqual(2048);
                next = steps.next(new Uint8Array(pixels.buffer, request.position * 2, request.length * 2));
            } else {
                expect(request.data.byteLength).toBeLessThanOrEqual(16384);
                if (request.highDepth) output.set(new Uint16Array(request.data.slice().buffer), request.position);
                next = steps.next();
            }
        }
        pauses.push(count);
        expect(output).toEqual(pixels);
    }
    expect(pauses[1]!).toBeLessThan(pauses[0]! * 2);
});

it("retains 16-bit constants and honors cancellation", async () => {
    const source = new Uint8Array([0x04, 0xd2, 0x5b, 0xa0, 0xb2, 0x6e, 0xff, 0xff]);
    const files = new Map([["/in.rgba", source]]);
    const result = await runMagickCli(["-size", "1x1", "-depth", "16", "-endian", "MSB", "rgba:/in.rgba", "-guided-filter", "1", "rgba:/out.rgba"], files);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(files.get("/out.rgba")).toEqual(source);
    const controller = new AbortController(); controller.abort(new Error("stop guided filter"));
    const fs = createMemoryFuseFileSystem(); onTestFinished(() => fs.destroy());
    await expect(runMagickCli(["-size", "10x10", "xc:red", "-guided-filter", "1", "/out.png"], { filesystem: fs, cwd: "/" }, undefined, controller.signal)).rejects.toThrow("stop guided filter");
});
