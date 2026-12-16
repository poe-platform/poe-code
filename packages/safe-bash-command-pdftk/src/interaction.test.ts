import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { expect, it } from "vitest";
import { createPdftkCommand, runPdftkCli, runPdftkCliSync } from "./index.js";

// PDF Labs' documented contract: explicit PROMPT operands read answers;
// do_ask retries passwords and confirms overwrites; dont_ask overwrites quietly.
async function run(args: string[], answers = "", encrypted = false) {
  const fs = createMemoryFuseFileSystem();
  const doc = PdfDocument.create(); doc.addPage();
  const input = doc.save(encrypted ? { encrypt: { userPassword: "secret", ownerPassword: "owner", revision: 2 } } : {});
  const sentinel = new TextEncoder().encode("keep");
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", input);
  await writeFuseFile(fs, "/out.pdf", sentinel);
  let stdout = "", stderr = "", reads = 0;
  const carrier = createCommandArguments(args);
  try {
    const result = await createPdftkCommand().execute({
      command: "pdftk", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
      signal: new AbortController().signal,
      stdin: (async function* () { for (const byte of new TextEncoder().encode(answers)) { reads++; yield Uint8Array.of(byte); } })(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    expect(await readFuseFile(fs, "/in.pdf")).toEqual(input);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    return { ...result, stdout, stderr, reads, output: await readFuseFile(fs, "/out.pdf"), sentinel,
      names: (await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)) };
  } finally { await fs.destroy(); }
}

it.each(["user_pw", "owner_pw"])("rejects a missing %s value before replacing output", async flag => {
  const result = await run(["in.pdf", "output", "out.pdf", flag]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(`Missing ${flag} password`);
  expect(result.output).toEqual(result.sentinel);
});

it("resolves filename and password PROMPT operands from chunked stdin", async () => {
  const result = await run(["A=PROMPT", "input_pw", "A=PROMPT", "output", "PROMPT", "user_pw", "PROMPT", "owner_pw", "PROMPT", "encrypt_40bit", "dont_ask"], "in.pdf\r\nsecret\nout.pdf\nreader\nowner\n", true);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(PdfDocument.load(result.output, { password: "reader" }).pageCount).toBe(1);
  expect(result.names).not.toContain("PROMPT");
  expect(result.stdout).toBe("");
  expect(result.stderr).not.toContain("secret");
  expect(result.stderr).not.toContain("reader");
});

it.each(["n\n", "", "y\n"])("confirms an overwrite with do_ask: %j", async answer => {
  const result = await run(["in.pdf", "output", "out.pdf", "do_ask"], answer);
  expect(result.stderr).toContain("Overwrite");
  if (answer === "y\n") {
    expect(result.exitCode, result.stderr).toBe(0);
    expect(PdfDocument.load(result.output).pageCount).toBe(1);
  } else {
    expect(result.exitCode).toBe(1);
    expect(result.output).toEqual(result.sentinel);
  }
});

it("dont_ask overrides do_ask without consuming stdin", async () => {
  const result = await run(["in.pdf", "output", "out.pdf", "do_ask", "dont_ask"], "n\n");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.reads).toBe(0);
  expect(result.stderr).toBe("");
  expect(PdfDocument.load(result.output).pageCount).toBe(1);
});

it("retries a missing input password with do_ask", async () => {
  const result = await run(["in.pdf", "dump_data", "do_ask"], "secret\n", true);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toContain("NumberOfPages: 1");
  expect(result.stderr).toContain("password");
  expect(result.stderr).not.toContain("secret");
});

it("prints verbose progress without contaminating report stdout", async () => {
  const result = await run(["in.pdf", "dump_data", "verbose"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toContain("NumberOfPages: 1");
  expect(result.stderr).toContain("dump_data");
  expect(result.stderr).toContain("in.pdf");
  expect(result.stderr).toContain("Done");
});

it("explains operations, ranges, encryption and interaction in help", async () => {
  const result = await run(["--help"]);
  expect(result.exitCode).toBe(0);
  for (const word of ["cat", "shuffle", "burst", "input_pw", "user_pw", "PROMPT", "do_ask", "dont_ask", "verbose", "1-3"]) expect(result.stdout).toContain(word);
  expect(result.reads).toBe(0);
});

for (const execute of [runPdftkCli, runPdftkCliSync]) {
  it(`supports prompt answers and password retry in ${execute.name}`, async () => {
    const doc = PdfDocument.create(); doc.addPage();
    const files = new Map([["in.pdf", doc.save({ encrypt: { userPassword: "secret", revision: 2 } })]]);
    const result = await execute(["PROMPT", "output", "-", "do_ask", "verbose"], files, undefined, { stdin: "in.pdf\nwrong\nsecret\n" });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(PdfDocument.load(result.stdoutBytes!).pageCount).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Done");
    expect(result.stderr).not.toContain("secret");
  });

  it(`preserves output after an overwrite refusal in ${execute.name}`, async () => {
    const doc = PdfDocument.create(); doc.addPage();
    const sentinel = new TextEncoder().encode("keep");
    const files = new Map([["in.pdf", doc.save()], ["out.pdf", sentinel]]);
    const result = await execute(["in.pdf", "output", "out.pdf", "do_ask"], files, undefined, { stdin: "n\n" });
    expect(result.exitCode).toBe(1);
    expect(files.get("out.pdf")).toBe(sentinel);
  });
}

it("fails explicit PROMPT on EOF without creating a literal filename", async () => {
  const result = await run(["in.pdf", "output", "PROMPT", "dont_ask"]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("End of input");
  expect(result.names).not.toContain("PROMPT");
  expect(result.output).toEqual(result.sentinel);
});

it("resolves an auxiliary PDF filename", async () => {
  const result = await run(["in.pdf", "stamp", "PROMPT", "output", "out.pdf"], "in.pdf\n");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(PdfDocument.load(result.output).pageCount).toBe(1);
});

it("confirms burst outputs", async () => {
  const result = await run(["in.pdf", "burst", "output", "out.pdf", "do_ask"], "n\n");
  expect(result.exitCode).toBe(1);
  expect(result.output).toEqual(result.sentinel);
  expect(result.stderr).toContain("Overwrite");
});

it("rejects an oversized prompt answer", async () => {
  const result = await run(["PROMPT", "output", "out.pdf"], "x".repeat(4097) + "\n");
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("4096 bytes");
  expect(result.output).toEqual(result.sentinel);
});
