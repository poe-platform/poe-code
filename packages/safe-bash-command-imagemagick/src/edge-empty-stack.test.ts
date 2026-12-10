import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, LC_ALL=C, MAGICK_THREAD_LIMIT=1.
for (const mode of ["command", "retained", "buffered", "sync"] as const)
it.each([false, true])(`${mode}: requires images before edge (loaded=%s)`, async loaded => {
    const keep = new TextEncoder().encode("KEEP");
    const files = new Map([["/out.raw", keep]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/out.raw", keep);
    const inputs = ["xc:#405060", "xc:#506080", "xc:#203030", "+append"];
    const args = [...(loaded ? inputs : []), "-edge", "1",
        ...(loaded ? [] : inputs), "-depth", "8", "rgba:/out.raw"];
    let stderr = "";
    const result = mode === "command" ? await createMagickCommand().execute({
        command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs:fs,
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    }) : mode === "sync" ? runMagickCliSync(args, files)
        : await runMagickCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
    stderr = "stderr" in result && typeof result.stderr === "string" ? result.stderr : stderr;
    const output = mode === "buffered" || mode === "sync" ? files.get("/out.raw")! : await readFuseFile(fs, "/out.raw");
    expect(result.exitCode, stderr).toBe(loaded ? 0 : 1);
    if (loaded) {
        expect(stderr).toBe("");
        expect(Buffer.from(output).toString("hex")).toBe("000000ffc0c0ffff000000ff");
    } else {
        expect(stderr).toContain("no images found for operation '-edge'");
        expect(output).toEqual(keep);
    }
});
