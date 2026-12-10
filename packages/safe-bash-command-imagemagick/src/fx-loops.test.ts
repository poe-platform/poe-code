import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// Scalar results checked against ImageMagick 7.1.2-35 Q16-HDRI.
const expressions = [
  ["while(0,1)", "0"],
  ["for(0,0,7)", "0"],
  ["nn=0;while(nn<5,nn=nn+1);nn", "5"],
  ["ss=0;for(ii=0,ii<5,ss=ss+ii;ii=ii+1);ss", "10"],
  ["ss=0;for(ii=0,ii<5,ss+=ii;ii++);ss", "10"],
  ["if(1,2,3)", "2"],
  ["nn=0;while(nn<3,nn=nn+1)", "0"],
  ["for(nn=0,nn<3,nn=nn+1)", "0"],
  ["nn=0;do(nn<3,nn=nn+1);nn", "3"],
  ["do(0,7)", "0"],
  ["nn=0;do(0,nn=nn+1);nn", "1"],
  ["while(1e-13,7)", "1e-13"],
  ["for(nn=3,0,nn=8);nn", "3"],
  ["nn=0;while(0,nn=7);nn", "0"],
  ["ss=0;for(ii=0,ii<3,for(jj=0,jj<2,ss=ss+1;jj=jj+1);ii=ii+1);ss", "6"],
  ["nn=0;while(nn=nn+1;nn<3,7);nn", "3"],
  ["aa=(bb=2);aa+bb", "4"],
  ["nn=0;while(nn<3,(nn=nn+1));nn", "3"],
  ["nn=0;if(1,nn=3,nn=4);nn", "3"],
  ["if(1,2,while(1,1))", "2"],
  ["1 ? 2 : for(0,1,7)", "2"],
] as const;

const input = new TextEncoder().encode("P3\n2 1\n255\n32 64 128 144 160 176\n");

for (const mode of ["buffered", "retained", "sync", "command"] as const) {
  async function run(args: string[]) {
    const files = new Map([["/input.ppm", input], ["/out.png", input]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.ppm", input);
    await writeFuseFile(fs, "/out.png", input);
    const argumentValues = createCommandArguments(args);
    let stdout = "", stderr = "";
    const result = mode === "command" ? await createMagickCommand().execute({
      command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs:fs,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal, registerCleanup() {},
    }) : mode === "sync" ? runMagickCliSync(args, files)
      : await runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
    return {
      ...("stdout" in result ? result : { ...result, stdout, stderr }),
      output: mode === "retained" || mode === "command" ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!,
    };
  }

  it(`${mode}: evaluates FX loops and nested assignments in conversion and identify formats`, async () => {
    const format = expressions.map(([expression]) => `%[fx:${expression}]`).join("|");
    const stdout = expressions.map(([, value]) => value).join("|");
    for (const args of [["xc:gray", "-format", format, "info:"], ["identify", "-format", format, "/input.ppm"]]) {
      expect(await run(args)).toMatchObject({ exitCode: 0, stderr: "", stdout });
    }
  });

  it(`${mode}: evaluates loops for each pixel and preserves unselected channels`, async () => {
    const result = await run(["/input.ppm", "-channel", "R", "-fx", "nn=0;while(nn<i+1,nn=nn+1);nn/4", "/out.png"]);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(Array.from(decodeImage(result.output).data)).toEqual([64, 64, 128, 255, 128, 160, 176, 255]);
  });

  it(`${mode}: replays loop assignments when pixel samples are loaded`, async () => {
    const expression = "ss=0;for(ii=0,ii<w,ss=ss+p{ii,0}.r;ii=ii+1);ss/w";
    expect(await run(["/input.ppm", "-format", `%[fx:${expression}]`, "info:"]))
      .toMatchObject({ exitCode: 0, stderr: "", stdout: "0.345098" });
    const result = await run(["/input.ppm", "-channel", "R", "-fx", expression, "/out.png"]);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(Array.from(decodeImage(result.output).data)).toEqual([88, 64, 128, 255, 88, 160, 176, 255]);
  });

  it(`${mode}: rejects malformed loop bodies and arity before replacing output`, async () => {
    for (const expression of ["while(0)", "while(0,1,2)", "for(0,0)", "for(0,0,1,2)", "do(0)", "do(0,1,2)", "while(0,nn=)", "for(nn=0,0,nn=1;missing)"]) {
      expect(await run(["/input.ppm", "-fx", expression, "/out.png"]), expression)
        .toMatchObject({ exitCode: 1, output: input });
    }
  });

  it(`${mode}: bounds infinite and nested loops without replacing output`, async () => {
    for (const expression of ["while(1,1)", "for(0,1,7)", "do(1,7)", "for(ii=0,ii<1001,for(jj=0,jj<1001,jj=jj+1);ii=ii+1)"]) {
      expect(await run(["/input.ppm", "-fx", expression, "/out.png"]), expression)
        .toMatchObject({ exitCode: 1, stderr: expect.stringContaining("FX loop iteration limit"), output: input });
    }
  });
}
