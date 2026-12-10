import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";
import native from "./txt-rgb16-fixtures.json" with { type: "json" };

// Independent ImageMagick 7.1.2-35 Q16-HDRI fixtures and TXT output.
// RGB samples: 3C311857B2CB 2D367ED3501F 230E9262332C; RGBA adds alpha 6666.
for (const mode of ["buffered", "sync", "retained", "command"] as const) {
    for (const fixture of native.fixtures) {
        it.each(native.cases)(`${mode} preserves ${fixture.name} samples: $name`, async ({ args: options, expected }) => {
            const bytes = Uint8Array.from(atob(fixture.base64), char => char.charCodeAt(0));
            const path = `/${fixture.name}`, filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            const files = new Map([[path, bytes]]);
            await writeFuseFile(filesystem, path, bytes);
            const args = [path, ...options, "-write", "/out.txt", "txt:-"];
            let stdout = "", stderr = "";
            const result = mode === "sync" ? runConvertCliSync(args, files)
                : mode === "buffered" ? await runConvertCli(args, files)
                : mode === "retained" ? await runConvertCli(args, { filesystem:filesystem, cwd: "/" })
                : await createMagickCommand().execute({
                    command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs: filesystem,
                    stdin: (async function* () {})(), signal: new AbortController().signal,
                    stdout: { write: async chunk => { stdout += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk); } },
                    stderr: { write: async chunk => { stderr += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk); } },
                });
            expect(result.exitCode).toBe(0);
            expect("stderr" in result ? result.stderr : stderr).toBe("");
            expect("stdout" in result ? result.stdout : stdout).toBe(expected[fixture.alpha ? 1 : 0]);
            const output = mode === "retained" || mode === "command" ? await readFuseFile(filesystem, "/out.txt") : files.get("/out.txt");
            expect(new TextDecoder().decode(output)).toBe(expected[fixture.alpha ? 1 : 0]);
        });
    }
}
