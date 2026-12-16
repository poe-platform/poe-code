import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { PdfDocument, cosBool, cosDict, cosNumber, dictGet, dictSet, decodePng } from "@poe-code/pdf-ast";
import { createPdftocairoCommand, createPdftoppmCommand, runPdftocairoCli, runPdftoppmCli } from "./index.js";

const fixture = PdfDocument.load(readFileSync(new URL("./fixtures/pdf-ast/pdfjs-transparency_group.pdf", import.meta.url)));
const stream = [...fixture.cos.objects.values()].map(object => object.value).find(node => node.kind === "stream" && dictGet(node.dict, "N"));
if (stream?.kind !== "stream") throw new Error("Missing Adobe RGB profile");
const profile = fixture.cos.decodeStream(stream);

function document(content = ".8 .6 .2 rg 0 0 2 2 re f") {
  const doc = PdfDocument.create(), page = doc.addPage([2, 2]);
  dictSet(page.pageDict, "Resources", cosDict({ ExtGState: cosDict({ OP: cosDict({ op: cosBool(true), OP: cosBool(true), OPM: cosNumber(1) }) }) }));
  page.setRawContentStream(content);
  return doc.save();
}

for (const retained of [false, true]) {
  async function run(flags: string[], cairo = false, input = document(), profiles = new Map([["profile.icc", profile]]), maxInputBytes?: number) {
    const argv = ["-png", "-singlefile", "-r", "72", ...flags, "input.pdf", "output"];
    if (!retained) {
      const files = new Map([["input.pdf", input], ...profiles]);
      const result = await (cairo ? runPdftocairoCli : runPdftoppmCli)(argv, files);
      return { ...result, output: files.get("output.png") };
    }
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input.pdf", input);
    for (const [name, bytes] of profiles) await writeFuseFile(fs, `/${name}`, bytes);
    let stderr = "", stdout = "";
    const args = createCommandArguments(argv);
    const result = await (cairo ? createPdftocairoCommand({ limits: maxInputBytes === undefined ? {} : { maxInputBytes } }) : createPdftoppmCommand({ limits: maxInputBytes === undefined ? {} : { maxInputBytes } })).execute({ command: cairo ? "pdftocairo" : "pdftoppm", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs, stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { write: async bytes => { stdout += new TextDecoder().decode(bytes); } }, stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } } });
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    const exists = (await readFuseDirectory(fs, "/")).some(entry => new TextDecoder().decode(entry.name) === "output.png");
    return { ...result, stderr, stdout, output: exists ? await readFuseFile(fs, "/output.png") : undefined };
  }

  it(`applies external RGB profiles and keeps unprofiled rendering (retained=${retained})`, async () => {
    const plain = await run([]);
    expect(plain).toMatchObject({ exitCode: 0, stderr: "", stdout: "" });
    expect([...decodePng(plain.output!).data.slice(0, 3)]).toEqual([204, 153, 51]);
    const managed = await run(["-defaultrgbprofile", "profile.icc"]);
    expect(managed).toMatchObject({ exitCode: 0, stderr: "", stdout: "" });
    // Existing LittleCMS Adobe RGB to sRGB reference, same input as icc-color.test.ts.
    [221, 154, 34].forEach((value, index) => expect(Math.abs(decodePng(managed.output!).data[index]! - value)).toBeLessThanOrEqual(1));
    const sameProfile = await run(["-defaultrgbprofile", "profile.icc", "-displayprofile", "profile.icc"]);
    expect(sameProfile.exitCode).toBe(0);
    expect([...decodePng(sameProfile.output!).data.slice(0, 3)]).toEqual([204, 153, 51]);
  });

  it.each(["-displayprofile", "-defaultgrayprofile", "-defaultrgbprofile", "-defaultcmykprofile"])(`reads %s before publishing (retained=${retained})`, async flag => {
    const result = await run([flag, "missing.icc"]);
    expect(result.exitCode).toBe(99);
    expect(result.stderr).toContain("missing.icc");
    expect(result.output).toBeUndefined();
  });

  it(`rejects invalid profiles and shortened flags (retained=${retained})`, async () => {
    const result = await run(["-defaultrgbprofile", "bad.icc"], false, document(), new Map([["bad.icc", new Uint8Array([1, 2, 3])]]));
    expect(result.exitCode).toBe(99); expect(result.output).toBeUndefined();
    const shortened = await run(["-defaultrgb", "profile.icc"]);
    expect(shortened.exitCode).toBe(99); expect(shortened.stderr).toContain("Unknown option");
    expect(shortened.output).toBeUndefined();
  });

  if (retained) it("counts profile bytes against the command input limit", async () => {
    const input = document();
    await expect(run(["-defaultrgbprofile", "profile.icc"], false, input, new Map([["profile.icc", profile]]), input.length + profile.length - 1)).rejects.toMatchObject({ code: "E_LIMIT" });
  });

  it(`embeds the requested Cairo PNG ICC bytes (retained=${retained})`, async () => {
    const result = await run(["-icc", "profile.icc"], true);
    expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: "" });
    const bytes = result.output!;
    let embedded: Uint8Array | undefined;
    for (let at = 8; at < bytes.length;) {
      const size = new DataView(bytes.buffer, bytes.byteOffset + at, 4).getUint32(0);
      if (new TextDecoder().decode(bytes.subarray(at + 4, at + 8)) === "iCCP") {
        const data = bytes.subarray(at + 8, at + 8 + size);
        embedded = inflateSync(data.subarray(data.indexOf(0) + 2));
      }
      at += size + 12;
    }
    expect(embedded).toEqual(profile);
  });

  it(`rejects missing Cairo profiles without output (retained=${retained})`, async () => {
    const result = await run(["-icc", "missing.icc"], true);
    expect(result.exitCode).toBe(4);
    expect(result.stderr).toContain("missing.icc");
    expect(result.output).toBeUndefined();
  });

  it(`preserves underlying CMYK inks only with overprint enabled (retained=${retained})`, async () => {
    const input = document("1 0 0 0 k 0 0 2 2 re f /OP gs 0 1 0 0 k 0 0 2 2 re f");
    const plain = await run([], false, input), overprint = await run(["-overprint"], false, input);
    expect(plain.exitCode).toBe(0); expect(overprint.exitCode).toBe(0);
    expect(decodePng(overprint.output!).data).not.toEqual(decodePng(plain.output!).data);
    // OPM 1 preserves the nonzero cyan ink beneath the magenta paint.
    const combined = await run(["-overprint"], false, document("1 1 0 0 k 0 0 2 2 re f"));
    expect(decodePng(overprint.output!).data).toEqual(decodePng(combined.output!).data);
  });
}
