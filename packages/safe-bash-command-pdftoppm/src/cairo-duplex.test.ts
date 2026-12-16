import { expect, it } from "vitest";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { createPdftocairoCommand, runPdftocairoCli, runPdftocairoCliSync } from "./index.js";

const document = PdfDocument.create();
document.addPage([12, 10]).setRawContentStream("1 0 0 rg 0 0 12 10 re f");
const input = document.save();
// Recorded Poppler 24 DSC: Requirements in the header, IncludeFeature in document setup.
const requirement = "%%Requirements: duplex\n";
const setup = "%%BeginSetup\n%%IncludeFeature: *Duplex DuplexNoTumble\n%%EndSetup\n";

async function fixture(args: string[]) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.pdf", input);
  const argumentValues = createCommandArguments(args), stdout: Uint8Array[] = [];
  const context = {
    command: "pdftocairo", args: argumentValues.args, argumentValues, fs, cwd: "/", env: { TMPDIR: "/scratch" },
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { throw new Error(new TextDecoder().decode(bytes)); } },
    registerCleanup() {},
  };
  return { fs, context, stdout };
}

for (const retained of [false, true]) for (const format of ["ps", "eps"]) {
  it.each([[], ["-level2"], ["-level3"]].map(flags => ({ flags })))(`emits duplex DSC in ${retained ? "retained" : "buffered"} ${format} with $flags`, async ({ flags }) => {
    const outputs: string[] = [];
    for (const duplex of [false, true]) {
      const args = [`-${format}`, "-r", "72", ...(format === "ps" ? ["-origpagesizes"] : []), ...flags, ...(duplex ? ["-duplex"] : []), "in.pdf", "-"];
      if (retained) {
        const f = await fixture(args);
        try {
          expect((await createPdftocairoCommand().execute(f.context)).exitCode).toBe(0);
          outputs.push(Buffer.concat(f.stdout).toString());
          expect(await readFuseDirectory(f.fs, "/scratch")).toEqual([]);
          expect(await readFuseFile(f.fs, "/in.pdf")).toEqual(input);
        } finally { await f.fs.destroy(); }
      } else {
        const result = await runPdftocairoCli(args, new Map([["in.pdf", input]]));
        expect(result.exitCode).toBe(0);
        outputs.push(new TextDecoder().decode(result.stdoutBytes));
      }
    }
    const [plain, duplex] = outputs as [string, string];
    expect(plain).not.toContain(requirement);
    expect(plain).not.toContain("%%IncludeFeature:");
    expect(duplex).toContain(`${requirement}%%BoundingBox: 0 0 12 10\n`);
    expect(duplex).toContain(`%%EndComments\n${setup}%%Page: 1 1\n`);
    expect(duplex.replace(requirement, "").replace(setup, "")).toBe(plain);
    expect(duplex).toContain("1 0 0 setrgbcolor");
    expect(duplex).toContain("12 0 rlineto 0 10 rlineto");
    expect(duplex).not.toContain("colorimage");
  });
}

it("keeps PDF bytes unchanged and exposes DSC through the synchronous API", async () => {
  for (const run of [runPdftocairoCli, runPdftocairoCliSync]) {
    const plain = await run(["-pdf", "in.pdf", "-"], new Map([["in.pdf", input]]));
    const duplex = await run(["-pdf", "-duplex", "in.pdf", "-"], new Map([["in.pdf", input]]));
    expect(duplex.exitCode).toBe(0);
    expect(duplex.stdoutBytes).toEqual(plain.stdoutBytes);
  }
  const result = runPdftocairoCliSync(["-ps", "-r", "72", "-duplex", "in.pdf", "-"], new Map([["in.pdf", input]]));
  expect(new TextDecoder().decode(result.stdoutBytes)).toContain(setup);
  const outputs: Buffer[] = [];
  for (const flags of [[], ["-duplex"]]) {
    const f = await fixture(["-pdf", ...flags, "in.pdf", "-"]);
    try {
      expect((await createPdftocairoCommand().execute(f.context)).exitCode).toBe(0);
      outputs.push(Buffer.concat(f.stdout));
    } finally { await f.fs.destroy(); }
  }
  expect(outputs[1]).toEqual(outputs[0]);
});

it.each(["ps", "eps"])("counts duplex DSC bytes and preserves existing %s output when its budget is exhausted", async format => {
  const args = [`-${format}`, "-r", "72", "in.pdf", "-"];
  const plain = await runPdftocairoCli(args, new Map([["in.pdf", input]]));
  const limit = plain.stdoutBytes!.length, failure = new Error("output limit");
  for (const extra of [0, requirement.length + setup.length]) {
    const f = await fixture([`-${format}`, "-r", "72", "-duplex", "in.pdf", `out.${format}`]);
    await writeFuseFile(f.fs, `/out.${format}`, new TextEncoder().encode("KEEP"));
    let counted = 0;
    bindFileOutputBudget(f.context, sink => ({ async write(bytes) {
      counted += bytes.length;
      if (counted > limit + extra) throw failure;
      await sink.write(bytes);
    } }));
    try {
      const result = createPdftocairoCommand().execute(f.context);
      if (extra === 0) {
        await expect(result).rejects.toBe(failure);
        expect(new TextDecoder().decode(await readFuseFile(f.fs, `/out.${format}`))).toBe("KEEP");
      } else {
        expect((await result).exitCode).toBe(0);
        expect((await readFuseFile(f.fs, `/out.${format}`)).length).toBe(limit + extra);
      }
      expect(counted).toBe(limit + requirement.length + setup.length);
      expect(await readFuseDirectory(f.fs, "/scratch")).toEqual([]);
      expect(await readFuseFile(f.fs, "/in.pdf")).toEqual(input);
    } finally { await f.fs.destroy(); }
  }
});
