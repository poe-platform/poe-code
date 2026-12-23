import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { expect, it, onTestFinished } from "vitest";

import { createMagickCommand, runConvertCli, runMagickCli, runMagickCliSync } from "./index.js";

// Recorded ImageMagick 7.1.2-35 Q16-HDRI output, including the terminal newline.
const expected = { exitCode: 0, stdout: "\nPagesize    Geometry \n---------------------\n4x6         288x432\n5x7         360x504\n7x9         504x648\n8x10        576x720\n9x11        648x792\n9x12        648x864\n10x13       720x936\n10x14       720x1008\n11x17       792x1224\n4A0         4768x6741\n2A0         3370x4768\na0          2384x3370\na10         74x105\na1          1684x2384\na2          1191x1684\na3          842x1191\na4small     595x842\na4          595x842\na5          420x595\na6          298x420\na7          210x298\na8          147x210\na9          105x147\narcha       648x864\narchb       864x1296\narchC       1296x1728\narchd       1728x2592\narche       2592x3456\nb0          2920x4127\nb10         91x127\nb1          2064x2920\nb2          1460x2064\nb3          1032x1460\nb4          729x1032\nb5          516x729\nb6          363x516\nb7          258x363\nb8          181x258\nb9          127x181\nc0          2599x3676\nc1          1837x2599\nc2          1298x1837\nc3          918x1296\nc4          649x918\nc5          459x649\nc6          323x459\nc7          230x323\ncsheet      1224x1584\ndsheet      1584x2448\nesheet      2448x3168\nexecutive   540x720\nflsa        612x936\nflse        612x936\nfolio       612x936\nhalfletter  396x612\nisob0       2835x4008\nisob10      88x125\nisob1       2004x2835\nisob2       1417x2004\nisob3       1001x1417\nisob4       709x1001\nisob5       499x709\nisob6       354x499\nisob7       249x354\nisob8       176x249\nisob9       125x176\njisb0       1030x1456\njisb1       728x1030\njisb2       515x728\njisb3       364x515\njisb4       257x364\njisb5       182x257\njisb6       128x182\nledger      1224x792\nlegal       612x1008\nlettersmall 612x792\nletter      612x792\nmonarch     279x540\nquarto      610x780\nstatement   396x612\ntabloid     792x1224\n", stderr: "" };

it.each(["Pagesize", "pagesize"])("lists %s without input images or filesystem writes", async (category) => {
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

it.each([1718, 1719])("respects a %i-byte command output budget", async (maxBytes) => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const args = createCommandArguments(["-list", "Pagesize"]);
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
    if (maxBytes < 1719) {
        await expect(result).rejects.toBe(refusal);
        expect(stdout).toBe("");
    } else {
        expect(await result).toEqual({ exitCode: 0 });
        expect(stdout).toBe(expected.stdout);
    }
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
