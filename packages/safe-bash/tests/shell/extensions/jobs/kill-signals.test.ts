import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../../../src/shell/shell.js";
import { jobsExtension } from "../../../../src/shell/extensions/jobs/index.js";

// Recorded from Linux Bash's builtin kill -l, including the final tab.
const signalTable = [
  " 1) SIGHUP\t 2) SIGINT\t 3) SIGQUIT\t 4) SIGILL\t 5) SIGTRAP",
  " 6) SIGABRT\t 7) SIGBUS\t 8) SIGFPE\t 9) SIGKILL\t10) SIGUSR1",
  "11) SIGSEGV\t12) SIGUSR2\t13) SIGPIPE\t14) SIGALRM\t15) SIGTERM",
  "16) SIGSTKFLT\t17) SIGCHLD\t18) SIGCONT\t19) SIGSTOP\t20) SIGTSTP",
  "21) SIGTTIN\t22) SIGTTOU\t23) SIGURG\t24) SIGXCPU\t25) SIGXFSZ",
  "26) SIGVTALRM\t27) SIGPROF\t28) SIGWINCH\t29) SIGIO\t30) SIGPWR",
  "31) SIGSYS\t34) SIGRTMIN\t35) SIGRTMIN+1\t36) SIGRTMIN+2\t37) SIGRTMIN+3",
  "38) SIGRTMIN+4\t39) SIGRTMIN+5\t40) SIGRTMIN+6\t41) SIGRTMIN+7\t42) SIGRTMIN+8",
  "43) SIGRTMIN+9\t44) SIGRTMIN+10\t45) SIGRTMIN+11\t46) SIGRTMIN+12\t47) SIGRTMIN+13",
  "48) SIGRTMIN+14\t49) SIGRTMIN+15\t50) SIGRTMAX-14\t51) SIGRTMAX-13\t52) SIGRTMAX-12",
  "53) SIGRTMAX-11\t54) SIGRTMAX-10\t55) SIGRTMAX-9\t56) SIGRTMAX-8\t57) SIGRTMAX-7",
  "58) SIGRTMAX-6\t59) SIGRTMAX-5\t60) SIGRTMAX-4\t61) SIGRTMAX-3\t62) SIGRTMAX-2",
  "63) SIGRTMAX-1\t64) SIGRTMAX\t",
  ""
].join("\n");

for (const option of ["-l", "-L"]) test(`kill ${option} prints the complete numbered signal table`, async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), extensions: [jobsExtension()] });
  context.after(() => shell.dispose());
  const result = await shell.exec(`kill ${option}`);
  assert.equal(result.stdout, signalTable);
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("kill converts standard and realtime names, numbers and termination statuses", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), extensions: [jobsExtension()] });
  context.after(() => shell.dispose());
  const result = await shell.exec("kill -l TERM 15 SIGRTMIN RTMIN+1 SIGRTMIN+15 RTMAX-14 SIGRTMAX-1 RTMAX 34 35 49 50 63 64 143 162 192");
  assert.equal(result.stdout, "15\nTERM\n34\n35\n49\n50\n63\n64\nRTMIN\nRTMIN+1\nRTMIN+15\nRTMAX-14\nRTMAX-1\nRTMAX\nTERM\nRTMIN\nRTMAX\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

for (const [signal, status] of [
  ["RTMIN", 7], ["RTMAX", 7], ["34", 7], ["64", 7], ["STOP", 7], ["CONT", 7], ["CHLD", 7],
  ["TERM", 143], ["15", 143], ["KILL", 137]
] as const) test(`kill -s ${signal} preserves virtual job delivery restrictions`, { timeout: 3000 }, async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), extensions: [jobsExtension()] });
  context.after(() => shell.dispose());
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let aborted = false;
  shell.register({ name: "hold", async execute(invocation) {
    invocation.signal.addEventListener("abort", release, { once: true });
    try { await held; aborted = invocation.signal.aborted; }
    finally { invocation.signal.removeEventListener("abort", release); }
    return { exitCode: 7 };
  } });
  shell.register({ name: "release", execute() { release(); return { exitCode: 0 }; } });
  context.after(release);
  const result = await shell.exec(`hold & kill -s ${signal} %1; release; wait %1`);
  assert.equal(result.stdout, "");
  if (status === 7) {
    assert.match(result.stderr, /kill: (invalid signal specification|signal is not supported by virtual job termination)/);
    assert.equal(aborted, false);
  } else assert.equal(result.stderr, "");
  assert.equal(result.exitCode, status);
});
