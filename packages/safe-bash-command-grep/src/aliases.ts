import { getCommandArguments, type CommandDefinition } from "safe-bash-contracts";
import { builtInDirectContextExecutors } from "safe-bash-contracts/runtime-control";

export function alias(name: "egrep" | "fgrep" | "rgrep", grep: CommandDefinition): CommandDefinition {
  const def: CommandDefinition = {
    name,
    ...(grep.filesystemRequirements === undefined ? {} : { filesystemRequirements: grep.filesystemRequirements }),
    execute: context => {
      const stdinIsDefault = context.stdinIsDefault;
      const invoke = context.invoke;
      const registerCleanup = context.registerCleanup;
      const carrier = getCommandArguments(context);
      const args = carrier.withValues([{ egrep: "-E", fgrep: "-F", rgrep: "-r" }[name], ...carrier.values]);
      return grep.execute({
        ...context,
        command: name,
        args: args.args,
        argumentValues: args,
        stdin: context.stdin,
        stdout: context.stdout,
        stderr: context.stderr,
        cwd: context.cwd,
        env: context.env,
        fs: context.fs,
        signal: context.signal,
        ...(stdinIsDefault === undefined ? {} : { stdinIsDefault }),
        ...(invoke === undefined ? {} : { invoke: invoke.bind(context) }),
        ...(registerCleanup === undefined ? {} : { registerCleanup: registerCleanup.bind(context) }),
      });
    },
  };
  if (builtInDirectContextExecutors.has(grep.execute)) builtInDirectContextExecutors.add(def.execute);
  return def;
}


export function createGrepAliases(grep: CommandDefinition): readonly CommandDefinition[] {
  return [alias("egrep", grep), alias("fgrep", grep), alias("rgrep", grep)];
}
