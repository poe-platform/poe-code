import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

it.each([
    { options: [], monitored: false },
    { options: ["-monitor"], monitored: true },
    { options: ["-monitor", "+monitor"], monitored: false },
    { options: ["+monitor", "-monitor"], monitored: true }
])(`reports mean-shift progress without changing pixels via sync: $options`, async ({ options, monitored }) => {
    const bytes = Buffer.concat([Buffer.from("P6\n7 5\n255\n"), Buffer.from(Array.from({ length: 105 }, (_, i) =>
        (Math.floor(i / 3) % 7 * 31 + Math.floor(i / 21) * 47 + i % 3 * 53) % 256))]);
    const files = new Map([["/in.ppm", bytes]]);

    const operation = ["-mean-shift", "5x5+55%"];
    const args = ["/in.ppm", ...options, ...operation, "+monitor", ...operation, "-depth", "8", "rgba:-"];
    const baseline = runMagickCliSync(["/in.ppm", ...operation, ...operation, "-depth", "8", "rgba:-"], files);
    let stderr: string, output: Uint8Array, exitCode: number;
    {
        const result = runMagickCliSync(args, files);
        exitCode = result.exitCode;
        output = result.stdoutBytes!;
        stderr = result.stderr;
    }
    expect(exitCode).toBe(0);
    expect(Buffer.from(output)).toEqual(Buffer.from(baseline.stdoutBytes!));
    expect(output.length).toBe(140);
    expect(stderr).toBe(monitored ? "MeanShift/Image[/in.ppm]: 100% complete\n" : "");
});
