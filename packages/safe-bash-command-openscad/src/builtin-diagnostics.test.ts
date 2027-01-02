import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, readFuseFile, toByteSource } from "safe-bash-contracts";
import { createOpenScadCommand } from "./index.js";

test.each([
  ["pow(1)", "pow() number of parameters does not match"],
  ['atan2("bad",2)', "atan2() parameter could not be converted"],
  ['log(2,"bad")', "log() parameter could not be converted"],
  ['norm([1,"bad"])', "Incorrect arguments to norm()"],
  ["cross([1],[2])", "Invalid vector size of parameter for cross()"],
  ["len(true)", "len() parameter could not be converted"],
  ["ord(1)", "ord() parameter could not be converted"],
  ["is_num()", "is_num() number of parameters does not match"],
  ["is_undef(1,2)", "is_undef() number of parameters does not match"],
  ["min([])", "min() number of parameters does not match"],
  ['max(1,"bad")', "max() parameter could not be converted"],
  ['rands(0,1,"bad")', "rands() parameter could not be converted"]
])("enforces native builtin warnings for %s", async (expression, warning) => {
  // Native OpenSCAD 2026.11-RC1 exports normally and exits 1 with --hardwarnings.
  for (const flags of [[], ["--quiet"], ["--hardwarnings"], ["--hardwarnings", "--quiet"]]) {
    const fs = createMemoryFuseFileSystem(), chunks: Uint8Array[] = [];
    try {
      const result = await createOpenScadCommand().execute({ command: "openscad", args: createCommandArguments(["-", "-o", "model.off", ...flags]).args,
        cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(`echo(${expression});cube();`),
        stdout: { async write() {} }, stderr: { async write(bytes) { chunks.push(bytes.slice()); } } });
      const stderr = new TextDecoder().decode(new Uint8Array(chunks.flatMap(bytes => [...bytes])));
      expect(result.exitCode, stderr).toBe(flags.includes("--hardwarnings") ? 1 : 0);
      if (flags.includes("--quiet")) expect(stderr).toBe("");
      else expect(stderr).toContain("WARNING: " + warning);
      if (flags.includes("--hardwarnings")) await expect(readFuseFile(fs, "/model.off")).rejects.toMatchObject({ code: "ENOENT" });
      else expect(new TextDecoder().decode(await readFuseFile(fs, "/model.off"))).toContain("OFF\n8 6 0\n");
    } finally { await fs.destroy(); }
  }
});
