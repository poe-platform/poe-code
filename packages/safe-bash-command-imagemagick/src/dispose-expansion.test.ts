import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

  it.each([
    { args: ["xc:red", "xc:blue", "-set", "dispose", "%[fx:t+1]"], expected: "None||;Background||;" },
    { args: ["-set", "option:method", "Previous", "-dispose", "%[option:method]", "xc:red", "xc:blue"], expected: "Previous;Previous;" },
    { args: ["xc:red", "-set", "method", "Background", "-dispose", "%[method]", "xc:blue"], expected: "Undefined;Background;" },
    { args: ["xc:red", "xc:blue", "-set", "dispose", "Previous"], expected: "Previous||;Previous||;" },
    { args: ["-dispose", "pReViOuS", "xc:red", "xc:blue"], expected: "Previous;Previous;" },
  ])(`expands disposal in the correct image context (sync): $args`, async ({ args, expected }) => {
    const format = args.includes("-dispose") ? "%D;" : "%D|%[dispose]|%[option:dispose];";
    const argv = [...args, "-format", format, "info:-"];
    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result).toMatchObject({ exitCode: 0, stdout: expected });
  });
