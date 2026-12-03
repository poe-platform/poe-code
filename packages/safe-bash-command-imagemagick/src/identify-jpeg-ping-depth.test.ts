import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";
import statisticsFixtures from "./identify-jpeg-ping-fixtures.json" with { type: "json" };
import cmyk from "./identify-jpeg-ping-cmyk-fixture.json" with { type: "json" };

const fixtures = [...statisticsFixtures, { name: "cmyk", ...cmyk }].map(({ name, base64 }) => ({
    name, base64,
    ping: `8|${name === "gray" ? 8 : 1}|${name === "rgb" ? "sRGB" : name === "gray" ? "Gray" : "CMYK"}`,
    full: `8|8|${name === "rgb" ? "sRGB" : name === "gray" ? "Gray" : "CMYK"}`
}));

// ImageMagick www/image/logo.jpg at a2f899788762a57a6a1ff8855c822ce373eb2348
// and its grayscale and CMYK derivatives. Expected depths: ImageMagick 7.1.2-32 Q16-HDRI.
for (const mode of ["magick", "identify", "buffered", "retained", "sync"] as const)
for (const options of [["-ping"], [], ["-ping", "+ping"]])
it.each(fixtures)(`${mode} JPEG depths ${options}: $name`, async ({ base64, ping, full }) => {
    const bytes = new Uint8Array(Buffer.from(base64, "base64")), original = bytes.slice();
    const path = "/input.jpg", files = new Map([[path, bytes]]), filesystem = new MemoryFileSystem();
    await filesystem.writeFile(path, bytes);
    const args = [...options, "-format", "%z|%[bit-depth]|%[colorspace]", path];
    let result;
    if (mode === "magick" || mode === "identify") {
        const command = mode === "magick" ? createMagickCommand() : createIdentifyCommand();
        const argumentValues = createCommandArguments(mode === "magick" ? ["identify", ...args] : args);
        let stdout = "", stderr = "";
        const status = await command.execute({
            command: command.name, args: argumentValues.args, argumentValues, fs: filesystem, cwd: "/", env: {},
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        result = { ...status, stdout, stderr };
    } else result = mode === "sync" ? runMagickCliSync(["identify", ...args], files)
        : await runMagickCli(["identify", ...args], mode === "buffered" ? files : { filesystem, cwd: "/" });
    expect(result).toEqual({ exitCode: 0, stderr: "", stdout: options.length === 1 ? ping : full });
    expect(files.get(path)).toEqual(original);
    expect(await filesystem.readFile(path)).toEqual(original);
    expect(await filesystem.readdir("/")).toEqual([{ name: "input.jpg", type: "file" }]);
    expect([...files.keys()]).toEqual([path]);
});
