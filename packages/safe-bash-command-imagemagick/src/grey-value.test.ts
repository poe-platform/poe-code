import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-32 Q16-HDRI: grey is 190; gray remains 126.
for (const mode of ["command", "buffered", "retained", "sync"] as const) {
    it.each([
        {
            name: "case-insensitive grey canvases",
            args: ["xc:grey", "xc:Grey", "xc:GREY", "xc:gray", "-format", "%[pixel:p{0,0}]\n", "info:"],
            expected: "gray(190)\ngray(190)\ngray(190)\ngray(126)\n",
        },
        {
            name: "canvas alias",
            args: ["canvas:grey", "-format", "%[pixel:p{0,0}]", "info:"],
            expected: "gray(190)",
        },
        {
            name: "grey fill and pixel enumeration",
            args: ["-size", "2x1", "xc:white", "-fill", "grey", "-colorize", "100", "-depth", "8", "txt:"],
            expected: "# ImageMagick pixel enumeration: 2,1,0,255,srgb\n0,0: (190,190,190)  #BEBEBE  grey\n1,0: (190,190,190)  #BEBEBE  grey\n",
        },
        {
            name: "grey extent background",
            args: ["-size", "4x2", "xc:red", "-background", "grey", "-gravity", "center", "-extent", "6x2", "-format", "extent background: %[pixel:p{0,0}]\n", "info:"],
            expected: "extent background: srgb(190,190,190)\n",
        },
        {
            name: "other gray and grey names",
            args: ["xc:DarkGrey", "xc:DarkGray", "xc:LightGrey", "xc:DimGrey", "xc:grey50", "-format", "%[pixel:p{0,0}]\n", "info:"],
            expected: "srgb(169,169,169)\nsrgb(169,169,169)\nsrgb(211,211,211)\nsrgb(105,105,105)\ngray(127)\n",
        },
    ])(`${mode}: matches native $name`, async ({ args, expected }) => {
        const files = new Map<string, Uint8Array>();
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        let stdout = "", stderr = "";
        const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs: filesystem,
            stdin: (async function* () {})(), signal: new AbortController().signal,
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        }) : mode === "sync" ? runConvertCliSync(args, files)
            : await runConvertCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result.exitCode).toBe(0);
        expect("stderr" in result ? result.stderr : stderr).toBe("");
        expect("stdout" in result ? result.stdout : stdout).toBe(expected);
    });
}
