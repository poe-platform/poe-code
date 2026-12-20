import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { expect, test } from "vitest";
import { createSvgoCommand } from "./index.js";

const source = "<svg><!-- remove --><text>é</text></svg>";
// Recorded SVGO 4.0.0 CLI file bytes, including its second data-URI encoding pass.
const cases = [
  [undefined, "<svg><text>é</text></svg>"],
  [
    "base64",
    "data:image/svg+xml;base64,ZGF0YTppbWFnZS9zdmcreG1sO2Jhc2U2NCxQSE4yWno0OGRHVjRkRDdEcVR3dmRHVjRkRDQ4TDNOMlp6ND0="
  ],
  [
    "enc",
    "data:image/svg+xml,data%3Aimage%2Fsvg%2Bxml%2C%253Csvg%253E%253Ctext%253E%25C3%25A9%253C%252Ftext%253E%253C%252Fsvg%253E"
  ],
  ["unenc", "data:image/svg+xml,data:image/svg+xml,<svg><text>é</text></svg>"]
] as const;

async function run(datauri: string | undefined, explicit: boolean, maxOutputBytes: number) {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/assets", { recursive: true });
    await writeFuseFile(fs, "/assets/a.svg", new TextEncoder().encode(source));
    await writeFuseFile(
      fs,
      "/svgo.config.mjs",
      new TextEncoder().encode("export default " + JSON.stringify({ datauri }))
    );
    let stdout = "",
      stderr = "";
    const result = await createSvgoCommand({ limits: { maxOutputBytes } }).execute({
      command: "svgo",
      args: ["-q", "assets/a.svg", ...(explicit ? ["--config", "svgo.config.mjs"] : [])],
      cwd: "/",
      env: {},
      fs,
      signal: new AbortController().signal,
      stdin: toByteSource(""),
      stdout: {
        async write(bytes) {
          stdout += new TextDecoder().decode(bytes);
        }
      },
      stderr: {
        async write(bytes) {
          stderr += new TextDecoder().decode(bytes);
        }
      }
    });
    return { ...result, stdout, stderr, file: await readFuseFile(fs, "/assets/a.svg") };
  } finally {
    await fs.destroy();
  }
}

for (const explicit of [false, true]) {
  test.each(cases)(
    `matches recorded %s config output (${explicit ? "explicit" : "discovered"}) at its byte limit`,
    async (datauri, output) => {
      const bytes = new TextEncoder().encode(output);
      expect(await run(datauri, explicit, bytes.length)).toEqual({
        exitCode: 0,
        stdout: "",
        stderr: "",
        file: bytes
      });
    }
  );
}

test.each(cases)(
  "rejects oversized %s config output before replacing the source",
  async (datauri, output) => {
    const result = await run(datauri, false, new TextEncoder().encode(output).length - 1);
    expect(result).toMatchObject({
      exitCode: 1,
      stdout: "",
      file: new TextEncoder().encode(source)
    });
    expect(result.stderr).toContain("output byte limit exceeded");
  }
);
