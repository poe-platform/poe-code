import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { isFsError } from "safe-bash-contracts/errors";
import {
  commandRuntimeIdentity,
  writeText,
  type CommandContext,
  type CommandDefinition,
  type CommandResult,
  type VirtualShellPlugin,
} from "safe-bash-contracts";

export interface IdGroupEntry {
  readonly gid: number;
  readonly name?: string | undefined;
}

export interface IdUserAccount {
  readonly uid: number;
  readonly euid?: number | undefined;
  readonly gid: number;
  readonly egid?: number | undefined;
  readonly user: string;
  readonly euser?: string | undefined;
  readonly group?: string | undefined;
  readonly egroup?: string | undefined;
  readonly groups?: readonly IdGroupEntry[] | undefined;
  readonly context?: string | undefined;
}

export interface IdLimits {
  readonly maxArgumentBytes: number;
  readonly maxPasswdBytes: number;
}

export interface IdCommandsOptions {
  readonly replace?: boolean | undefined;
  readonly uid?: number | undefined;
  readonly euid?: number | undefined;
  readonly gid?: number | undefined;
  readonly egid?: number | undefined;
  readonly user?: string | undefined;
  readonly group?: string | undefined;
  readonly groups?: readonly IdGroupEntry[] | undefined;
  readonly context?: string | undefined;
  readonly accounts?: readonly IdUserAccount[] | undefined;
  readonly limits?: Partial<IdLimits> | undefined;
}

export type IdOptions = IdCommandsOptions;

export function settings(options: IdCommandsOptions = {}): IdLimits {
  const limits: IdLimits = {
    maxArgumentBytes: options.limits?.maxArgumentBytes ?? Infinity,
    maxPasswdBytes: options.limits?.maxPasswdBytes ?? Infinity,
  };
  for (const [name, value] of Object.entries(limits)) {
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) {
      throw new RangeError(`${name} must be a positive safe integer or Infinity`);
    }
  }
  return limits;
}

const HELP_TEXT = `Usage: id [OPTION]... [USER]...
Print user and group information for each specified USER,
or (when USER omitted) for the current process in the Sandbox VFS-ish/GNU environment.

  -a             ignore, for compatibility with other versions
  -Z, --context  print only the security context of the process
  -g, --group    print only the effective group ID
  -G, --groups   print all group IDs
  -n, --name     print a name instead of a number, for -ugG
  -r, --real     print the real ID instead of the effective ID, with -ugG
  -u, --user     print only the effective user ID
  -z, --zero     delimit entries with NUL characters, not whitespace;
                   not permitted in default format
      --help     display this help and exit
      --version  output version information and exit

Without any OPTION, print some useful set of identified information (Sandbox VFS-ish/GNU).
`;

const VERSION_TEXT = `id (Sandbox VFS-ish/GNU coreutils) 9.7
Packaged by Safe-Bash (Sandbox VFS-ish/GNU runtime)
`;

const LONG_OPTIONS: Record<string, string> = {
  "--context": "Z",
  "--group": "g",
  "--groups": "G",
  "--name": "n",
  "--real": "r",
  "--user": "u",
  "--zero": "z",
  "--help": "help",
  "--version": "version",
};

function parseNonNegInt(raw: string | undefined): number | undefined {
  if (raw === undefined || !/^\d+$/.test(raw)) return undefined;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

class AccountFileSizeError extends RangeError {}

async function readAccountFiles(context: CommandContext, maxBytes: number, includeGroups: boolean, reserve: (bytes: number) => void) {
  let passwdText = "";
  let groupText = "";
  try {
    const bytes = await readFuseFile(context.fs, "/etc/passwd", { signal: context.signal, maxBytes });
    context.signal.throwIfAborted();
    reserve(64 + bytes.byteLength * 2);
    passwdText = new TextDecoder().decode(bytes);
  } catch (error) {
    context.signal.throwIfAborted();
    if (isFsError(error, "EFBIG")) throw new AccountFileSizeError("/etc/passwd exceeds size limit");
    if (!isFsError(error, "ENOENT")) throw error;
  }
  if (includeGroups) {
    try {
      const bytes = await readFuseFile(context.fs, "/etc/group", { signal: context.signal, maxBytes });
      context.signal.throwIfAborted();
      reserve(64 + bytes.byteLength * 2);
      groupText = new TextDecoder().decode(bytes);
    } catch (error) {
      context.signal.throwIfAborted();
      if (isFsError(error, "EFBIG")) throw new AccountFileSizeError("/etc/group exceeds size limit");
      if (!isFsError(error, "ENOENT")) throw error;
    }
  }

  return { passwdText, groupText };
}

function parseAccounts(context: CommandContext, passwdText: string, groupText: string, includeMemberships: boolean, reserve: (bytes: number) => void) {
  // Bound split/trim strings, arrays, map entries, accounts and membership edges
  // from the input before constructing them. Duplicate records fit this bound too.
  let storage = 1024 + (passwdText.length + groupText.length) * 8;
  for (const text of [passwdText, groupText]) {
    for (let i = 0; i < text.length; i++) {
      if (i % 4096 === 0) context.checkBudget?.();
      const char = text.charCodeAt(i);
      if (char === 10 || char === 58 || char === 44) storage += 128;
    }
  }
  reserve(storage);
  const byName = new Map<string, IdUserAccount>();
  const byUid = new Map<number, IdUserAccount>();
  const groupNames = new Map<number, string | undefined>();
  const groupByGid = new Map<number, { name: string; members: string }>();
  for (const line of groupText.split("\n")) {
    context.checkBudget?.();
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const parts = trimmed.split(":");
    if (parts.length < 3) continue;
    const gname = parts[0]!;
    const gid = parseNonNegInt(parts[2]);
    if (gid === undefined) continue;
    const members = parts[3] ?? "";
    groupByGid.set(gid, { name: gname, members });
  }

  const memberships = new Map<string, IdGroupEntry[]>();
  if (includeMemberships) {
    for (const [gid, info] of groupByGid) {
      context.checkBudget?.();
      const seen = new Set<string>();
      for (const member of info.members.split(",")) {
        context.checkBudget?.();
        const user = member.trim();
        if (!user || seen.has(user)) continue;
        seen.add(user);
        let groups = memberships.get(user);
        if (!groups) memberships.set(user, groups = []);
        groups.push({ gid, name: info.name });
      }
    }
  }

  for (const line of passwdText.split("\n")) {
    context.checkBudget?.();
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const parts = trimmed.split(":");
    if (parts.length < 4) continue;
    const user = parts[0]!;
    const uid = parseNonNegInt(parts[2]);
    const gid = parseNonNegInt(parts[3]);
    if (uid === undefined || gid === undefined) continue;
    const account = { uid, gid, user, group: groupByGid.get(gid)?.name };
    groupNames.set(gid, account.group);
    if (!byName.has(user)) byName.set(user, account);
    if (!byUid.has(uid)) byUid.set(uid, account);
  }
  for (const [gid, group] of groupByGid) {
    context.checkBudget?.();
    groupNames.set(gid, group.name);
  }
  return { byName, byUid, groupNames, memberships };
}

function buildBuiltinAccounts(context: CommandContext, options: IdCommandsOptions): { current: IdUserAccount; directory: IdUserAccount[] } {
  const envUid = parseNonNegInt(context.env.UID);
  const envEuid = parseNonNegInt(context.env.EUID);
  const envGid = parseNonNegInt(context.env.GID);
  const envEgid = parseNonNegInt(context.env.EGID);

  const uid = options.uid ?? envUid ?? 1000;
  const euid = options.euid ?? envEuid ?? uid;
  const gid = options.gid ?? envGid ?? (uid === 0 ? 0 : 1000);
  const egid = options.egid ?? envEgid ?? (euid === 0 ? 0 : gid);

  const defaultUser = uid === 0 ? "root" : (options.user ?? context.env.USER ?? context.env.LOGNAME ?? "sandbox");
  const defaultEuser = euid === 0 ? "root" : (euid === uid ? defaultUser : "sandbox");
  const defaultGroup = gid === 0 ? "root" : (options.group ?? context.env.GROUP ?? (defaultUser === "root" ? "root" : "sandbox"));
  const defaultEgroup = egid === 0 ? "root" : (egid === gid ? defaultGroup : "sandbox");

  const groups: readonly IdGroupEntry[] = options.groups ?? [
    { gid: egid, name: defaultEgroup },
    ...(egid !== gid && !options.groups ? [{ gid, name: defaultGroup }] : []),
  ];

  const current: IdUserAccount = {
    uid,
    euid,
    gid,
    egid,
    user: defaultUser,
    euser: defaultEuser,
    group: defaultGroup,
    egroup: defaultEgroup,
    groups,
    context: options.context ?? context.env.SELINUX_CONTEXT,
  };

  const directory: IdUserAccount[] = [current];
  for (const account of options.accounts ?? []) {
    context.checkBudget?.();
    directory.push(account);
  }
  directory.push(
    {
      uid: 1000,
      euid: 1000,
      gid: 1000,
      egid: 1000,
      user: "sandbox",
      euser: "sandbox",
      group: "sandbox",
      egroup: "sandbox",
      groups: [{ gid: 1000, name: "sandbox" }],
    },
    {
      uid: 0,
      euid: 0,
      gid: 0,
      egid: 0,
      user: "root",
      euser: "root",
      group: "root",
      egroup: "root",
      groups: [{ gid: 0, name: "root" }],
    },
    {
      uid: 65534,
      euid: 65534,
      gid: 65534,
      egid: 65534,
      user: "nobody",
      euser: "nobody",
      group: "nogroup",
      egroup: "nogroup",
      groups: [{ gid: 65534, name: "nogroup" }],
    },
    {
      uid: 1,
      euid: 1,
      gid: 1,
      egid: 1,
      user: "daemon",
      euser: "daemon",
      group: "daemon",
      egroup: "daemon",
      groups: [{ gid: 1, name: "daemon" }],
    },
  );

  return { current, directory };
}

function formatDefault(account: IdUserAccount, context: CommandContext): string {
  const euid = account.euid ?? account.uid;
  const egid = account.egid ?? account.gid;
  const euser = account.euser ?? account.user;
  const egroup = egid === account.gid ? account.group : account.egroup;
  const parts: string[] = [
    `uid=${account.uid}(${account.user})`,
    `gid=${account.gid}${account.group === undefined ? "" : `(${account.group})`}`,
  ];
  if (euid !== account.uid) {
    parts.push(`euid=${euid}(${euser})`);
  }
  if (egid !== account.gid) {
    parts.push(`egid=${egid}${egroup === undefined ? "" : `(${egroup})`}`);
  }
  const groups = account.groups && account.groups.length > 0
    ? account.groups
    : [{ gid: egid, name: egroup }];
  parts.push(`groups=${groups.map(g => {
    context.checkBudget?.();
    return `${g.gid}${g.name === undefined ? "" : `(${g.name})`}`;
  }).join(",")}`);
  return parts.join(" ");
}

export function createIdCommand(options: IdCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  return {
    name: "id",
    description: "Print user and group identity information (Sandbox VFS-ish/GNU)",
    runtimeIdentity: commandRuntimeIdentity,
    async execute(context: CommandContext): Promise<CommandResult> {
      context.signal.throwIfAborted();
      context.checkBudget?.();
      let argumentStorage = 2048;
      for (const arg of context.args) {
        context.checkBudget?.();
        // Operand references, option parsing, UTF-8 counting and diagnostics.
        argumentStorage += 16 + arg.length * 16;
      }
      const releases: (() => void)[] = [];
      const reserve = (bytes: number): void => {
        const release = context.memoryBudget?.reserve(bytes);
        if (release) releases.push(release);
        context.signal.throwIfAborted();
      };
      try {
        reserve(argumentStorage);
        let argBytes = 0;
        for (const arg of context.args) {
          context.checkBudget?.();
          if (limits.maxArgumentBytes !== Infinity) {
            for (let i = 0; i < arg.length && argBytes <= limits.maxArgumentBytes; i++) {
              if (i % 4096 === 0) context.checkBudget?.();
              const code = arg.codePointAt(i)!;
              argBytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
              if (code > 0xffff) i++;
            }
          }
          if (argBytes > limits.maxArgumentBytes) {
            await writeText(context.stderr, "id: argument budget exceeded\n");
            context.signal.throwIfAborted();
            return { exitCode: 1 };
          }
        }

        let optUser = false;
        let optGroup = false;
        let optGroups = false;
        let optContext = false;
        let optName = false;
        let optReal = false;
        let optZero = false;
        const operands: string[] = [];
        let endOfOptions = false;

        for (let i = 0; i < context.args.length; i++) {
          context.checkBudget?.();
          const arg = context.args[i]!;
          if (endOfOptions) {
            operands.push(arg);
            continue;
          }
          if (arg === "--") {
            endOfOptions = true;
            continue;
          }
          let flags = arg.slice(1);
          const hint = "\nTry 'id --help' for more information.\n";
          if (arg.startsWith("--")) {
            const prefix = arg.split("=", 1)[0]!;
            const matches = Object.keys(LONG_OPTIONS).filter(name => name.startsWith(prefix));
            const option = Object.hasOwn(LONG_OPTIONS, prefix) ? prefix
              : matches.length === 1 ? matches[0] : undefined;
            if (option === undefined) {
              const error = matches.length > 1
                ? `option '${arg}' is ambiguous; possibilities: ${matches.map(name => `'${name}'`).join(" ")}`
                : `unrecognized option '${arg}'`;
              await writeText(context.stderr, `id: ${error}${hint}`);
              context.signal.throwIfAborted();
              return { exitCode: 1 };
            }
            if (arg !== prefix) {
              await writeText(context.stderr, `id: option '${option}' doesn't allow an argument${hint}`);
              context.signal.throwIfAborted();
              return { exitCode: 1 };
            }
            if (option === "--help" || option === "--version") {
              await writeText(context.stdout, option === "--help" ? HELP_TEXT : VERSION_TEXT);
              context.signal.throwIfAborted();
              return { exitCode: 0 };
            }
            flags = LONG_OPTIONS[option]!;
          }
          if (arg.startsWith("-") && arg.length > 1) {
            for (const flag of flags) {
              context.checkBudget?.();
              switch (flag) {
                case "a":
                  break;
                case "u":
                  optUser = true;
                  break;
                case "g":
                  optGroup = true;
                  break;
                case "G":
                  optGroups = true;
                  break;
                case "Z":
                  optContext = true;
                  break;
                case "n":
                  optName = true;
                  break;
                case "r":
                  optReal = true;
                  break;
                case "z":
                  optZero = true;
                  break;
                default:
                  await writeText(context.stderr, `id: invalid option -- '${flag}'${hint}`);
                  context.signal.throwIfAborted();
                  return { exitCode: 1 };
              }
            }
            continue;
          }
          operands.push(arg);
          endOfOptions = context.env.POSIXLY_CORRECT !== undefined;
        }

        const modeCount = Number(optUser) + Number(optGroup) + Number(optGroups) + Number(optContext);
        if (modeCount > 1) {
          await writeText(context.stderr, 'id: cannot print "only" of more than one choice\n');
          context.signal.throwIfAborted();
          return { exitCode: 1 };
        }
        if (modeCount === 0 && (optName || optReal)) {
          await writeText(context.stderr, "id: cannot print only names or real IDs in default format\n");
          context.signal.throwIfAborted();
          return { exitCode: 1 };
        }
        if (optZero && modeCount === 0) {
          await writeText(context.stderr, "id: option --zero not permitted in default format\n");
          context.signal.throwIfAborted();
          return { exitCode: 1 };
        }
        if (optContext && operands.length > 0) {
          await writeText(context.stderr, "id: cannot print security context when user specified\n");
          context.signal.throwIfAborted();
          return { exitCode: 1 };
        }

        let exitCode = 0;
        const recordTerm = optZero ? (optGroups && operands.length > 1 ? "\0\0" : "\0") : "\n";
        const groupSep = optZero ? "\0" : " ";
        const printAccount = async (account: IdUserAccount): Promise<void> => {
          // One record's maps, formatted pieces, diagnostics, joined strings and
          // UTF-8 output. Names may be caller-owned and arbitrarily long.
          let storage = 2048;
          for (const name of [account.user, account.euser, account.group, account.egroup, account.context]) {
            storage += (name?.length ?? 0) * 16;
          }
          if (optGroups || modeCount === 0) {
            for (const group of account.groups ?? []) {
              context.checkBudget?.();
              storage += 512 + (group.name?.length ?? 0) * 16;
            }
          }
          const release = context.memoryBudget?.reserve(storage);
          try {
            context.signal.throwIfAborted();
            context.checkBudget?.();
            let out = "";
            let errors = "";
            const groupValue = (gid: number, name: string | undefined): string => {
              if (optName) {
                if (name !== undefined) return name;
                errors += `id: cannot find name for group ID ${gid}\n`;
                exitCode = 1;
              }
              return String(gid);
            };
            if (optContext) {
              if (account.context === undefined) {
                errors += "id: can't get process context\n";
                exitCode = 1;
              } else {
                out = `${account.context}${recordTerm}`;
              }
            } else if (optUser) {
              const val = optReal
                ? (optName ? account.user : String(account.uid))
                : (optName ? (account.euser ?? account.user) : String(account.euid ?? account.uid));
              out = `${val}${recordTerm}`;
            } else if (optGroup) {
              const gid = optReal ? account.gid : (account.egid ?? account.gid);
              const val = groupValue(gid, gid === account.gid ? account.group : account.egroup);
              out = `${val}${recordTerm}`;
            } else if (optGroups) {
              const groups = new Map([[account.gid, account.group]]);
              const egid = account.egid ?? account.gid;
              if (egid !== account.gid) groups.set(egid, account.egroup);
              for (const group of account.groups ?? []) {
                context.checkBudget?.();
                if (!groups.has(group.gid)) groups.set(group.gid, group.name);
              }
              const items = Array.from(groups, ([gid, name]) => {
                context.checkBudget?.();
                return groupValue(gid, name);
              });
              out = items.join(groupSep) + recordTerm;
            } else {
              out = formatDefault(account, context);
              if (operands.length === 0 && context.env.POSIXLY_CORRECT === undefined && account.context !== undefined) {
                out += ` context=${account.context}`;
              }
              out += "\n";
            }
            context.signal.throwIfAborted();
            context.checkBudget?.();
            if (errors.length > 0) await writeText(context.stderr, errors);
            context.signal.throwIfAborted();
            if (out.length > 0) await writeText(context.stdout, out);
            context.signal.throwIfAborted();
          } finally {
            release?.();
          }
        };

        reserve(2048 + (options.accounts?.length ?? 0) * 256);
        const { current, directory } = buildBuiltinAccounts(context, options);
        if (operands.length === 0 && (optContext || (!optName && (optUser || optGroup)))) {
          await printAccount(current);
        } else {
          let files: Awaited<ReturnType<typeof readAccountFiles>>;
          context.checkBudget?.();
          try {
            files = await readAccountFiles(context, limits.maxPasswdBytes, (optGroup && optName) || optGroups || modeCount === 0, reserve);
          } catch (error) {
            context.signal.throwIfAborted();
            if (!(error instanceof AccountFileSizeError)) throw error;
            await writeText(context.stderr, `id: ${error.message}\n`);
            context.signal.throwIfAborted();
            return { exitCode: 1 };
          }
          context.checkBudget?.();
          const includeMemberships = optGroups || modeCount === 0;
          const vfs = parseAccounts(context, files.passwdText, files.groupText, includeMemberships, reserve);
          const byName = new Map<string, IdUserAccount>();
          const byUid = new Map<number, IdUserAccount>();
          for (const account of directory) {
            context.checkBudget?.();
            if (!byName.has(account.user)) byName.set(account.user, account);
            if (!byUid.has(account.uid)) byUid.set(account.uid, account);
          }

          if (operands.length === 0) {
            const vfsCurrent = vfs.byUid.get(current.uid);
            const vfsEffective = vfs.byUid.get(current.euid ?? current.uid);
            const groupNames = vfs.groupNames;
            const release = context.memoryBudget?.reserve(256 + 128 * ((current.groups?.length ?? 0)
              + (vfs.memberships.get(vfsCurrent?.user ?? "")?.length ?? 0)));
            try {
              context.signal.throwIfAborted();
              const groups = new Map<number, IdGroupEntry>();
              for (const group of current.groups ?? []) {
                context.checkBudget?.();
                groups.set(group.gid, group);
              }
              if (!options.groups && vfsCurrent) {
                for (const group of vfs.memberships.get(vfsCurrent.user) ?? []) {
                  context.checkBudget?.();
                  if (group.gid !== vfsCurrent.gid) groups.set(group.gid, group);
                }
              }
              await printAccount({
                ...current,
                user: vfsCurrent?.user ?? current.user,
                euser: vfsEffective?.user ?? current.euser,
                group: groupNames.has(current.gid) ? groupNames.get(current.gid) : current.group,
                egroup: groupNames.has(current.egid ?? current.gid) ? groupNames.get(current.egid ?? current.gid) : current.egroup,
                groups: Array.from(groups.values(), g => {
                  context.checkBudget?.();
                  return { gid: g.gid, name: groupNames.has(g.gid) ? groupNames.get(g.gid) : g.name };
                }),
              });
            } finally { release?.(); }
          } else {
            for (const spec of operands) {
              context.checkBudget?.();
              const numericOnly = spec.startsWith("+");
              const num = parseNonNegInt(numericOnly ? spec.slice(1) : spec);
              let vfsAccount = numericOnly ? undefined : vfs.byName.get(spec);
              let found = vfsAccount ?? (numericOnly ? undefined : byName.get(spec));
              if (!found && num !== undefined) {
                vfsAccount = vfs.byUid.get(num);
                found = vfsAccount ?? byUid.get(num);
              }
              const release = context.memoryBudget?.reserve(256 + (includeMemberships && vfsAccount
                ? (vfs.memberships.get(vfsAccount.user)?.length ?? 0) * 16 : 0));
              try {
                context.signal.throwIfAborted();
                if (vfsAccount && includeMemberships) {
                  const groups: IdGroupEntry[] = [{ gid: vfsAccount.gid, name: vfsAccount.group }];
                  for (const group of vfs.memberships.get(vfsAccount.user) ?? []) {
                    context.checkBudget?.();
                    if (group.gid !== vfsAccount.gid) groups.push(group);
                  }
                  found = { ...vfsAccount, groups };
                }
                if (!found) {
                  await writeText(context.stderr, `id: '${spec}': no such user\n`);
                  context.signal.throwIfAborted();
                  exitCode = 1;
                } else {
                  await printAccount({
                    ...found,
                    euid: found.uid,
                    egid: found.gid,
                    euser: found.user,
                    egroup: found.group,
                  });
                }
              } finally { release?.(); }
            }
          }
        }

        return { exitCode };
      } finally {
        for (let i = releases.length - 1; i >= 0; i--) releases[i]!();
      }
    },
  };
}

export function createIdCommands(options: IdCommandsOptions = {}): readonly CommandDefinition[] {
  return Object.freeze([createIdCommand(options)]);
}

export function idCommands(options: IdCommandsOptions = {}): VirtualShellPlugin {
  const commands = createIdCommands(options);
  return {
    name: "id-commands",
    setup(host) {
      if (!options.replace) {
        for (const command of commands) {
          if (host.commands.has(command.name)) {
            throw new Error(`Command already registered: ${command.name}`);
          }
        }
      }
      for (const command of commands) {
        host.commands.register(command, { replace: options.replace ?? false });
      }
    },
  };
}
