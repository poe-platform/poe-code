import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import * as core from "../../src/index.js";
import { latin1Text } from "../../src/byte-encoding.js";
import { builtInDirectContextExecutors, codeOf, decoder, diagnostic, encoder, output, pathOf, isDefaultCommandOptions, syncCommandEvaluators, registerDefaultExecutor, registerDefaultExecutors, UsageError } from "../../src/commands/internal.js";
import { ByteInputBudget } from "../../src/commands/bytes/input-budget.js";
import { inputRequirements, textOutputRequirements } from "../../src/commands/portable-requirements.js";
import { compareCopyIdentity, compareObservedEntries } from "../../src/commands/copy-identity.js";
import { EreLedger } from "../../src/commands/regex-execution/ere/limits.js";
import { EreSyntaxError, EreUnsupportedError, EreProfileLimitError } from "../../src/commands/regex-execution/ere/errors.js";
import { compileEre } from "../../src/commands/regex-execution/ere/syntax.js";
import { prepareUtf8EreSubject } from "../../src/commands/regex-execution/ere/matcher.js";
import { parseTomlDocument } from "safe-bash-command-yq/toml";
import { YqLedger } from "safe-bash-command-yq/accounting";
import { Pattern } from "safe-bash-regex-engine";
import { quoteBytes } from "safe-bash-byte-codec-engine/quote";
import { parseSize } from "safe-bash-command-truncate/numeric";
import { Budget, ProgramError } from "safe-bash-regex-engine/text/budget";
import { Decimal, numberText } from "../../src/commands/structured/numbers.js";
import { utf8ByteLength, utf8Encoder, utf8Decoder, encodeBase64, decodeBase64, compareBytes } from "../../src/commands/structured/bytes.js";
import { Shell } from "../../src/shell/shell.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { portableTrapExtension } from "../../src/shell/trap.js";
import { executeRead } from "../../src/shell/read-builtin.js";
import { jobsExtension } from "../../src/shell/extensions/jobs/index.js";
import { signalName } from "safe-bash-command-timeout/signal";
import { PagedStorage, IntegerTable } from "safe-bash-io-engine/storage";
import type * as Host from "../../src/optional-host.js";
import type * as Extensions from "../../src/shell/extensions.js";
import type * as Input from "../../src/shell/input.js";
import type * as Trap from "../../src/shell/trap.js";

type Same<Left, Right> = (<Value>() => Value extends Left ? 1 : 2) extends (<Value>() => Value extends Right ? 1 : 2) ? true : false;
type HostTypes = [
  Host.ShellExtension, Host.ShellBindingReference, Host.ShellExtensionContext,
  Host.ShellExtensionInstance, Host.ShellIndexedWriter, Host.ShellInputBorrow,
  Host.ShellInputObserver, Host.ShellExtensionOption, Host.ShellExtensionScope,
  Host.ShellExtensionBuiltin, Host.ShellExtensionEvent, Host.PreparedShellChild,
  Host.ShellChildPreparation, Host.ShellListTerminatorContext, Host.ShellListTerminatorHook,
  Host.ShellSpecialParameterHook, Host.ShellBindingResult<string>, Host.ShellExecutionCheckpoint,
  Host.RawRecord, Host.ReadLine, Host.TrapExtensionOptions, Host.TrapSignalHost,
];
type CoreTypes = [
  Extensions.ShellExtension, Extensions.ShellBindingReference, Extensions.ShellExtensionContext,
  Extensions.ShellExtensionInstance, Extensions.ShellIndexedWriter, Extensions.ShellInputBorrow,
  Extensions.ShellInputObserver, Extensions.ShellExtensionOption, Extensions.ShellExtensionScope,
  Extensions.ShellExtensionBuiltin, Extensions.ShellExtensionEvent, Extensions.PreparedShellChild,
  Extensions.ShellChildPreparation, Extensions.ShellListTerminatorContext, Extensions.ShellListTerminatorHook,
  Extensions.ShellSpecialParameterHook, Extensions.ShellBindingResult<string>, Extensions.ShellExecutionCheckpoint,
  Input.RawRecord, Input.ReadLine, Trap.TrapExtensionOptions, Trap.TrapSignalHost,
];

for (const profile of [
  { name: "workspace", url: new URL("../../package.json", import.meta.url), key: "./optional-host", prefix: "./dist" },
  { name: "root", url: new URL("../../../../package.json", import.meta.url), key: "./safe-bash/optional-host", prefix: "./packages/safe-bash/dist" },
]) test(`optional host follows the ${profile.name} package boundary`, async () => {
  const manifest = JSON.parse(await readFile(profile.url, "utf8")) as { exports: Record<string, unknown> };
  assert.deepEqual(manifest.exports[profile.key], profile.name === "root" ? undefined : {
    types: `${profile.prefix}/optional-host.d.ts`,
    workerd: `${profile.prefix}/optional-host.browser.js`,
    browser: `${profile.prefix}/optional-host.browser.js`,
    import: `${profile.prefix}/optional-host.js`,
  });
  assert.equal(Object.hasOwn(manifest.exports, profile.key.replace("optional-host", "optional")), false);
});

test("optional host preserves canonical helper and type identities", async () => {
  const host = await import("../../src/optional-host.js");
  for (const [name, value] of Object.entries({ Pattern, Budget, ProgramError, quoteBytes, parseSize })) {
    assert.equal(Reflect.get(host, name), value, name);
    assert.equal(Object.hasOwn(core, name), false, `${name} must not enter the default barrel`);
  }
  const expected = { PagedStorage, IntegerTable, UsageError, ByteInputBudget, inputRequirements, textOutputRequirements, decoder, diagnostic, encoder, isDefaultCommandOptions, syncCommandEvaluators, registerDefaultExecutor, registerDefaultExecutors, builtInDirectContextExecutors, latin1Text, codeOf, compareCopyIdentity, compareObservedEntries, output, pathOf, EreLedger, EreSyntaxError, EreUnsupportedError, EreProfileLimitError, compileEre, prepareUtf8EreSubject, parseTomlDocument, YqLedger, Decimal, numberText, portableTrapExtension, executeRead, jobsExtension, signalName, utf8ByteLength, utf8Encoder, utf8Decoder, encodeBase64, decodeBase64, compareBytes };
  assert.deepEqual(Object.keys(host).sort(), [...Object.keys(expected), "Pattern", "Budget", "ProgramError", "quoteBytes", "parseSize"].sort());
  for (const name of Object.keys(expected) as (keyof typeof expected)[]) {
    assert.equal(host[name], expected[name], name);
  }
  for (const name of ["codeOf", "compareCopyIdentity", "compareObservedEntries", "output", "pathOf", "prepareUtf8EreSubject", "parseTomlDocument", "YqLedger", "Decimal", "numberText", "executeRead"]) assert.equal(Object.hasOwn(core, name), false, `${name} must not enter the default barrel`);
  for (const name of ["EreLedger", "EreSyntaxError", "EreUnsupportedError", "EreProfileLimitError", "compileEre"] as const) assert.equal(host[name], core[name]);
  const sameTypes: Same<HostTypes, CoreTypes> = true;
  assert.equal(sameTypes, true);
});

test("optional host output preserves raw bytes in the canonical source Shell", async context => {
  const host = await import("../../src/optional-host.js");
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  shell.register({ name: "host_bytes", async execute(command) {
    await host.output(command, Uint8Array.of(255, 0, 195, 169));
    return { exitCode: 0 };
  } });
  const result = await shell.exec("host_bytes");
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.stdoutBytes, Uint8Array.of(255, 0, 195, 169));
  assert.equal(result.stderr, "");
});

test("optional host exposes shared Rust diagnostic quoting", async () => {
  const host = await import("../../src/optional-host.js");
  assert.deepEqual(host.quoteBytes(Uint8Array.of(255), false), new TextEncoder().encode("'\\377'"));
  assert.deepEqual(host.quoteBytes(Uint8Array.of(239, 187, 191), "filename", true), Uint8Array.of(239, 187, 191));
});

test("optional host output retains the canonical shared output budget", async context => {
  const host = await import("../../src/optional-host.js");
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), limits: { maxOutputBytes: 2 } });
  context.after(() => shell.dispose());
  shell.register({ name: "host_bytes", async execute(command) {
    await host.output(command, Uint8Array.of(1, 2, 3));
    return { exitCode: 0 };
  } });
  await assert.rejects(shell.exec("host_bytes"), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
});

for (const reason of [false, 0, "", null]) test(`optional host output preserves exact cancellation: ${String(reason)}`, async context => {
  const host = await import("../../src/optional-host.js");
  const controller = new AbortController();
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  let returned = false;
  shell.register({ name: "host_bytes", async execute(command) {
    controller.abort(reason);
    await host.output(command, Uint8Array.of(255));
    returned = true;
    return { exitCode: 0 };
  } });
  await assert.rejects(shell.exec("host_bytes", { signal: controller.signal }), error => Object.is(error, reason));
  assert.equal(returned, false);
});
