import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import {
  createCommandArguments,
  dirname,
  mkdirFusePath,
  readFuseFile,
  statFusePath,
  toByteSource,
  writeFuseFile
} from "safe-bash-contracts";
import { expect, test } from "vitest";
import { createSvgoCommand } from "./index.js";

const cwd = "/project/nested";
const source = "<svg/>";
const files = ["assets/a.svg", "assets/sub/b.svg", "assets/skip.svg", "assets/readme.txt", "other.svg"];
const config = `export default {plugins:[{name:"input-path",fn(root,params,info){
  root.children[0].attributes["data-path"]=info.path;
}}]};`;

async function run(args: string[], maxEntries = 100) {
  const fs = createMemoryFuseFileSystem();
  for (const name of files) {
    await mkdirFusePath(fs, dirname(`${cwd}/${name}`), { recursive: true });
    await writeFuseFile(fs, `${cwd}/${name}`, new TextEncoder().encode(source));
  }
  await writeFuseFile(fs, `${cwd}/svgo.config.mjs`, new TextEncoder().encode(config));
  let stdout = "", stderr = "";
  const result = await createSvgoCommand({ limits: { maxEntries } }).execute({
    command: "svgo",
    args: createCommandArguments(["-q", ...args]).args,
    cwd,
    env: {},
    fs,
    signal: new AbortController().signal,
    stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  return { ...result, stdout, stderr, fs };
}

// SVGO 4.0.0 coa.js resolves directory discoveries, but passes explicit file
// arguments unchanged to plugins. All paths here belong to the virtual cwd.
test.each([
  { args: ["-f", "assets", "-r"], recursive: true },
  { args: ["-f", "./assets", "-r"], recursive: true },
  { args: ["-f", "../nested/assets", "-r"], recursive: true },
  { args: ["-f", "assets"], recursive: false },
  { args: ["assets"], recursive: false },
  { args: ["assets", "-r"], recursive: true },
  { args: ["-i", "assets", "-r"], recursive: true }
])("directory plugins receive absolute virtual paths: $args", async ({ args, recursive }) => {
  const result = await run([...args, "--exclude", "^skip"]);
  try {
    expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    for (const name of files) {
      const selected = name === "assets/a.svg" || (recursive && name === "assets/sub/b.svg");
      expect(new TextDecoder().decode(await readFuseFile(result.fs, `${cwd}/${name}`)))
        .toBe(selected ? `<svg data-path="${cwd}/${name}"/>` : source);
    }
    expect(new TextDecoder().decode(await readFuseFile(result.fs, `${cwd}/svgo.config.mjs`))).toBe(config);
  } finally {
    await result.fs.destroy();
  }
});

test.each([
  ["assets/a.svg"], ["-i", "assets/a.svg"], ["./assets/a.svg"], ["-i", "./assets/a.svg"]
])("explicit files preserve their plugin path spelling: %j", async (...args) => {
  const result = await run(args);
  try {
    expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    for (const name of files) {
      expect(new TextDecoder().decode(await readFuseFile(result.fs, `${cwd}/${name}`)))
        .toBe(name === "assets/a.svg" ? `<svg data-path="${args.at(-1)}"/>` : source);
    }
  } finally {
    await result.fs.destroy();
  }
});

test("absolute plugin paths preserve relative output mapping and basename exclusions", async () => {
  const result = await run(["-f", "./assets", "-r", "-o", "out", "--exclude", "^skip"]);
  try {
    expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    for (const name of files)
      expect(new TextDecoder().decode(await readFuseFile(result.fs, `${cwd}/${name}`))).toBe(source);
    for (const name of ["a.svg", "sub/b.svg"])
      expect(new TextDecoder().decode(await readFuseFile(result.fs, `${cwd}/out/${name}`)))
        .toBe(`<svg data-path="${cwd}/assets/${name}"/>`);
    for (const name of ["skip.svg", "readme.txt"])
      await expect(statFusePath(result.fs, `${cwd}/out/${name}`)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await result.fs.destroy();
  }
});

test("directory discovery limits still reject before changing any input", async () => {
  const result = await run(["-f", "assets", "-r"], 1);
  try {
    expect(result).toMatchObject({ exitCode: 1, stdout: "" });
    expect(result.stderr).toContain("EFBIG");
    for (const name of files)
      expect(new TextDecoder().decode(await readFuseFile(result.fs, `${cwd}/${name}`))).toBe(source);
  } finally {
    await result.fs.destroy();
  }
});
