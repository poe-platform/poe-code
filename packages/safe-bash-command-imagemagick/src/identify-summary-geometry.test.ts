import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, runIdentifyCli, runIdentifyCliSync } from "./index.js";
import fixtures from "./identify-summary-fixtures.json" with { type: "json" };

const bytes = new Uint8Array(Buffer.from(fixtures.find(fixture => fixture.name === "gray.png")!.base64, "base64"));

for (const route of ["sync", "buffered", "retained", "command"] as const) {
    it.each([
        { options: ["+ping"], suffix: "[20x20!]", geometry: "70x46=>20x20 20x20+0+0" },
        { options: ["+ping"], suffix: "[30x20+10+5]", geometry: "70x46=>30x20 70x46+10+5" },
        { options: ["+ping"], suffix: "[70x20!]", geometry: "70x46=>70x20 70x20+0+0" },
        { options: ["+ping"], suffix: "[20x46!]", geometry: "70x46=>20x46 20x46+0+0" },
        { options: ["+ping"], suffix: "", geometry: "70x46 70x46+0+0" },
        { options: ["+ping"], suffix: "[70x46]", geometry: "70x46 70x46+0+0" },
        ...[[], ["-ping"]].flatMap(options => ["[20x20!]", "[30x20+10+5]"].map(suffix => ({ options, suffix, geometry: "70x46 70x46+0+0" }))),
        { options: ["+ping", "-format", "%w|%h|%G|%g"], suffix: "[20x20!]", formatted: "20|20|70x46|20x20+0+0" },
        { options: ["+ping", "-format", "%w|%h|%G|%g"], suffix: "[30x20+10+5]", formatted: "30|20|70x46|70x46+10+5" }
    ])(`preserves source and page geometry (${route}): $options $suffix`, async (testCase) => {
        const { options, suffix } = testCase;
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const files = new Map([["/gray.png", bytes.slice()]]);
        await writeFuseFile(fs, "/gray.png", bytes);
        const args = [...options, `/gray.png${suffix}`];
        let result;
        if (route === "sync") result = runIdentifyCliSync(args, files);
        else if (route !== "command") result = await runIdentifyCli(args, route === "buffered" ? files : { filesystem: fs, cwd: "/" });
        else {
            const command = createIdentifyCommand(), argumentValues = createCommandArguments(args);
            let stdout = "", stderr = "";
            const status = await command.execute({ command: command.name, args: argumentValues.args, argumentValues,
                fs:fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(),
                stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
                stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
            result = { ...status, stdout, stderr };
        }
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        if ("formatted" in testCase) expect(result.stdout).toBe(testCase.formatted);
        else expect(result.stdout.split(" ").slice(1, 4).join(" ")).toBe(`PNG ${testCase.geometry}`);
        expect(files.get("/gray.png")).toEqual(bytes);
        expect(await readFuseFile(fs, "/gray.png")).toEqual(bytes);
    });
}
