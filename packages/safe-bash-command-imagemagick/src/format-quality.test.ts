import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35: explicit properties override image quality;
// setting the property does not change the encoder quality or its fallback.

  it.each([
    { args: ["xc:red"], expected: "0;" },
    { args: ["xc:red", "-quality", "70"], expected: "70;" },
    { args: ["-quality", "70", "xc:red"], expected: "70;" },
    { args: ["xc:red", "-quality", "70", "xc:blue"], expected: "70;70;" },
    { args: ["-respect-parentheses", "(", "xc:red", "-quality", "70", ")", "xc:blue"], expected: "70;0;" },
    { args: ["xc:red", "-quality", "70", "-append"], expected: "70;" },
    { args: ["xc:red", "-set", "quality", "70"], expected: "70;" },
    { args: ["xc:red", "-set", "quality", "marker"], expected: "marker;" },
    { args: ["xc:red", "-set", "quality", ""], expected: ";" },
    { args: ["xc:red", "-set", "quality", "70", "+set", "quality"], expected: "0;" },
    { args: ["xc:red", "-quality", "70", "-set", "quality", "50"], expected: "50;" },
    { args: ["xc:red", "-set", "quality", "50", "-quality", "70"], expected: "50;" },
    { args: ["xc:red", "-set", "quality", "50", "-append"], expected: "50;" },
    { args: ["xc:red", "-set", "quality", "70"], format: "%[quality]|%Q|%[fx:quality];", expected: "70|92|0;" },
    { args: ["xc:red", "-quality", "70"], format: "%[quality]|%Q|%[fx:quality];", expected: "70|70|70;" }
  ])(`formats explicit quality (sync): $args $format`, async ({ args, format, expected }) => {

    const argv = [...args, "-format", format ?? "%[quality];", "info:-"];

    const result = runMagickCliSync(argv, new Map());
    expect({ ...result, stdout: result.stdout, stderr: result.stderr })
      .toEqual({ exitCode: 0, stdout: expected, stderr: "" });
  });
