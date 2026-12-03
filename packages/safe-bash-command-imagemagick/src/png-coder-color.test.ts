import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["command", "buffered", "retained", "sync"] as const)
for (const coder of ["PNG24", "PNG32", "PNG48", "PNG64"])
for (const [color, depth] of [[0, 2], [0, 16], [3, 2], [3, 4], ...(["PNG24", "PNG32"].includes(coder) ? [[3, undefined]] : [])]) {
  it(`honors explicit color=${color}, depth=${depth} with ${coder} (${mode})`, async () => {
    const source = Buffer.from("P5\n2 1\n255\n\x00\xff", "latin1");
    const files = new Map<string, Uint8Array>([["/input.pgm", source]]);
    const filesystem = new MemoryFileSystem();
    await filesystem.writeFile("/input.pgm", source);
    const argv = ["/input.pgm", "-define", `png:color-type=${color}`, ...(depth === undefined ? [] : ["-define", `png:bit-depth=${depth}`]), `${coder}:/out.png`];
    let stderr = "";
    const argumentValues = createCommandArguments(argv);
    const result = mode === "command" ? await createMagickCommand().execute({
      command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } }
    }) : mode === "sync" ? runMagickCliSync(argv, files)
      : await runMagickCli(argv, mode === "buffered" ? files : { filesystem, cwd: "/" });
    expect(result.exitCode).toBe(0);
    expect("stderr" in result ? result.stderr : stderr).toBe("");
    const bytes = mode === "command" || mode === "retained" ? await filesystem.readFile("/out.png") : files.get("/out.png")!;
    expect([bytes[24], bytes[25]]).toEqual([depth ?? 8, color]);
    expect(Array.from(decodeImage(bytes).data)).toEqual([0, 0, 0, 255, 255, 255, 255, 255]);
  });
}
