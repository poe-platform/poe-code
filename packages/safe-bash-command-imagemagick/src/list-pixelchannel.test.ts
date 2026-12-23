import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { expect, it, onTestFinished } from "vitest";

import { createMagickCommand, runConvertCli, runMagickCli, runMagickCliSync } from "./index.js";

// Recorded ImageMagick 7.1.2-35 Q16-HDRI output, including the terminal newline.
const expected = { exitCode: 0, stdout: "Undefined\nA\nAlpha\nB\nBk\nBlack\nBlue\nCb\nComposite\nCompositeMask\nC\nCr\nCyan\nGray\nG\nGreen\nIndex\nIntensity\nK\nM\nMagenta\nMeta\nMeta0\nMeta1\nMeta2\nMeta3\nMeta4\nMeta5\nMeta6\nMeta7\nMeta8\nMeta9\nMeta10\nMeta11\nMeta12\nMeta13\nMeta14\nMeta15\nMeta16\nMeta17\nMeta18\nMeta19\nMeta20\nMeta21\nMeta22\nMeta23\nMeta24\nMeta25\nMeta26\nMeta27\nMeta28\nMeta29\nMeta30\nMeta31\nMeta32\nMeta33\nMeta34\nMeta35\nMeta36\nMeta37\nMeta38\nMeta39\nMeta40\nMeta41\nMeta42\nMeta43\nMeta44\nMeta45\nMeta46\nMeta47\nMeta48\nMeta49\nMeta50\nMeta51\nMeta52\nMeta53\nMeta54\nO\nR\nReadMask\nRed\nSync\nWriteMask\nY\nYellow\n", stderr: "" };

it.each(["PixelChannel", "pixelchannel"])("lists %s without input images or filesystem writes", async (category) => {
    const argv = ["-list", category];
    const files = new Map<string, Uint8Array>();
    expect(runMagickCliSync(argv, files)).toEqual(expected);
    expect(await runConvertCli(argv, files)).toEqual(expected);
    expect(files.size).toBe(0);

    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    expect(await runMagickCli(argv, { filesystem: fs, cwd: "/" })).toEqual(expected);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it.each([532, 533])("respects a %i-byte command output budget", async (maxBytes) => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const args = createCommandArguments(["-list", "PixelChannel"]);
    const refusal = new Error("output byte limit exceeded");
    let stdout = "";
    const result = createMagickCommand().execute({
        command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) {
            if (stdout.length + bytes.length > maxBytes) throw refusal;
            stdout += new TextDecoder().decode(bytes);
        } },
        stderr: { async write() { throw new Error("unexpected stderr"); } },
    });
    if (maxBytes < 533) {
        await expect(result).rejects.toBe(refusal);
        expect(stdout).toBe("");
    } else {
        expect(await result).toEqual({ exitCode: 0 });
        expect(stdout).toBe(expected.stdout);
    }
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
