import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

  it.each([
    { modes: ["deactivate"], output: "info", expected: "srgba 4.0" },
    { modes: ["discrete"], output: "info", expected: "srgba 4.0" },
    { modes: ["deactivate", "deactivate"], output: "info", expected: "srgba 4.0" },
    { modes: ["discrete", "extract"], output: "info", expected: "srgb  3.0" },
    { modes: ["deactivate", "remove"], output: "info", expected: "srgb  3.0" },
    { modes: ["deactivate", "set", "offifopaque"], output: "info", expected: "srgb  3.0" },
    { modes: ["off"], output: "info", expected: "srgb  3.0" },
    { modes: ["deactivate", "off"], output: "info", expected: "srgb  3.0" },
    { modes: ["discrete", "off"], output: "info", expected: "srgb  3.0" },
    { modes: ["deactivate", "extract"], output: "rgba", expected: "383838ff" },
    { modes: ["discrete", "extract"], output: "rgba", expected: "383838ff" }
  ])(`sync: reports retained channels for $modes with $output output`, async ({ modes, output, expected }) => {
    const argv = ["xc:#2060b038", ...modes.flatMap(mode => ["-alpha", mode]),
      "-depth", "8", "-format", "%[channels]", `${output}:out`];
    const files = new Map([["out", new TextEncoder().encode("KEEP")]]);

    const result = runMagickCliSync(argv, files);
    expect({ ...result }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const destination = files.get("out")!;
    expect(output === "rgba" ? Buffer.from(destination).toString("hex") : new TextDecoder().decode(destination)).toBe(expected);
  });
