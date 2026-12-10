import { recordFileReads } from "../tests/support.js";
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { createGitCommand, createGitCommands, gitCommands } from './index.js';
import type { CommandContext, CommandDefinition } from 'safe-bash-contracts';

test('zero-argument factories run Rust Git against safe-fs', async () => {
  assert.equal(createGitCommands()[0]?.name, 'git');
  assert.equal(gitCommands().name, 'git-commands');
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo', {recursive:true});
  const command = createGitCommand();
  const run = async (args: string[], cwd='/repo') => {
    let stdout='', stderr='';
    const context = {command:'git', args, cwd, env:{}, fs: fs, signal:new AbortController().signal,
      stdin: (async function*(){})(), stdout: {async write(bytes: Uint8Array){stdout+=new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes: Uint8Array){stderr+=new TextDecoder().decode(bytes);}}} as CommandContext;
    const result=await command.execute(context);
    assert.equal(result.exitCode,0,stderr);
    return stdout;
  };
  await run(['init','-b','main']);
  await writeFuseFile(fs, '/repo/a',new TextEncoder().encode('one\n'));
  await run(['add','.']);
  const started = Math.floor(Date.now()/1000);
  await run(['commit','-m','first']);
  const recorded = Number((await run(['log','-1','--format=%at'])).trim());
  assert.ok(recorded >= started && recorded <= Math.floor(Date.now()/1000));
  assert.equal(await run(['rev-parse','--abbrev-ref','HEAD']),'main\n');
  await writeFuseFile(fs, '/repo/a',new TextEncoder().encode('two\n'));
  assert.match(await run(['diff']),/-one\n\+two\n/u);
  await run(['reset','--hard']);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/a')),'one\n');
});

test('resource exhaustion leaves safe-fs unchanged', async () => {
  const fs=createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/large',new Uint8Array(64));
  let stderr='';
  const result=await createGitCommand({limits:{maxBytes:32}}).execute({command:'git',args:['init'],cwd:'/',env:{},fs:fs,
    signal:new AbortController().signal,stdin:(async function*(){})(),stdout:{async write(){}},stderr:{async write(bytes:Uint8Array){stderr+=new TextDecoder().decode(bytes);}}} as CommandContext);
  assert.equal(result.exitCode,128);
  assert.match(stderr,/limit/u);
  assert.equal((await readFuseFile(fs, '/large')).length,64);
  await assert.rejects(statFusePath(fs, '/.git'));
});

test('HTTP is supplied explicitly by the host', async () => {
  const fs=createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo/.git',{recursive:true});
  await writeFuseFile(fs, '/repo/.git/HEAD',new TextEncoder().encode('ref: refs/heads/main\n'));
  await writeFuseFile(fs, '/repo/.git/config',new TextEncoder().encode('[remote "origin"]\nurl = https://git.example/repo.git\n'));
  let url='',stderr='';
  const result=await createGitCommand({http:async request=>{url=request.url;throw new Error('host denied network');}}).execute({command:'git',args:['fetch','--prune','origin','main'],cwd:'/repo',env:{},fs:fs,
    signal:new AbortController().signal,stdin:(async function*(){})(),stdout:{async write(){}},stderr:{async write(bytes:Uint8Array){stderr+=new TextDecoder().decode(bytes);}}} as CommandContext);
  assert.equal(result.exitCode,128);
  assert.match(url,/^https:\/\/git\.example\/repo\.git\/info\/refs/u);
  assert.match(stderr,/host denied network/u);
});

test('Git works with the Shell default device filesystem', async () => {
  const {createDeviceFuseFileSystem}=await import('@poe-code/safe-fs/core');
  const memory=createMemoryFuseFileSystem();
  await mkdirFusePath(memory, '/repo',{recursive:true});
  const fs=createDeviceFuseFileSystem(memory);
  let stderr='';
  const result=await createGitCommand().execute({command:'git',args:['init'],cwd:'/repo',env:{},fs: fs,signal:new AbortController().signal,
    stdin:(async function*(){})(),stdout:{async write(){}},stderr:{async write(bytes:Uint8Array){stderr+=new TextDecoder().decode(bytes);}}} as CommandContext);
  assert.equal(result.exitCode,0,stderr);
  assert.equal((await statFusePath(memory, '/repo/.git')).type,'directory');
});

test('cat-file and show preserve binary object bytes', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo', {recursive:true});
  const command = createGitCommand();
  const run = async (args: string[]) => {
    const chunks: Uint8Array[] = [];
    let stderr = '';
    const result = await command.execute({command:'git',args,cwd:'/repo',env:{},fs:fs,
      signal:new AbortController().signal,stdin:(async function*(){})(),
      stdout:{async write(bytes:Uint8Array){chunks.push(bytes.slice());}},
      stderr:{async write(bytes:Uint8Array){stderr+=new TextDecoder().decode(bytes);}}} as CommandContext);
    assert.equal(result.exitCode,0,stderr);
    return Uint8Array.from(chunks.flatMap(chunk=>Array.from(chunk)));
  };
  await run(['init']);
  const binary = Uint8Array.of(0,255,128,65,10);
  await writeFuseFile(fs, '/repo/binary',binary);
  const oid = new TextDecoder().decode(await run(['hash-object','-w','binary'])).trim();
  assert.deepEqual(await run(['cat-file','-p',oid]),binary);
  assert.deepEqual(await run(['show',oid]),binary);
  await run(['add','.']);
  await run(['commit','-m','binary']);
  assert.deepEqual(await run(['show','HEAD:binary']),binary);
});

test("extended porcelain and plumbing commands work over safe-fs WASM", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/repo", { recursive: true });
  const command = createGitCommand();
  const run = async (args: string[]) => {
    let stdout = "";
    let stderr = "";
    const result = await command.execute({
      command: "git",
      args,
      cwd: "/repo",
      env: {},
      fs: fs,
      signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    } as CommandContext);
    assert.equal(result.exitCode, 0, stderr);
    return stdout;
  };
  await run(["init"]);
  await run(["config", "user.name", "Safe Bash User"]);
  await run(["config", "user.email", "safe@example.com"]);
  await writeFuseFile(fs, "/repo/hello.txt", new TextEncoder().encode("Alpha line\nBeta line\n"));
  await run(["add", "hello.txt"]);
  await run(["commit", "-m", "initial commit"]);
  await run(["tag", "v0.1.0"]);

  assert.equal((await run(["describe", "--tags"])).trim(), "v0.1.0");
  assert.match(await run(["shortlog", "-sn"]), /Safe Bash User/u);
  assert.match(await run(["grep", "-n", "Beta"]), /hello\.txt:2:Beta line/u);
  assert.match(await run(["blame", "-L", "1,1", "hello.txt"]), /1\) Alpha line/u);

  await run(["notes", "add", "-m", "verified in wasm", "HEAD"]);
  assert.equal((await run(["notes", "show", "HEAD"])).trim(), "verified in wasm");
  assert.match(await run(["reflog", "show", "HEAD"]), /HEAD@\{0\}:/u);

  await writeFuseFile(fs, "/repo/extra.txt", new TextEncoder().encode("temporary\n"));
  await run(["add", "extra.txt"]);
  await run(["commit", "-m", "add extra"]);
  const patchFile = (await run(["format-patch", "-1"])).trim();
  assert.match(patchFile, /\.patch$/u);

  await run(["revert", "HEAD"]);
  await assert.rejects(statFusePath(fs, "/repo/extra.txt"));

  await run(["am", patchFile]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/repo/extra.txt")), "temporary\n");

  await run(["archive", "--prefix=dist/", "-o", "bundle.tar", "HEAD"]);
  assert.ok((await readFuseFile(fs, "/repo/bundle.tar")).length >= 1024);

  assert.match(await run(["fsck"]), /Checking object directories: 100%/u);
  assert.match(await run(["count-objects", "-v"]), /count:/u);
});

test('archive bytes and linked worktree state survive the WASM filesystem boundary', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo', { recursive: true });
  const command = createGitCommand();
  const run = async (args: string[], cwd = '/repo') => {
    const chunks: Uint8Array[] = [];
    let stderr = '';
    const result = await command.execute({ command: 'git', args, cwd, env: {}, fs: fs,
      signal: new AbortController().signal, stdin: (async function*(){})(),
      stdout: { async write(bytes: Uint8Array) { chunks.push(bytes.slice()); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as CommandContext);
    assert.equal(result.exitCode, 0, stderr);
    const output = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
    let offset = 0;
    for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.length; }
    return output;
  };
  const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
  await run(['init', '-b', 'main']);
  await mkdirFusePath(fs, '/repo/nested', { recursive: true });
  await writeFuseFile(fs, '/repo/nested/data', new Uint8Array([0, 255, 128, 10]));
  await run(['add', '.']);
  await run(['commit', '-m', 'binary']);
  const main = text(await run(['rev-parse', 'HEAD']));
  const archive = await run(['archive', 'HEAD']);
  await run(['archive', 'HEAD', '-o', '/output.tar']);
  assert.deepEqual(archive, await readFuseFile(fs, '/output.tar'));
  assert.equal(text(archive.slice(257, 262)), 'ustar');
  assert.deepEqual(archive.slice(512, 516), new Uint8Array([0, 255, 128, 10]));
  await run(['worktree', 'add', '/topic']);
  assert.deepEqual(await readFuseFile(fs, '/topic/nested/data'), new Uint8Array([0, 255, 128, 10]));
  assert.equal(text(await run(['rev-parse', 'HEAD'], '/topic')), main);
  await writeFuseFile(fs, '/topic/nested/data', new Uint8Array([1, 2, 3]));
  await run(['add', '.'], '/topic');
  await run(['commit', '-m', 'topic'], '/topic');
  assert.equal(text(await run(['rev-parse', 'HEAD'])), main);
  const topic = text(await run(['rev-parse', 'HEAD'], '/topic'));
  assert.notEqual(topic, main);
  assert.equal(text(await run(['rev-parse', 'topic'])), topic);
});

test('stdin reaches Git plumbing and commit messages without changing bytes', async () => {
  const fs=createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/repo',{recursive:true});
  const command=createGitCommand();
  const run=async(args:string[], input:Uint8Array=new Uint8Array())=>{
    let stdout='',stderr='';
    const result=await command.execute({command:'git',args,cwd:'/repo',env:{},fs: fs,signal:new AbortController().signal,
      stdin:(async function*(){yield input.slice(0,1);yield input.slice(1);})(),
      stdout:{async write(b:Uint8Array){stdout+=new TextDecoder().decode(b);}},stderr:{async write(b:Uint8Array){stderr+=new TextDecoder().decode(b);}}} as CommandContext);
    assert.equal(result.exitCode,0,stderr); return stdout;
  };
  const bytes=(s:string)=>new TextEncoder().encode(s);
  await run(['init','-b','main']);
  assert.equal(await run(['stripspace'],bytes('  foo  \n')),'  foo\n');
  const oid=(await run(['hash-object','-w','--stdin'],new Uint8Array([0,255,10]))).trim();
  await writeFuseFile(fs, '/repo/a',bytes('one\n')); await run(['add','.']); await run(['commit','-F','-'],bytes('from stdin\n'));
  assert.match(await run(['log','-1','--format=%B']),/from stdin/u);
  const tree=await run(['ls-tree','HEAD']); const treeOid=(await run(['mktree'],bytes(tree))).trim();
  assert.equal(await run(['ls-tree',treeOid]),tree);
  await run(['apply'],bytes('diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-one\n+two\n'));
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/a')),'two\n');
  assert.equal(oid,createHash('sha1').update(new Uint8Array([98,108,111,98,32,51,0,0,255,10])).digest('hex'));
  const head=(await run(['rev-parse','HEAD'])).trim();
  const tag=await run(['mktag'],bytes(`object ${head}\ntype commit\ntag v1\ntagger A <a@example.com> 1502484200 +0000\n\nmessage\n`));
  assert.equal(tag.trim().length,40);
});


test("git integrates with ssh-keygen, gpg, openssl, SSH transport, and hooks in safe-fs", async () => {
  const { createSshKeygenCommand } = await import(new URL("../../safe-bash-command-ssh/src/index.ts", import.meta.url).href);
  const { createGpgCommand } = await import(new URL("../../safe-bash-command-gpg/src/index.ts", import.meta.url).href);
  const { createOpensslCommand } = await import(new URL("../../safe-bash-command-openssl/src/index.ts", import.meta.url).href);

  const fs = createMemoryFuseFileSystem();
  const gitCmd = createGitCommand();
  const keygenCmd = createSshKeygenCommand();
  const ignoredGpgCmd = createGpgCommand();
  const opensslCmd = createOpensslCommand();

  const execCmd = async (def: CommandDefinition, args: string[], cwd = "/") => {
    let stdout = "", stderr = "";
    const ctx = {
      command: def.name,
      args,
      cwd,
      env: {},
      fs: fs,
      signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(b: Uint8Array) { stdout += new TextDecoder().decode(b); } },
      stderr: { async write(b: Uint8Array) { stderr += new TextDecoder().decode(b); } },
    } as CommandContext;
    const res = await def.execute(ctx);
    assert.equal(res.exitCode, 0, `${def.name} ${args.join(" ")} failed: ${stderr}`);
    return { stdout, stderr };
  };

  await execCmd(keygenCmd, ["-t", "ed25519", "-f", "/home/user/.ssh/id_ed25519", "-C", "alice@example.com", "-N", ""]);
  const pubKey = new TextDecoder().decode(await readFuseFile(fs, "/home/user/.ssh/id_ed25519.pub")).trim();
  await writeFuseFile(fs, "/home/user/.ssh/allowed_signers", new TextEncoder().encode(`alice@example.com ${pubKey}\n`));

  await mkdirFusePath(fs, "/remotes/github.com/org/demo.git", { recursive: true });
  await execCmd(gitCmd, ["init", "-b", "main"], "/remotes/github.com/org/demo.git");
  await execCmd(gitCmd, ["config", "user.name", "Alice"], "/remotes/github.com/org/demo.git");
  await execCmd(gitCmd, ["config", "user.email", "alice@example.com"], "/remotes/github.com/org/demo.git");
  await writeFuseFile(fs, "/remotes/github.com/org/demo.git/README.md", new TextEncoder().encode("# Demo\n"));
  await execCmd(gitCmd, ["add", "README.md"], "/remotes/github.com/org/demo.git");
  await execCmd(gitCmd, ["commit", "-m", "initial"], "/remotes/github.com/org/demo.git");

  await mkdirFusePath(fs, "/work", { recursive: true });
  await execCmd(gitCmd, ["clone", "git@github.com:org/demo.git", "/work/app"], "/work");
  await execCmd(gitCmd, ["config", "user.name", "Alice"], "/work/app");
  await execCmd(gitCmd, ["config", "user.email", "alice@example.com"], "/work/app");
  await execCmd(gitCmd, ["config", "gpg.format", "ssh"], "/work/app");
  await execCmd(gitCmd, ["config", "user.signingkey", "/home/user/.ssh/id_ed25519"], "/work/app");
  await execCmd(gitCmd, ["config", "gpg.ssh.allowedSignersFile", "/home/user/.ssh/allowed_signers"], "/work/app");

  await execCmd(opensslCmd, ["rand", "-hex", "-out", "/work/app/token.txt", "8"], "/work/app");
  await execCmd(gitCmd, ["add", "token.txt"], "/work/app");
  await execCmd(gitCmd, ["commit", "-S", "-m", "feat: signed ssh commit"], "/work/app");
  const verifyOut = await execCmd(gitCmd, ["verify-commit", "HEAD"], "/work/app");
  assert.match(verifyOut.stdout + verifyOut.stderr, /Good "git" signature for alice@example\.com/);
  await execCmd(gitCmd, ["push", "origin", "main"], "/work/app");
});

test('Rust WASM exposes corrected log, range, status and branch semantics', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo', { recursive: true });
  const command = createGitCommand();
  const run = async (args: string[]) => {
    let stdout = '', stderr = '';
    const result = await command.execute({ command: 'git', args, cwd: '/repo', env: {}, fs: fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    } as CommandContext);
    return { exitCode: result.exitCode, stdout, stderr };
  };
  assert.equal((await run(['init', '-b', 'main'])).exitCode, 0);
  for (const message of ['first', 'second']) {
    await writeFuseFile(fs, '/repo/a', new TextEncoder().encode(message + '\n'));
    assert.equal((await run(['add', '.'])).exitCode, 0);
    assert.equal((await run(['commit', '-m', message])).exitCode, 0);
  }
  const head = (await run(['rev-parse', 'HEAD'])).stdout.trim();
  assert.equal((await run(['log', '-1', '--pretty=oneline'])).stdout, `${head} second\n`);
  assert.equal((await run(['log', 'HEAD~1..HEAD', '--format=%B'])).stdout, 'second\n\n');
  assert.equal((await run(['status', '-sb'])).stdout, '## main\n');
  assert.equal((await run(['diff', 'HEAD~1..HEAD'])).exitCode, 0);
  assert.equal((await run(['branch', '-D', 'main'])).exitCode, 1);
  assert.equal((await run(['branch', '--show-current'])).stdout, 'main\n');
});

test("git log supports --decorate and repository-scoped snapshots skip sibling directories", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/repo", { recursive: true });
  await mkdirFusePath(fs, "/sibling", { recursive: true });
  await writeFuseFile(fs, "/sibling/untouched.bin", new Uint8Array([1, 2, 3, 4]));
  const readPaths = recordFileReads(fs);
  const command = createGitCommand();
  const run = async (args: string[]) => {
    let stdout = "", stderr = "";
    const result = await command.execute({
      command: "git",
      args,
      cwd: "/repo",
      env: {},
      fs: fs,
      signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    } as CommandContext);
    return { exitCode: result.exitCode, stdout, stderr };
  };
  assert.equal((await run(["init", "-b", "main"])).exitCode, 0);
  await writeFuseFile(fs, "/repo/file.txt", new TextEncoder().encode("v1\n"));
  assert.equal((await run(["add", "."])).exitCode, 0);
  assert.equal((await run(["commit", "-m", "init commit"])).exitCode, 0);
  assert.equal((await run(["tag", "v1.0.0"])).exitCode, 0);
  assert.equal((await run(["branch", "feature/demo"])).exitCode, 0);

  readPaths.length = 0;
  const decorated = await run(["log", "--graph", "--oneline", "--decorate", "--all"]);
  assert.equal(decorated.exitCode, 0, decorated.stderr);
  assert.match(decorated.stdout, /HEAD -> main/);
  assert.match(decorated.stdout, /tag: v1\.0\.0/);
  assert.match(decorated.stdout, /feature\/demo/);
  assert.ok(!readPaths.some(p => p.startsWith("/sibling")), "should not read sibling directories outside /repo");

  const fullDecorated = await run(["log", "-1", "--decorate=full", "--oneline"]);
  assert.equal(fullDecorated.exitCode, 0, fullDecorated.stderr);
  assert.match(fullDecorated.stdout, /HEAD -> refs\/heads\/main/);
  assert.match(fullDecorated.stdout, /tag: refs\/tags\/v1\.0\.0/);

  const formatD = await run(["log", "-1", "--format=%h%d %s"]);
  assert.equal(formatD.exitCode, 0, formatD.stderr);
  assert.match(formatD.stdout, /\(HEAD -> main.*\) init commit/);
  assert.deepEqual(await readFuseFile(fs, "/sibling/untouched.bin"), new Uint8Array([1, 2, 3, 4]));
});


test("git --version avoids reading working tree files and hex codec avoids per-byte string allocations", async () => {
  const { readFileSync } = await import("node:fs");
  const indexSource = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  assert.ok(!indexSource.includes("toString(16).padStart(2,"), "encode must avoid per-byte toString(16).padStart string concatenation");
  assert.ok(!indexSource.includes("Number.parseInt(hex.slice("), "decode must avoid per-byte hex.slice() allocations");

  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/repo", { recursive: true });
  await writeFuseFile(fs, "/repo/large.bin", new Uint8Array(512 * 1024));
  let readCount = 0;
  const origReaddir = fs.readdir;
  fs.readdir = async (...args) => {
    readCount++;
    return origReaddir(...args);
  };
  const cmd = createGitCommand();
  let stdout = "";
  const res = await cmd.execute({
      command: "git",
    args: ["--version"],
    cwd: "/repo",
    env: {},
    fs: fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write() {} },
  } as CommandContext);
  assert.equal(res.exitCode, 0);
  assert.match(stdout, /^git version /);
  assert.equal(readCount, 0, "git --version must not traverse the filesystem");
});

test("git init scopes to target directory and git status skips nested git repositories", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/workspace/run-22", { recursive: true });
  await mkdirFusePath(fs, "/workspace/run-23", { recursive: true });
  const readPaths = recordFileReads(fs);
  const cmd = createGitCommand();
  const run = async (cwd: string, args: string[]) => {
    let stdout = "";
    let stderr = "";
    const res = await cmd.execute({
      command: "git",
      args,
      cwd,
      env: {},
      fs: fs,
      signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(b: Uint8Array) { stdout += new TextDecoder().decode(b); } },
      stderr: { async write(b: Uint8Array) { stderr += new TextDecoder().decode(b); } },
    } as CommandContext);
    return { exitCode: res.exitCode, stdout, stderr };
  };

  assert.equal((await run("/workspace", ["init", "-b", "main"])).exitCode, 0);
  assert.equal((await run("/workspace/run-22", ["init", "-b", "main"])).exitCode, 0);
  await writeFuseFile(fs, "/workspace/run-22/huge.bin", new Uint8Array([9, 8, 7, 6]));

  readPaths.length = 0;
  const initRes = await run("/workspace/run-23", ["init", "-b", "main"]);
  assert.equal(initRes.exitCode, 0, initRes.stderr);
  assert.ok(
    !readPaths.includes("/workspace/run-22/huge.bin"),
    "git init in /workspace/run-23 must not read sibling /workspace/run-22/huge.bin",
  );

  await mkdirFusePath(fs, "/workspace/run-24", { recursive: true });
  readPaths.length = 0;
  const statusRes = await run("/workspace/run-24", ["status", "--short", "--branch"]);
  assert.equal(statusRes.exitCode, 0, statusRes.stderr);
  assert.ok(
    !readPaths.includes("/workspace/run-22/huge.bin"),
    "git status in parent /workspace must skip files inside nested repo /workspace/run-22",
  );
  assert.deepEqual(await readFuseFile(fs, "/workspace/run-22/huge.bin"), new Uint8Array([9, 8, 7, 6]));
});


test("consecutive git commands reuse the compiled module and release their WASM instances", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/repo", { recursive: true });
  await writeFuseFile(fs, "/repo/README.md", new TextEncoder().encode("# Demo\n"));
  const cmd = createGitCommand();
  const run = async (args: string[]) => {
    let stdout = "";
    let stderr = "";
    const res = await cmd.execute({
      command: "git",
      args,
      cwd: "/repo",
      env: {},
      fs: fs,
      signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(b: Uint8Array) { stdout += new TextDecoder().decode(b); } },
      stderr: { async write(b: Uint8Array) { stderr += new TextDecoder().decode(b); } },
    } as CommandContext);
    return { exitCode: res.exitCode, stdout, stderr };
  };

  // Compile the default module before observing subsequent instances.
  assert.equal((await run(["init", "-b", "main"])).exitCode, 0);

  const origInstance = WebAssembly.Instance;
  let instanceCount = 0;
  const modules = new Set<WebAssembly.Module>();
  WebAssembly.Instance = new Proxy(origInstance, {
    construct(target, argArray, newTarget) {
      instanceCount++;
      modules.add(argArray[0]);
      return Reflect.construct(target, argArray, newTarget);
    },
  });
  try {
    assert.equal((await run(["config", "user.email", "dev@example.com"])).exitCode, 0);
    assert.equal((await run(["config", "user.name", "Dev"])).exitCode, 0);
    assert.equal((await run(["add", "README.md"])).exitCode, 0);
    assert.equal((await run(["commit", "-m", "initial"])).exitCode, 0);
    const status = await run(["status", "--short"]);
    assert.deepEqual(status, { exitCode: 0, stdout: "", stderr: "" });
    assert.equal(instanceCount, 5, "completed commands must release their WASM instances");
    assert.equal(modules.size, 1, "commands must reuse one compiled WASM module");
  } finally {
    WebAssembly.Instance = origInstance;
  }
});
