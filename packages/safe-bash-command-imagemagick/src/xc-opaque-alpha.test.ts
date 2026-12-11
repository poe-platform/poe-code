import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

  // Native ImageMagick 7.1.2-35 Q16-HDRI reference results.
  it.each([
    { args: ["xc:#c04020ff", "-format", "%[channels]", "info:/out"], expected: "srgba 4.0" },
    { args: ["xc:#2060b0", "(", "xc:#c04020ff", ")", "-evaluate-sequence", "Mean", "-depth", "8", "rgba:/out"], expected: "70506880" },
    { args: ["xc:#2060b0", "(", "xc:#c04020ff", "-alpha", "on", ")", "-evaluate-sequence", "Mean", "-depth", "8", "rgba:/out"], expected: "70506880" },
    { args: ["xc:#c04020", "-format", "%[channels]", "info:/out"], expected: "srgb  3.0" },
    { args: ["xc:#c04020fe", "-format", "%[channels]", "info:/out"], expected: "srgba 4.0" },
    { args: ["canvas:#c04020ff", "-format", "%[channels]", "info:/out"], expected: "srgba 4.0" },
  ])(`sync: $args`, async ({ args, expected }) => {

    const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    const bytes = files.get("/out")!;
    expect(args.at(-1)!.startsWith("info:") ? new TextDecoder().decode(bytes) : Buffer.from(bytes).toString("hex")).toBe(expected);
  });
