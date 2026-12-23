import { expect, it } from "vitest";
import { runConvertCliSync } from "./index.js";
import { quantizePixelSteps } from "./quantize.js";
import fixtures from "./quantize-gray-alpha-fixtures.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-37 Q16-HDRI (184dd4e82) output.
it.each(fixtures)("makes the single grayscale palette opaque: $name", ({ args, files: inputs, expected }) => {
    const files = new Map(Object.entries(inputs).map(([path, hex]) => [path, Buffer.from(hex, "hex")]));
    const result = runConvertCliSync(args, files);
    expect(result.exitCode, result.stderr).toBe(0);
    for (const [path, hex] of Object.entries(expected)) expect(Buffer.from(files.get(path)!).toString("hex")).toBe(hex);
});

it.each([false, true])("checks every bounded chunk before discarding alpha (chromatic tail: %s)", (chromatic) => {
    const source = Uint8Array.from(Array(1025).fill([128, 128, 128, 128]).flat());
    if (chromatic) source[source.length - 4] = 255;
    const steps = quantizePixelSteps(source.length, 1, false, 0, true, false, undefined, undefined, false, "rgb");
    let next = steps.next(), pauses = 0;
    while (!next.done) {
        const request = next.value;
        if (request?.kind === "read") {
            expect(request.length).toBeLessThanOrEqual(4096);
            next = steps.next(source.subarray(request.position, request.position + request.length));
        } else {
            if (!request) pauses++;
            next = steps.next();
        }
    }
    expect(pauses).toBeGreaterThanOrEqual(2);
    expect(next.value).toHaveLength(1);
    expect(next.value[0]! >>> 24).toBe(chromatic ? 128 : 255);
});

it.each(["input", "operator"])("preserves the opaque %s control", (control) => {
    const fixture = fixtures[4]!;
    const input = Buffer.from(fixture.files["/f0.pam"], "hex");
    if (control === "input") for (let i = input.indexOf("ENDHDR\n") + 7 + 6; i < input.length; i += 8) input.writeUInt16BE(65535, i);
    const files = new Map<string, Uint8Array>([["/f0.pam", input]]);
    const args = control === "operator" ? [fixture.args[0]!, "-alpha", "opaque", ...fixture.args.slice(1)] : fixture.args;
    const result = runConvertCliSync(args, files);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(Buffer.from(files.get("/out.raw")!).toString("hex")).toBe(fixture.expected["/out.raw"]);
});
