import { createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-platform/safe-fs/core";
import * as defaultEntry from "@poe-platform/safe-bash";
import { createIconvCommand, createIconvCommands, iconvCommands } from "@poe-platform/safe-bash/commands/iconv";

export async function verifyIconvCommands(entry = defaultEntry) {
  if (entry.createIconvCommand !== createIconvCommand || entry.createIconvCommands !== createIconvCommands || entry.iconvCommands !== iconvCommands) throw new Error("Iconv public subpath factory identity differs");
  if (createIconvCommand().name !== "iconv" || JSON.stringify(createIconvCommands().map(command => command.name)) !== '["iconv"]') throw new Error("Iconv public factories differ");
  const limits = ["maxArguments", "maxArgumentBytes", "maxInputBytes", "maxBufferedBytes", "maxOutputBytes", "maxDiagnosticBytes", "maxWork", "maxChunks", "maxEmptyChunks"];
  for (const name of limits) {
    let failure;
    try { entry.createAgentCommands({ iconv: { limits: { [name]: 0 } } }); }
    catch (error) { failure = error; }
    if (failure?.name !== "RangeError") throw new Error(`Aggregate iconv limit not forwarded: ${name}`);
  }
  const carrier = entry.createCommandArguments(["-f", "UTF-8", "-t", "UTF-8"]);
  const sink = { async write() {} };
  const context = { command: "iconv", args: carrier.args, argumentValues: carrier,
    fs: createMemoryFuseFileSystem(), cwd: "/", env: {},
    signal: new AbortController().signal, stdin: entry.toByteSource(new Uint8Array()), stdout: sink, stderr: sink };
  if ((await createIconvCommand().execute(context)).exitCode !== 0) throw new Error("Packed iconv rejected canonical argv");
  let mismatch;
  try { await createIconvCommand().execute({ ...context, args: [...carrier.args] }); }
  catch (error) { mismatch = error; }
  if (!(mismatch instanceof entry.CommandArgumentIdentityError)) throw new Error("Packed iconv argument error identity differs");
  const caller = new AbortController(), reason = new Error("packed iconv caller cancellation");
  caller.abort(reason);
  let cancellation;
  try { await createIconvCommand().execute({ ...context, signal: caller.signal }); }
  catch (error) { cancellation = error; }
  if (cancellation !== reason) throw new Error("Packed iconv cancellation identity differs");
  const encoder = new TextEncoder();
  const input = encoder.encode("A\0éÿ\n");
  const translit = encoder.encode("éß€\0㎯\n");
  const translated = encoder.encode("?ssEUR\0rad/s^2\n");
  const script = encoder.encode('iconv -f UTF-8 -t UTF-16LE "$1" > utf16.bin || exit "$?"\niconv -f UTF-16LE -t Latin1 utf16.bin > latin1.bin || exit "$?"\niconv -f Latin1 -t UTF-8 latin1.bin > roundtrip.bin || exit "$?"\niconv -f UTF-8 -t ASCII//TRANSLIT "$2" > translit.bin || exit "$?"\ncat roundtrip.bin translit.bin\n');
  const filesystem = createMemoryFuseFileSystem();
  await mkdirFusePath(filesystem, "/iconv-work");
  for (const [name, value] of [["saved.sh", script], ["input.bin", input], ["translit-input.bin", translit]]) await writeFuseFile(filesystem, `/iconv-work/${name}`, value);
  const shell = new entry.Shell({ fs: filesystem, cwd: "/iconv-work", env: { LC_ALL: "C" } }).use(entry.agentCommands());
  try {
    const pipe = await shell.exec("printf hello | iconv -f UTF-8 -t UTF-16LE | iconv -f UTF-16LE -t UTF-8");
    if (pipe.exitCode !== 0 || pipe.stdout !== "hello" || pipe.stderr !== "") throw new Error("Packed iconv pipeline differs");
    const result = await shell.exec("sh saved.sh input.bin translit-input.bin");
    const stdout = new Uint8Array(input.length + translated.length);
    stdout.set(input); stdout.set(translated, input.length);
    if (result.exitCode !== 0 || result.stderrBytes.length !== 0 || result.stdoutBytes.length !== stdout.length || result.stdoutBytes.some((value, index) => value !== stdout[index])) throw new Error(`Iconv saved VFS workflow differs: ${JSON.stringify(result)}`);
    const files = [
      ["saved.sh", script], ["input.bin", input], ["translit-input.bin", translit],
      ["utf16.bin", Uint8Array.of(65, 0, 0, 0, 233, 0, 255, 0, 10, 0)],
      ["latin1.bin", Uint8Array.of(65, 0, 233, 255, 10)], ["roundtrip.bin", input], ["translit.bin", translated],
    ];
    for (const [name, expected] of files) {
      const actual = await readFuseFile(filesystem, `/iconv-work/${name}`);
      if (actual.length !== expected.length || actual.some((value, index) => value !== expected[index])) throw new Error(`Iconv VFS effect differs: ${name}`);
    }
    const names = (await readFuseDirectory(filesystem, "/iconv-work")).map(item => new TextDecoder("utf-8", { ignoreBOM: true }).decode(item.name)).sort();
    if (JSON.stringify(names) !== JSON.stringify(files.map(([name]) => name).sort())) throw new Error("Iconv VFS namespace differs");
  } finally { await shell.dispose(); }
  const options = { limits: { maxArguments: 1 } };
  Object.defineProperty(options, "replace", { get() { throw new Error("Unexpected nested iconv replacement lookup"); } });
  const limited = new entry.Shell({ fs: createMemoryFuseFileSystem() }).use(entry.agentCommands({ iconv: options }));
  try {
    const result = await limited.exec("iconv -f UTF-8");
    if (result.exitCode !== 1 || result.stdoutBytes.length !== 0 || result.stderr !== "iconv: argument count limit exceeded\n") throw new Error("Aggregate iconv argument limit differs");
  } finally { await limited.dispose(); }
}
