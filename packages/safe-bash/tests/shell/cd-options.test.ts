import { recordedNative } from "../helpers/recorded-native.js";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";

import { test } from "node:test";
import { Shell, createMemoryFuseFileSystem, FsError, agentCommands } from "../../src/index.js";

// GNU Bash 5.3, LC_ALL=C.
const cdHelp = [
  "cd: cd [-L|[-P [-e]]] [-@] [dir]",
  "    Change the shell working directory.",
  "    ",
  "    Change the current directory to DIR.  The default DIR is the value of the",
  '    HOME shell variable. If DIR is "-", it is converted to $OLDPWD.',
  "    ",
  "    The variable CDPATH defines the search path for the directory containing",
  "    DIR.  Alternative directory names in CDPATH are separated by a colon (:).",
  "    A null directory name is the same as the current directory.  If DIR begins",
  "    with a slash (/), then CDPATH is not used.",
  "    ",
  "    If the directory is not found, and the shell option `cdable_vars' is set,",
  "    the word is assumed to be  a variable name.  If that variable has a value,",
  "    its value is used for DIR.",
  "    ",
  "    Options:",
  "      -L\tforce symbolic links to be followed: resolve symbolic",
  "    \t\tlinks in DIR after processing instances of `..'",
  "      -P\tuse the physical directory structure without following",
  "    \t\tsymbolic links: resolve symbolic links in DIR before",
  "    \t\tprocessing instances of `..'",
  "      -e\tif the -P option is supplied, and the current working",
  "    \t\tdirectory cannot be determined successfully, exit with",
  "    \t\ta non-zero status",
  "      -@\ton systems that support it, present a file with extended",
  "    \t\tattributes as a directory containing the file attributes",
  "    ",
  "    The default is to follow symbolic links, as if `-L' were specified.",
  "    `..' is processed by removing the immediately previous pathname component",
  "    back to a slash or the beginning of DIR.",
  "    ",
  "    Exit Status:",
  "    Returns 0 if the directory is changed, and if $PWD is set successfully when",
  "    -P is used; non-zero otherwise.",
  "",
].join("\n");

for (const command of ["cd --help", "builtin cd --help", "command cd --help", "cd -P --help", "cd -LP --help ignored extra"]) {
  test(`${command} prints Bash help without changing directory state`, async context => {
    const { fs, shell } = await fixture();
    context.after(() => shell.dispose());
    await shell.exec(":");
    const lookup = fs.lookup;
    fs.lookup = (...args) => { assert.equal(new TextDecoder().decode(args[1]), "work", "cd help must not look up a target"); return lookup(...args); };
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdoutBytes, new TextEncoder().encode(cdHelp));
    const state = await shell.exec('printf "%s|%s|" "$PWD" "$OLDPWD"; pwd');
    assert.equal(state.stdout, "/work|/search/link|/work\n");
    assert.equal(state.stderr, "");
  });
}

test("cd treats --help after -- as a directory name", async context => {
  const { fs, shell } = await fixture();
  context.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work/--help");
  const result = await shell.exec("cd -- --help; pwd");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "/work/--help\n");
  assert.equal(result.stderr, "");
});

test("cd does not recognize --help after a directory operand", async context => {
  const { shell } = await fixture();
  context.after(() => shell.dispose());
  const result = await shell.exec("cd dir --help");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "cd: too many arguments\n");
});

for (const command of ["cd", "cd -P --", "command cd", "builtin cd"]) {
  for (const [operand, status, destination, diagnostic] of [
    ["$'\\xff'", 1, "/start", "shell: line 1: cd: $'\\377': No such file or directory\n"],
    ["'�'", 0, "/start/�", ""],
    ["$'\\xef\\xbf\\xbd'", 0, "/start/�", ""],
  ] as const) {
    test(`${command} preserves the directory identity of ${operand}`, async context => {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/start/�", { recursive: true });
      const shell = new Shell({ fs: fs, cwd: "/start", env: { LC_ALL: "C", OLDPWD: "/previous" } }).use(agentCommands());
      context.after(() => shell.dispose());
      const result = await shell.exec(`${command} ${operand}; printf '%s|%s|%s|' "$?" "$PWD" "$OLDPWD"; pwd -P`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, `${status}|${destination}|${status ? "/previous" : "/start"}|${destination}\n`);
      assert.equal(result.stderr, diagnostic);
    });
  }
}

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/dir/child", { recursive: true });
  await mkdirFusePath(fs, "/work/-P");
  await mkdirFusePath(fs, "/search", { recursive: true });
  await symlinkFusePath(fs, "/work/dir/child", "/search/link");
  await symlinkFusePath(fs, "dir/child", "/work/link");
  const shell = new Shell({ fs: fs, cwd: "/work", env: { HOME: "/work/link", OLDPWD: "/search/link" } }).use(agentCommands());
  return { fs, shell };
}

for (const remove of ["rmdir ../d", 'rm -rf "$PWD"']) {
  for (const cd of ["cd ..", "cd -L .."]) {
    test(`${cd} leaves a current directory removed by ${remove}`, async context => {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/work");
      const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
      context.after(() => shell.dispose());
      const result = await shell.exec(`mkdir d; cd d; ${remove}; ${cd}; echo "$? $PWD"; pwd; echo recovered > result; cat result; echo "$OLDPWD"`);
      assert.equal(result.stdout, "0 /work\n/work\nrecovered\n/work/d\n");
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
    });
  }
}

for (const option of ["", "-L", "-P"]) {
  for (const operand of ["''", '"$empty"', "-- ''"]) {
    test(`cd ${option} ${operand} rejects an explicit empty directory`, async context => {
      const { shell } = await fixture();
      context.after(() => shell.dispose());
      const result = await shell.exec(`OLDPWD=sentinel; empty=''; cd ${option} ${operand}; printf '%s|%s|%s|' "$?" "$PWD" "$OLDPWD"; pwd -P`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, "1|/work|sentinel|/work\n");
      assert.equal(result.stderr, "shell: line 1: cd: null directory\n");
    });
  }
  for (const operand of [".", ""]) {
    test(`cd ${option} with ${operand || "no operand"} still succeeds`, async context => {
      const { shell } = await fixture();
      context.after(() => shell.dispose());
      const result = await shell.exec(`OLDPWD=sentinel; cd ${option} ${operand}; printf '%s|%s|%s' "$?" "$PWD" "$OLDPWD"`);
      const destination = operand === "." ? "/work" : option === "-P" ? "/work/dir/child" : "/work/link";
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, `0|${destination}|/work`);
      assert.equal(result.stderr, "");
    });
  }
}

for (const [setup, command, stdout, stderr] of [
  ["dest=dir", "cd dest", "1|/work|/search/link", "shell: line 1: cd: dest: No such file or directory\n"],
  ["shopt -s cdable_vars; dest=dir", "cd dest", "dir\n0|/work/dir|/work", ""],
  ["shopt -s cdable_vars; dir=link", "cd dir", "0|/work/dir|/work", ""],
  ["shopt -s cdable_vars; link=dir; CDPATH=/search", "cd link", "/search/link\n0|/search/link|/work", ""],
  ["shopt -s cdable_vars; dest=only; CDPATH=/search", "cd dest", "1|/work|/search/link", "shell: line 1: cd: dest: No such file or directory\n"],
  ["shopt -s cdable_vars; dest=link", "cd -L dest", "link\n0|/work/link|/work", ""],
  ["shopt -s cdable_vars; dest=link", "cd -P dest", "link\n0|/work/dir/child|/work", ""],
  ["shopt -s cdable_vars; cd link; dest=..", "cd -L dest", "..\n0|/work|/work/link", ""],
  ["shopt -s cdable_vars; cd link; dest=..", "cd -P dest", "..\n0|/work/dir|/work/link", ""],
  ["shopt -s cdable_vars; dest=/work/dir", "cd dest", "/work/dir\n0|/work/dir|/work", ""],
  ["shopt -s cdable_vars; dest=missing", "cd dest", "1|/work|/search/link", "shell: line 1: cd: dest: No such file or directory\n"],
  ["shopt -s cdable_vars; dest=other; other=dir", "cd dest", "1|/work|/search/link", "shell: line 1: cd: dest: No such file or directory\n"],
  ["shopt -s cdable_vars; dest=", "cd dest", "\n0|/work|/work", ""],
  ["shopt -s cdable_vars; declare -a dest=(dir)", "cd dest", "dir\n0|/work/dir|/work", ""],
  ["shopt -s cdable_vars; dest=dir; declare -n ref=dest", "cd ref", "dir\n0|/work/dir|/work", ""],
  ["shopt -s cdable_vars; dest=dir; shopt -u cdable_vars", "cd dest", "1|/work|/search/link", "shell: line 1: cd: dest: No such file or directory\n"],
] as const) {
  test(`cdable_vars: ${setup}; ${command}`, async context => {
    const { fs, shell } = await fixture();
    context.after(() => shell.dispose());
    await mkdirFusePath(fs, "/search/only");
    const result = await shell.exec(`${setup}; ${command}; printf '%s|%s|%s' "$?" "$PWD" "$OLDPWD"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, stderr);
  });
}

test("cdable_vars survives serialized sessions and remains local to subshells", async context => {
  const { shell } = await fixture();
  context.after(() => shell.dispose());
  const enabled = await shell.exec("shopt -s cdable_vars; dest=dir", { onState() {} });
  assert.equal(enabled.exitCode, 0, enabled.stderr);
  assert.equal(enabled.state?.options?.cdable_vars, true);
  const bashopts = enabled.state?.variables?.BASHOPTS;
  assert.equal(typeof bashopts, "string");
  assert.ok(typeof bashopts === "string" && bashopts.split(":").includes("cdable_vars"));
  const restored = await shell.exec('(shopt -u cdable_vars); shopt -q cdable_vars && cd dest', {
    state: JSON.parse(JSON.stringify(enabled.state)),
  });
  assert.equal(restored.exitCode, 0, restored.stderr);
  assert.equal(restored.stdout, "dir\n");
});

test("cdable_vars fallback shares the directory lookup probe budget", async context => {
  const { shell } = await fixture();
  context.after(() => shell.dispose());
  const result = await shell.exec('shopt -s cdable_vars; dest=dir; cd dest; printf "%s|%s" "$?" "$PWD"', {
    limits: { maxCdProbes: 1 },
  });
  assert.equal(result.stdout, "1|/work");
  assert.equal(result.stderr, "shell: line 1: cd: probe limit exceeded\n");
});

for (const [before, command, destination, stack] of [
  ["", "cd dir", "/work/dir", "/work/dir\n"],
  ["", "cd -P link", "/work/dir/child", "/work/dir/child\n"],
  ["", "pushd dir", "/work/dir", "/work/dir\n"],
  ["pushd -n /work/dir >/dev/null;", "pushd", "/work/dir", "/work/dir\n/work\n"],
  ["pushd -n /work/dir >/dev/null;", "popd", "/work/dir", "/work/dir\n/work/dir\n"],
] as const) {
  for (const binding of ["OLDPWD", "PWD", "OLDPWD PWD"]) {
    test(`${command} changes directory despite readonly ${binding}`, async context => {
      const { fs, shell } = await fixture();
      context.after(() => shell.dispose());
      await writeFuseFile(fs, `${destination}/marker`, new TextEncoder().encode("entered\n"));
      const result = await shell.exec(`${before} readonly ${binding}; ${command}; printf 'rc=%s|%s|%s\\n' "$?" "$PWD" "$OLDPWD"; pwd; pwd -P; cat marker; dirs -l -p`);
      assert.equal(result.exitCode, 0);
      const pwd = binding === "OLDPWD" ? destination : "/work";
      const oldpwd = binding === "PWD" ? "/work" : "/search/link";
      assert.equal(result.stdout, `rc=1|${pwd}|${oldpwd}\n${destination}\n${destination}\nentered\n${stack}`);
      assert.equal(result.stderr, binding.split(" ").map(name => `shell: line 1: ${name}: readonly variable\n`).join(""));
    });
  }
}

test("cd updates PWD when unsetting readonly OLDPWD fails", async context => {
  const { shell } = await fixture();
  context.after(() => shell.dispose());
  const result = await shell.exec('unset PWD; readonly OLDPWD; cd dir; printf "%s|%s|%s|" "$?" "$PWD" "$OLDPWD"; pwd');
  assert.equal(result.stdout, "1|/work/dir|/search/link|/work/dir\n");
  assert.equal(result.stderr, "shell: line 1: OLDPWD: readonly variable\n");
});

test("cd to a missing directory fails before readonly variable updates", async context => {
  const { shell } = await fixture();
  context.after(() => shell.dispose());
  const result = await shell.exec('readonly PWD OLDPWD; cd missing; printf "%s|%s|%s|" "$?" "$PWD" "$OLDPWD"; pwd');
  assert.equal(result.stdout, "1|/work|/search/link|/work\n");
  assert.equal(result.stderr, "shell: line 1: cd: missing: No such file or directory\n");
});

for (const [before, command, previous, destination] of [
  ["", "cd dir", "/work", "/work/dir"],
  ["", "cd -P link", "/work", "/work/dir/child"],
  ["", "pushd dir >/dev/null", "/work", "/work/dir"],
  ["pushd dir >/dev/null;", "popd >/dev/null", "/work/dir", "/work"],
] as const) {
  for (const [setup, pwdFlag, oldpwdFlag] of [
    [":", "-x", "-x"],
    ["export -n PWD OLDPWD", "--", "--"],
    ["export -n PWD", "--", "-x"],
    ["export -n OLDPWD", "-x", "--"],
    ["unset OLDPWD", "-x", "--"],
    ["export -n PWD OLDPWD; export PWD OLDPWD", "-x", "-x"],
  ] as const) {
    test(`${command} preserves export attributes after ${setup}`, async context => {
      const { shell } = await fixture();
      context.after(() => shell.dispose());
      const result = await shell.exec(`${before} ${setup}; ${command}; declare -p PWD OLDPWD`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `declare ${pwdFlag} PWD="${destination}"\ndeclare ${oldpwdFlag} OLDPWD="${previous}"\n`);
    });
  }
}

for (const [before, command, previous, destination] of [
  ["", "cd dir", "/work", "/work/dir"],
  ["", "cd -P link", "/work", "/work/dir/child"],
  ["", "pushd dir >/dev/null", "/work", "/work/dir"],
  ["pushd dir >/dev/null;", "popd >/dev/null", "/work/dir", "/work"],
] as const) {
  for (const [assignment, oldpwd] of [
    [":", previous], ["PWD=changed", "changed"], ["PWD=''", ""], ["unset PWD", "unset"],
  ] as const) {
    test(`${command} copies the previous PWD binding after ${assignment}`, async context => {
      const { shell } = await fixture();
      context.after(() => shell.dispose());
      const result = await shell.exec(`${before} ${assignment}; ${command}; printf '%s|%s|%s|' "$?" "$PWD" "\${OLDPWD-unset}"; pwd -P`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `0|${destination}|${oldpwd}|${destination}\n`);
    });
  }
}

test("cd preserves bytes from the previous PWD binding", async context => {
  const { shell } = await fixture();
  context.after(() => shell.dispose());
  const result = await shell.exec("PWD=$'\\377'; cd dir; printf '%s' \"$OLDPWD\"");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(result.stdoutBytes, Uint8Array.of(255));
});

for (const [setup, flag] of [["export OLDPWD", "-x"], ["export -n OLDPWD", "--"]]) {
  test(`cd with unset PWD preserves OLDPWD attributes after ${setup}`, async context => {
    const { shell } = await fixture();
    context.after(() => shell.dispose());
    const result = await shell.exec(`${setup}; unset PWD; cd dir; declare -p OLDPWD`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `declare ${flag} OLDPWD\n`);
  });
}

for (const [option, expected] of [["-P", "dir"], ["-L", "linkdir"]]) {
  test(`cd ${option} accepts the reported symlink operand`, async context => {
    const { shell } = await fixture();
    context.after(() => shell.dispose());
    const result = await shell.exec(`ln -s dir linkdir; cd ${option} linkdir; printf %s "\${PWD##*/}"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  });
}

for (const [options, expected] of [
  ["", "/work/link"], ["-L", "/work/link"], ["-P", "/work/dir/child"],
  ["-L -P", "/work/dir/child"], ["-P -L", "/work/link"],
  ["-LP", "/work/dir/child"], ["-PL", "/work/link"],
  ["-e", "/work/link"], ["-Pe", "/work/dir/child"],
  ["-eP", "/work/dir/child"], ["-P -e", "/work/dir/child"],
  ["-PeL", "/work/link"], ["-LeP", "/work/dir/child"],
] as const) {
  test(`cd ${options} publishes the selected path and preserves OLDPWD`, async context => {
    const { shell } = await fixture();
    context.after(() => shell.dispose());
    const result = await shell.exec(`cd ${options} link && printf '%s|%s|' "$PWD" "$OLDPWD"; pwd -P`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${expected}|/work|/work/dir/child\n`);
  });
}

for (const [script, expected] of [
  ["cd -L link/..", "/work"],
  ["cd -P link/..", "/work/dir"],
  ["cd -e dir", "/work/dir"],
  ["cd -Pe link/..", "/work/dir"],
  ["cd link; cd -L ..", "/work"],
  ["cd link; cd -P ..", "/work/dir"],
  ["cd -L link/../-P", "/work/-P"],
  ["cd -P link; cd ../..", "/work"],
] as const) {
  test(`${script} resolves parents in the selected mode`, async context => {
    const { shell } = await fixture();
    context.after(() => shell.dispose());
    const result = await shell.exec(`${script}; printf '%s|%s|' "$?" "$PWD"; pwd -P`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `0|${expected}|${expected}\n`);
  });
}

for (const [script, expected] of [
  ["set -P; cd link; cd ..", "/work/dir"],
  ["set -o physical; cd link; cd ..", "/work/dir"],
  ["set -P; set +P; cd link; cd ..", "/work"],
  ["set -o physical; set +o physical; cd link; cd ..", "/work"],
  ["set -P; cd -L link/..", "/work"],
  ["set -P; cd -PL link/..", "/work"],
  ["set -P; cd -LP link/..", "/work/dir"],
  ["set +P; cd -P link/..", "/work/dir"],
  ["cd link; set -P; cd ..", "/work/dir"],
  ["set -P; cd -L link; cd ..", "/work/dir"],
  ["set -P; cd", "/work/dir/child"],
  ["set -P; pushd link >/dev/null; cd ..", "/work/dir"],
  ["set -P; pushd -n link >/dev/null; popd >/dev/null; cd ..", "/work/dir"],
  ["set -P; (set +P); cd link/..", "/work/dir"],
  ["set -P; f() { local -; set +P; }; f; cd link/..", "/work/dir"],
  ["f() { local -; set -P; }; f; cd link/..", "/work"],
] as const) {
  test(`${script} honors the physical shell option`, async context => {
    const { shell } = await fixture();
    context.after(() => shell.dispose());
    const result = await shell.exec(`${script}; printf '%s|%s|' "$?" "$PWD"; pwd -P`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `0|${expected}|${expected}\n`);
  });
}

test("physical option reporting and predicates follow enable and disable", async context => {
  const { shell } = await fixture();
  context.after(() => shell.dispose());
  const source = `
    for setting in -P +P '-o physical' '+o physical'; do
      set $setting
      [[ -o physical ]]; printf '%s|' "$?"
      test -o physical; printf '%s|' "$?"
      shopt -qo physical; printf '%s|' "$?"
      case $- in *P*) printf 'on|' ;; *) printf 'off|' ;; esac
      case :$SHELLOPTS: in *:physical:*) printf 'on|' ;; *) printf 'off|' ;; esac
      set -o | while read name value; do
        if [[ $name == physical ]]; then printf '%s|' "$value"; fi
      done
      set +o | while read command flag name; do
        if [[ $name == physical ]]; then printf '%s\\n' "$flag"; fi
      done
    done
  `;
  const result = await shell.exec(source);
  const native = recordedNative(import.meta.url, 0, "/bin/bash", ["--noprofile", "--norc", "-c", source], {
    cwd: "/", env: { PATH: "/usr/bin:/bin", LC_ALL: "C" }, timeout: 2000,
  });
  assert.equal(native.error, undefined);
  assert.equal(native.signal, null);
  assert.equal(result.exitCode, native.status);
  assert.deepEqual(result.stdoutBytes, new Uint8Array(native.stdout));
  assert.deepEqual(result.stderrBytes, new Uint8Array(native.stderr));
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "0|0|0|on|on|on|-o\n1|1|1|off|off|off|+o\n".repeat(2));
});

for (const script of [
  'set -P; (cd link/..; pwd -P)',
  'set -P; printf "%s\\n" "$(cd link/..; pwd -P)"',
  "bash -P -c 'cd link/..; pwd -P'",
  "bash -o physical -c 'cd link/..; pwd -P'",
  "sh -P -c 'cd link/..; pwd -P'",
  "shopt -so physical; cd link/..; pwd -P",
]) {
  test(`${script} propagates physical mode`, async context => {
    const { shell } = await fixture();
    context.after(() => shell.dispose());
    const result = await shell.exec(script);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "/work/dir\n");
  });
}

for (const [script, expected] of [
  ["cd -P", "|/work/dir/child"],
  ["cd -L", "|/work/link"],
  ["cd -P -", "/search/link\n|/work/dir/child"],
  ["CDPATH=/search cd -P link", "/search/link\n|/work/dir/child"],
  ["CDPATH=/search/ cd -P link", "/search/link\n|/work/dir/child"],
  ["CDPATH=/search// cd -P link", "/search//link\n|/work/dir/child"],
  ["CDPATH=../search cd -P link", "../search/link\n|/work/dir/child"],
  ["CDPATH=. cd -P link", "./link\n|/work/dir/child"],
  ["OLDPWD=link cd -P -", "link\n|/work/dir/child"],
  // Preserve the existing Bash 5.3 CDPATH search for relative OLDPWD.
  ["CDPATH=/search OLDPWD=link cd -P -", "/search/link\n|/work/dir/child"],
  ["CDPATH=/search OLDPWD=link cd -L -", "/search/link\n|/search/link"],
  ["OLDPWD=/search//link/. cd -L -", "/search//link/.\n|/search/link"],
  ["CDPATH=/search cd -L link", "/search/link\n|/search/link"],
  ["cd -P -- -P", "|/work/-P"],
  ["cd -- -P", "|/work/-P"],
  ["pushd -- -P >/dev/null", "|/work/-P"],
] as const) {
  test(`${script} retains operand and search behavior`, async context => {
    const { shell } = await fixture();
    context.after(() => shell.dispose());
    const result = await shell.exec(`${script} && printf '|%s' "$PWD"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  });
}

for (const [variable, command] of [["HOME", "cd"], ["OLDPWD", "cd -"]]) {
  for (const [cdpath, destination, printed] of [
    ["missing:/search", "/search", "/search\n"],
    ["missing", "/work", variable === "OLDPWD" ? "\n" : ""],
    ["", "/work", variable === "OLDPWD" ? "\n" : ""],
  ]) {
    test(`${command} with empty ${variable} searches CDPATH=${cdpath} in Bash 5.3`, async context => {
      const { shell } = await fixture();
      context.after(() => shell.dispose());
      const result = await shell.exec(`${variable}=; CDPATH=${cdpath}; ${command}; printf '%s|%s|%s' "$?" "$PWD" "$OLDPWD"`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `${printed}0|${destination}|/work`);
    });
  }
}

for (const [script, status, diagnostic] of [
  ["cd -P link dir", 1, "cd: too many arguments\n"],
  ["cd link -P", 1, "cd: too many arguments\n"],
  ["cd -Z link", 2, "shell: line 1: cd: -Z: invalid option\ncd: usage: cd [-L|[-P [-e]]] [-@] [dir]\n"],
  ["cd -eZ link", 2, "shell: line 1: cd: -Z: invalid option\ncd: usage: cd [-L|[-P [-e]]] [-@] [dir]\n"],
  ["unset HOME; cd -P", 1, "cd: HOME not set\n"],
  ["unset OLDPWD; cd -L -", 1, "cd: OLDPWD not set\n"],
] as const) {
  test(`${script} fails before filesystem lookup or state changes`, async context => {
    const { fs, shell } = await fixture();
    context.after(() => shell.dispose());
    await shell.exec(":");
    const lookup = fs.lookup;
    fs.lookup = (...args) => { assert.equal(new TextDecoder().decode(args[1]), "work", "invalid cd arguments must not look up a target"); return lookup(...args); };
    const result = await shell.exec(`${script}; printf '%s|%s' "$?" "$PWD"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, diagnostic);
    assert.equal(result.stdout, `${status}|/work`);
  });
}

for (const [prefix, oldpwd] of [["PWD=x OLDPWD=y", "x"], ["OLDPWD=x", "/work"], ["PWD=x", "x"]]) {
  test(`cd publishes directory bindings after ${prefix}`, async context => {
    const { shell } = await fixture();
    context.after(() => shell.dispose());
    const result = await shell.exec(`OLDPWD=sentinel; ${prefix} cd dir; printf '%s|%s|%s|' "$?" "$PWD" "$OLDPWD"; pwd -P`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `0|/work/dir|${oldpwd}|/work/dir\n`);
  });

  test(`failed cd restores directory bindings after ${prefix}`, async context => {
    const { shell } = await fixture();
    context.after(() => shell.dispose());
    const result = await shell.exec(`OLDPWD=sentinel; ${prefix} cd missing; printf '%s|%s|%s|' "$?" "$PWD" "$OLDPWD"; pwd -P`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "shell: line 1: cd: missing: No such file or directory\n");
    assert.equal(result.stdout, "1|/work|sentinel|/work\n");
  });
}

test("prefixed cd preserves unexported directory attributes and restores unrelated assignments", async context => {
  const { shell } = await fixture();
  context.after(() => shell.dispose());
  const result = await shell.exec('export -n PWD OLDPWD; OTHER=outer; PWD=x OLDPWD=y OTHER=inner cd dir; declare -p PWD OLDPWD; printf "%s" "$OTHER"');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, 'declare -- PWD="/work/dir"\ndeclare -- OLDPWD="x"\nouter');
});

for (const [source, prefix, flag] of [
  ["cd -x dir", "shell: line 1", "x"],
  [":\ncd -LxP dir", "shell: line 2", "x"],
  ["bash -c 'cd -Z dir' named-script", "named-script: line 1", "Z"],
  ["bash /work/invalid-cd.sh", "/work/invalid-cd.sh: line 2", "x"],
] as const) {
  test(`invalid cd flags include Bash 5.3 usage and context: ${source}`, async context => {
    const { fs, shell } = await fixture();
    context.after(() => shell.dispose());
    await writeFuseFile(fs, "/work/invalid-cd.sh", new TextEncoder().encode(":\ncd -x dir\n"));
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, `${prefix}: cd: -${flag}: invalid option\ncd: usage: cd [-L|[-P [-e]]] [-@] [dir]\n`);
    const state = await shell.exec('printf "%s|%s|" "$PWD" "$OLDPWD"; pwd -P');
    assert.equal(state.stdout, "/work|/search/link|/work\n");
  });
}

test("cd -P publishes prefix bindings and keeps subshell cwd isolated", async context => {
  const { shell } = await fixture();
  context.after(() => shell.dispose());
  const result = await shell.exec('PWD=temporary OLDPWD=temporary cd -P link; printf "%s|%s|" "$PWD" "$OLDPWD"; pwd; (cd -L /search/link; pwd); pwd');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "/work/dir/child|temporary|/work/dir/child\n/search/link\n/work/dir/child\n");
});

for (const option of ["-P", "-Pe"]) {
  test(`cd ${option} realpath failure leaves cwd, PWD and OLDPWD unchanged`, async context => {
    const { fs, shell } = await fixture();
    context.after(() => shell.dispose());
    fs.readlink = async () => { throw new FsError("EACCES"); };
    const result = await shell.exec(`cd ${option} link; printf "%s|%s|%s|" "$?" "$PWD" "$OLDPWD"; pwd`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "shell: line 1: cd: link: Permission denied\n");
    assert.equal(result.stdout, "1|/work|/search/link|/work\n");
  });
}

test("cd -P forwards cancellation through physical resolution", async context => {
  const { fs, shell } = await fixture();
  context.after(() => shell.dispose());
  const controller = new AbortController();
  fs.readlink = async (_ino, options) => {
    assert.ok(options?.signal);
    controller.abort(false);
    options.signal.throwIfAborted();
    assert.fail("physical resolution must be cancelled");
  };
  await assert.rejects(shell.exec("cd -P link", { signal: controller.signal }), error => error === false);
});

for (const option of ["-L", "-P"]) {
  for (const [target, description] of [["missing/..", "No such file or directory"], ["file/..", "Not a directory"]]) {
    test(`cd ${option} ${target} validates components before parent traversal`, async context => {
      const { fs, shell } = await fixture();
      context.after(() => shell.dispose());
      await writeFuseFile(fs, "/work/file", new Uint8Array());
      const result = await shell.exec(`cd ${option} ${target}; printf '%s|%s|%s' "$?" "$PWD" "$OLDPWD"`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, `shell: line 1: cd: ${target}: ${description}\n`);
      assert.equal(result.stdout, "1|/work|/search/link");
    });
  }
}

test("cd -P applies the path bound to the resolved physical directory", async context => {
  const { fs, shell } = await fixture();
  context.after(() => shell.dispose());
  const physical = "x".repeat(65_536);
  const lookup = fs.lookup;
  fs.lookup = (parent, name, options) => lookup(parent, new TextDecoder().decode(name) === physical ? new TextEncoder().encode("work") : name, options);
  fs.readlink = async () => new TextEncoder().encode("/" + physical);
  const result = await shell.exec('cd -P link; printf "%s|%s|%s" "$?" "$PWD" "$OLDPWD"', { limits: { maxCdPathBytes: 65536 } });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "shell: line 1: cd: path byte limit exceeded\n");
  assert.equal(result.stdout, "1|/work|/search/link");
});

test("cd option scanning yields to caller cancellation", async context => {
  const { fs, shell } = await fixture();
  context.after(() => shell.dispose());
  const lookup = fs.lookup;
  fs.lookup = async (parent, name, options) => {
    assert.notEqual(new TextDecoder().decode(name), "link", "cancelled options must not reach the target directory");
    return lookup(parent, name, options);
  };
  const controller = new AbortController();
  const result = shell.exec(`cd -${"L".repeat(60_000)} link`, { signal: controller.signal });
  setImmediate(() => controller.abort(false));
  await assert.rejects(result, error => error === false);
});

for (const option of ["-L", "-P"]) {
  test(`cd ${option} checks search permission only on traversed directories`, async context => {
    const { fs, shell } = await fixture();
    context.after(() => shell.dispose());
    await mkdirFusePath(fs, "/work/blocked", { mode: 0 });
    const result = await shell.exec(`cd ${option} blocked/..; printf '%s|%s' "$?" "$PWD"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, option === "-L" ? "" : "shell: line 1: cd: blocked/..: Permission denied\n");
    assert.equal(result.stdout, `${option === "-L" ? 0 : 1}|/work`);
  });
}
