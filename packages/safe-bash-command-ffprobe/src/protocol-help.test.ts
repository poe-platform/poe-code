import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "./index.js";
import { evalSyncFfprobe, formatIntrospectionOutput } from "./media.js";

// Recorded FFmpeg/FFprobe 7.0.2 local protocol help, without running native tools.
const pages = {
  subfile: "subfile AVOptions:\n  -start             <int64>      .D......... start offset (from 0 to I64_MAX) (default 0)\n  -end               <int64>      .D......... end offset (from 0 to I64_MAX) (default 0)\n\n",
  file: "file AVOptions:\n  -truncate          <boolean>    E.......... truncate existing files on write (default true)\n  -blocksize         <int>        E.......... set I/O operation maximum block size (from 1 to INT_MAX) (default INT_MAX)\n  -follow            <int>        .D......... Follow a file as it is being written (from 0 to 1) (default 0)\n  -seekable          <int>        ED......... Sets if the file is seekable (from -1 to 0) (default -1)\n\n",
  pipe: "pipe AVOptions:\n  -blocksize         <int>        E.......... set I/O operation maximum block size (from 1 to INT_MAX) (default INT_MAX)\n  -fd                <int>        E.......... set file descriptor (from -1 to INT_MAX) (default -1)\n\n"
};

for (const [name, expected] of Object.entries(pages)) {
  it(`renders the recorded ${name} protocol page through every help alias`, () => {
    for (const flag of ["-h", "-?", "-help", "--help"]) {
      expect(formatIntrospectionOutput(flag, [], "ffprobe", `protocol=${name}`)).toBe(expected);
      expect(evalSyncFfprobe(undefined, ["-hide_banner", flag, `protocol=${name}`])).toBe(expected);
    }
  });
}

it("keeps bare and filter help and unknown protocol fallback", () => {
  expect(evalSyncFfprobe(undefined, ["-h"])).toBe("Multimedia stream analyzer (safe-bash pure-AST engine)\nusage: ffprobe [options] input_file\n");
  expect(evalSyncFfprobe(undefined, ["-h", "filter=atempo"])).toContain("Filter atempo\n");
  for (const name of ["unknown", "constructor", "__proto__"]) {
    expect(evalSyncFfprobe(undefined, ["-h", `protocol=${name}`])).toBe(evalSyncFfprobe(undefined, ["-h"]));
  }
});

for (const maxOutputBytes of [pages.subfile.length, pages.subfile.length - 1]) {
  it(`bounds protocol help before writing (${maxOutputBytes} bytes) without consuming input`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "";
    let stderr = "";
    try {
      const result = await createFfprobeCommand({ limits: { maxOutputBytes } }).execute({
        args: ["-hide_banner", "-h", "protocol=subfile"], command: "ffprobe", cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: (async function* () { throw new Error("protocol help consumed stdin"); yield new Uint8Array(); })(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      if (maxOutputBytes === pages.subfile.length) {
        expect({ ...result, stdout, stderr }).toEqual({ exitCode: 0, stdout: pages.subfile, stderr: "" });
      } else {
        expect(result.exitCode).toBe(1);
        expect(stdout).toBe("");
        expect(stderr).toContain("maxOutputBytes");
      }
    } finally {
      await fs.destroy();
    }
  });
}
