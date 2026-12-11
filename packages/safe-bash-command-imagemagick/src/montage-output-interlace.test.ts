import { expect, it } from "vitest";

import { runMontageCliSync } from "./index.js";

// Complete raw stdout from ImageMagick 7.1.2-35 Q16-HDRI for this P6 input.
const input = Buffer.concat([
  Buffer.from("P6\n2 2\n65535\n"),
  Buffer.from("123456789abcdef013572468101121223132414251526162", "hex")
]);

  it.each([
    { coder: "rgb", options: [], expected: "12569ade1324102131415161" },
    { coder: "rgb", options: ["-interlace", "none"], expected: "12569ade1324102131415161" },
    { coder: "rgb", options: ["-interlace", "line"], expected: "12de56139a24104121513161" },
    { coder: "rgb", options: ["-interlace", "plane"], expected: "12de1041561321519a243161" },
    { coder: "rgb", options: ["-interlace", "line", "+interlace"], expected: "12569ade1324102131415161" },
    { coder: "rgba", options: [], expected: "12569affde1324ff102131ff415161ff" },
    { coder: "rgba", options: ["-interlace", "none"], expected: "12569affde1324ff102131ff415161ff" },
    { coder: "rgba", options: ["-interlace", "line"], expected: "12de56139a24ffff104121513161ffff" },
    { coder: "rgba", options: ["-interlace", "plane"], expected: "12de1041561321519a243161ffffffff" },
    { coder: "rgba", options: ["-interlace", "plane", "-interlace", "none"], expected: "12569affde1324ff102131ff415161ff" }
  ])(`sync writes $coder montage output with $options`, async ({ coder, options, expected }) => {

    const files = new Map([["/in.ppm", input]]);
    const args = ["/in.ppm", "-tile", "1x", "-geometry", "+0+0", "-depth", "8", ...options, `${coder}:-`];
    const chunks: Uint8Array[] = [];

    const result = runMontageCliSync(args, files);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(chunks);
    expect(Buffer.from(output).toString("hex")).toBe(expected);
  });
