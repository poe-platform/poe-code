import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["command", "buffered", "retained", "sync"] as const) {
    it.each(["red=>blue", "red<=>blue", "red;green;blue"])(`rejects channel-fx before an image without overwriting output (${mode}): %s`, async expression => {
        const original = new TextEncoder().encode("KEEP");
        const files = new Map([["/out.png", original]]), filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/out.png", original);
        const args = ["-channel-fx", expression, "xc:#12345678", "PNG32:/out.png"];
        let stderr = "";
        const result = mode === "command" ? await createMagickCommand().execute({
            command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs: filesystem,
            stdin: (async function* () {})(), signal: new AbortController().signal,
            stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        }) : mode === "sync" ? runMagickCliSync(args, files)
            : await runMagickCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        if ("stderr" in result) stderr += result.stderr;
        expect(result.exitCode).toBe(1);
        expect(stderr).toContain("no images found");
        expect(stderr).toContain("-channel-fx");
        expect(mode === "command" || mode === "retained" ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")).toEqual(original);
    });
}

