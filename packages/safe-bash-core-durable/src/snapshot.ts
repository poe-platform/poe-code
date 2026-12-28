import { filePredicateOperators } from './predicate-check.js';
import { resolvePath } from '@poe-code/safe-fs/runtime-core';
import { sourcePaths } from './source-paths.js';
import { isErrnoCode } from 'safe-bash-contracts';
import { selectValue } from './select.js';
import { scanGetopts, type GetoptsState } from './getopts.js';
import { aliasName, parseAlias } from './alias.js';
import { parseEnable, specialBuiltinNames } from './enable.js';
import { builtinNames, hostedBuiltinNames, parseResolution } from './command-resolution.js';
import { waitPid, stoppedWaitResult } from './wait.js';
import { parseJobs } from './jobs.js';
import { parseSet } from './set.js';
import { parseExec } from './exec.js';
import { descriptorReferences, taskDescriptorReferences, pipeEndpoints, subshellReplacesCommand, subshellTailScope, subshellInvertsBody, processReplacesCommand, processTailEnvironment, functionReplacesCommand } from './descriptors.js';
import { parseShopt, setOptionNames, localOptionNames } from './shopt.js';
import { caseAttributes, expandedElement } from './declaration.js';
import { variableKey, variableSpelling, associativeHash } from './variable.js';
import { joinValues, valueFromBytes, valueBytes, indexValue, sliceValue, valueCharacters, equalValues, compareValues, quoteLiteral, type Value } from './value.js';
import { identifier, parse, wordAt, parameterPart, arrayElements, type Script, type Word } from "./parse.js";
import type { Limits, Snapshot } from "./machine.js";
import { killOptions, killNumber } from './kill.js';
import { signalNumbers, signalNames, isStopSignal, trapOptions, type Signal } from "./signals.js";
import { arithmeticToken, type ArithmeticToken } from "./arithmetic.js";
import { globComponents } from "./glob.js";
import { validatePipe } from "./pipe.js";
import { readValues, type ReadOptions, type ReadProgress } from './read.js';
import { cataloguePaths, type TranslationLocale } from './locale.js';
import type { Translation } from './parse.js';

export function readSnapshot(source: Value, snapshot: string, program: Script[], limits: Limits = {}): Snapshot {
  const invalid = (): never => { throw new TypeError("Invalid durable shell snapshot"); };
  const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
  const integer = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
  const shellStatus = (value: unknown): value is number => value === -1 || integer(value) && value <= 257;
  const number = (candidate: unknown): candidate is string => {
    if (typeof candidate !== 'string' || candidate.length === 0 || candidate.length > 20) return false;
    try { return String(BigInt.asIntN(64, BigInt(candidate))) === candidate; } catch { return false; }
  };
  const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(entry => typeof entry === "string");
  const shellValue = (value: unknown): value is Value => typeof value === 'string' || Array.isArray(value) && value.length > 0 &&
    value.every(byte => integer(byte) && byte <= 255) && typeof valueFromBytes(Uint8Array.from(value)) !== 'string';
  const values = (value: unknown): value is Value[] => Array.isArray(value) && value.every(shellValue);
  const translation = (value: unknown): value is TranslationLocale & Translation => record(value) &&
    ['locale', 'language', 'cwd'].every(name => typeof value[name] === 'string' && !(value[name] as string).includes('\0')) &&
    ['domain', 'directory'].every(name => shellValue(value[name]) && indexValue(value[name] as Value, '\0') === -1) &&
    typeof value.cwd === 'string' && value.cwd.startsWith('/') && typeof value.literal === 'boolean' && Array.isArray(value.values) &&
    value.values.every(entry => record(entry) && shellValue(entry.message) && (entry.value === null || shellValue(entry.value))) &&
    new Set(value.values.map(entry => JSON.stringify((entry as { message: Value }).message))).size === value.values.length;
  const regex = (value: unknown): value is { value: Value; quoted: boolean }[] => Array.isArray(value) && value.every(entry => record(entry) && shellValue(entry.value) && typeof entry.quoted === 'boolean');
  const attributes = (value: unknown): value is string => typeof value === 'string' &&
    !(value.includes('a') && value.includes('A')) && ['l', 'u', 'c'].filter(flag => value.includes(flag)).length < 2 && [...value].every((flag, index) =>
      'aAirtxluc'.includes(flag) && (index === 0 || 'aAirtxluc'.indexOf(value[index - 1]!) < 'aAirtxluc'.indexOf(flag)));
  const listings = (value: unknown): value is { name: Value; format: string }[] => Array.isArray(value) && value.every(entry =>
    record(entry) && shellValue(entry.name) && ['declaration', 'assignment', 'function', 'function-attributes', 'function-name', 'function-declaration'].includes(String(entry.format)));
  const decimal = (value: string): boolean => value.length > 0 && [...value].every(character => character >= "0" && character <= "9");
  let descriptions: Record<string, unknown> = {};
  const fds = (value: unknown): value is Record<string, string> => record(value) && Object.entries(value).every(([fd, id]) => decimal(fd) &&
    Number.isSafeInteger(Number(fd)) && String(Number(fd)) === fd && typeof id === "string" && Object.hasOwn(descriptions, id));
  const storedName = (name: unknown): boolean => {
    if (typeof name !== 'string') return false;
    if (identifier(name)) return true;
    let spelling: Value;
    try { spelling = variableSpelling(name); } catch { return false; }
    if (!shellValue(spelling) || variableKey(spelling) !== name) return false;
    return [...references.get(JSON.stringify(joinValues([spelling, '=']))) ?? []].some(index => {
      const script = program[index], command = script?.lists[0]?.commands[0];
      return script?.lists.length === 1 && script.lists[0]!.commands.length === 1 && command?.kind === 'simple' && command.redirects.length === 0 && command.words.length === 1 && command.words[0]!.array !== null && command.words[0]!.array !== undefined && equalValues(command.words[0]!.array.label, spelling) && !command.words[0]!.array.compound;
    });
  };
  const inheritedEnvironment = (value: unknown): boolean => record(value) && Object.entries(value).every(([key, value]) => {
    let name: Value;
    try { name = variableSpelling(key); } catch { return false; }
    return shellValue(name) && variableKey(name) === key && !identifier(name) && indexValue(name, '\0') < 0 && indexValue(name, '=') < 0 && shellValue(value);
  });
  const variables = (value: unknown): boolean => record(value) && Object.entries(value).every(([key, entry]) => storedName(key) && variable(entry, key));
  const variable = (value: unknown, name?: unknown): boolean => {
    if (shellValue(value)) return true;
    if (record(value) && value.kind === 'unset') return Object.keys(value).length === 1;
    if (record(value) && value.kind === 'subshell') return name === 'BASH_SUBSHELL' && Object.keys(value).every(key => ['kind', 'value', 'level', 'unassigned'].includes(key)) && (value.unassigned === undefined || value.unassigned === true) && Number.isInteger(value.level) && Number(value.level) >= -2147483648 && Number(value.level) <= 2147483647 && typeof value.value === 'string' && String(Number(value.value)) === value.value && Number.isInteger(Number(value.value)) && Number(value.value) >= -2147483648 && Number(value.value) <= 2147483647;
    if (record(value) && value.kind === 'pid') return name === 'BASHPID' && Object.keys(value).every(key => ['kind', 'value', 'pid', 'exported', 'unassigned'].includes(key)) && (value.unassigned === undefined || value.unassigned === true) && [value.value, value.pid, ...(value.exported === undefined ? [] : [value.exported])].every(id => typeof id === 'string' && decimal(id) && String(Number(id)) === id && Number(id) >= 2 && Number(id) < nextTask);
    if (record(value) && value.kind === 'command') return name === 'BASH_COMMAND' && Object.keys(value).every(key => ['kind', 'value', 'current', 'unassigned'].includes(key)) && (value.unassigned === undefined || value.unassigned === true) && shellValue(value.value) && shellValue(value.current);
    if (record(value) && (value.kind === 'epoch-seconds' || value.kind === 'epoch-realtime')) return name === (value.kind === 'epoch-seconds' ? 'EPOCHSECONDS' : 'EPOCHREALTIME') && Object.keys(value).every(key => ['kind', 'value', 'unassigned'].includes(key)) && (value.unassigned === undefined || value.unassigned === true) && (value.value === undefined || typeof value.value === 'string');
    if (record(value) && value.kind === 'srandom') return name === 'SRANDOM' && (value.integer === undefined || value.integer === false) && Object.keys(value).every(key => ['kind', 'value', 'unassigned', 'integer'].includes(key)) && (value.unassigned === undefined || value.unassigned === true) && (value.value === undefined || shellValue(value.value));
    if (record(value) && (value.kind === 'random' || value.kind === 'seconds')) return name === (value.kind === 'random' ? 'RANDOM' : 'SECONDS') && (value.integer === undefined || value.integer === false) && Object.keys(value).every(key => ['kind', 'value', 'unassigned', 'integer'].includes(key)) && (value.unassigned === undefined || value.unassigned === true) && typeof value.value === 'string';
    if (record(value) && value.kind === 'shell-name') return name === 'BASH_ARGV0' && Object.keys(value).every(key => ['kind', 'value', 'unassigned'].includes(key)) && (value.unassigned === undefined || value.unassigned === true) && shellValue(value.value);
    if (record(value) && value.kind === 'line') return name === 'LINENO' && Object.keys(value).every(key => ['kind', 'value', 'unassigned'].includes(key)) && (value.unassigned === undefined || value.unassigned === true) && typeof value.value === 'string' && decimal(value.value) && String(Number(value.value)) === value.value && integer(Number(value.value));
    if (!record(value) || value.kind !== 'indexed' && value.kind !== 'associative' || !Array.isArray(value.elements)) return false;
    if (value.callStack !== undefined && (value.callStack !== true || value.kind !== 'indexed' || name !== 'FUNCNAME' && name !== 'BASH_SOURCE' && name !== 'BASH_LINENO' && name !== 'BASH_ARGC' && name !== 'BASH_ARGV')) return false;
    if (value.argumentStack !== undefined && (!record(value.argumentStack) || value.callStack !== true || name !== 'BASH_ARGC' && name !== 'BASH_ARGV' ||
      value.argumentStack.count !== (name === 'BASH_ARGC') || value.argumentStack.values !== null && !values(value.argumentStack.values) ||
      value.argumentStack.read !== undefined && value.argumentStack.read !== true ||
      Object.keys(value.argumentStack).some(key => !['count', 'values', 'read'].includes(key)))) return false;
    if (record(value.argumentStack)) {
      const initial = value.argumentStack.values;
      if (value.unassigned || value.argumentStack.read && !Array.isArray(initial)) return false;
      if (value.argumentStack.read && Array.isArray(initial)) {
        const elements = value.elements;
        const expected = value.argumentStack.count ? [String(initial.length)] : initial.toReversed();
        if (elements.length < expected.length || expected.some((entry, index) =>
          !Array.isArray(elements[index]) || !equalValues(entry, elements[index][1]))) return false;
      }
    }
    if (value.unassigned !== undefined && (value.unassigned !== true || value.elements.length !== 0 && !(name === 'FUNCNAME' && value.callStack === true))) return false;
    const buckets = value.buckets === undefined ? 1024 : value.buckets;
    if (value.kind === 'indexed' ? value.buckets !== undefined : !integer(buckets) || buckets < 128 || buckets > 1073741824 ||
      !Number.isInteger(Math.log2(buckets)) || buckets === 256 || value.elements.length > buckets * 2) return false;
    let previousBucket = -1;
    const keys = new Set<string>();
    for (const element of value.elements) {
      if (!Array.isArray(element) || element.length !== 2 || !shellValue(element[0]) || !element[0].length || !shellValue(element[1])) return false;
      const key = element[0];
      if (value.kind === 'indexed' && (typeof key !== 'string' || !number(key) || key.startsWith('-'))) return false;
      if (value.kind === 'associative') {
        const bucket = associativeHash(key) & (Number(buckets) - 1);
        if (bucket < previousBucket) return false;
        previousBucket = bucket;
      }
      const identity = JSON.stringify(key);
      if (keys.has(identity)) return false;
      keys.add(identity);
    }
    if (value.nullElements !== undefined && (!values(value.nullElements) || value.nullElements.length === 0 ||
      new Set(value.nullElements.map(entry => JSON.stringify(entry))).size !== value.nullElements.length ||
      value.nullElements.some(key => !(value.elements as unknown[][]).some(entry => equalValues(entry[0] as Value, key) && entry[1] === '')))) return false;
    return true;
  };
  const functions = new Map<number, Value>();
  const processBodies = new Set<number>();
  const signal = (value: unknown): boolean => typeof value === "string" && Object.hasOwn(signalNumbers, value);
  const trap = (value: unknown): boolean => record(value) && shellValue(value.source) && integer(value.script) && integer(value.list) &&
    integer(value.command) && program[value.script]?.lists[value.list]?.commands[value.command]?.kind === "simple";
  const traps = (value: unknown): boolean => record(value) && Object.entries(value).every(([name, definition]) => (name === 'DEBUG' || name === 'EXIT' || name === 'ERR' || name === 'RETURN' || signal(name)) && trap(definition));
  let nextTask = 1, maxJobs = 0, sequence = 0;
  const waitResults: (Snapshot['inheritedJobs'][number] & { inherited?: true })[] = [];
  const jobId = (value: unknown): value is string => typeof value === 'string' && decimal(value) && Number(value) > 0 && Number(value) < nextTask && String(Number(value)) === value;
  const jobReceipt = (job: unknown): job is Snapshot['jobs'][number] & { observation?: unknown; inherited?: unknown; pid?: unknown } => {
    if (!(record(job) && jobId(job.id) && Number(job.id) >= 3 && integer(job.script) && integer(job.list) && (job.substitution !== undefined ? integer(job.substitution) && processBodies.has(job.substitution) && integer(job.command) && program[job.script]?.lists[job.list]?.commands[job.command] !== undefined && job.listed === false && job.controlled === false : job.command === undefined ? program[job.script]?.lists[job.list]?.background === true : integer(job.command) && ['simple', 'subshell', 'pipeline', 'coproc'].includes(String(program[job.script]?.lists[job.list]?.commands[job.command]?.kind))) && integer(job.number) && job.number > 0 && typeof job.controlled === 'boolean' && typeof job.listed === 'boolean' && typeof job.notified === 'boolean' && (job.observation === undefined || ['wait-job', 'wait-all'].includes(String(job.observation)) && job.status === 0) && (job.substitution !== undefined || (job.status !== null || job.listed) && (job.listed || job.notified)) && (job.status === null ? job.completed === null : integer(job.status) && job.status <= 255 && integer(job.completed) && job.completed <= sequence))) return false;
    if (job.coprocess !== undefined && (!record(job.coprocess) || Object.keys(job.coprocess).some(key => !['name', 'read', 'write', 'ready'].includes(key)) ||
      typeof job.coprocess.name !== 'string' || !identifier(job.coprocess.name) || !integer(job.coprocess.read) || !integer(job.coprocess.write) || job.coprocess.read === job.coprocess.write ||
      typeof job.coprocess.ready !== 'boolean' || !integer(job.command) || program[job.script]!.lists[job.list]!.commands[job.command]?.kind !== 'coproc' || job.substitution !== undefined || job.lastpipe !== undefined)) return false;
    if (job.stopped !== undefined && (!record(job.stopped) || !isStopSignal(job.stopped.signal) || !integer(job.stopped.sequence) || job.stopped.sequence > sequence || job.status !== null)) return false;
    if (job.lastpipe !== undefined && (job.lastpipe !== true || job.controlled || job.substitution !== undefined || job.command === undefined)) return false;
    if (job.substitution !== undefined) return job.processes === undefined;
    const list = program[job.script]!.lists[job.list]!, command = list.commands[typeof job.command === 'number' ? job.command : 0]!;
    if (job.command === undefined && list.commands.length !== 1 || command.kind !== 'pipeline') return job.lastpipe === undefined && job.processes === undefined;
    return Array.isArray(job.processes) && job.processes.length === command.stages.length - Number(job.lastpipe === true) &&
      job.processes.every((process, index) => record(process) && jobId(process.id) && (job.lastpipe ? index === 0 ? process.id === job.id : Number(process.id) > Number((job.processes as { id: string }[])[index - 1]!.id) : process.id === String(Number(job.id) + index + 1)) && (process.status === null || integer(process.status) && process.status <= 255) &&
        (process.stopped === undefined || isStopSignal(process.stopped) && process.status === null) &&
        (process.signal === undefined || signal(process.signal) && !isStopSignal(process.signal) && process.signal !== 'CONT' &&
          (process.status === null || process.status === 128 + signalNumbers[process.signal as keyof typeof signalNumbers]))) &&
      new Set(job.processes.map(process => process.id)).size === job.processes.length;
  };
  const getopts = (value: unknown): value is GetoptsState => record(value) && integer(value.index) && value.index <= 2147483647 &&
    (value.active === null || value.index !== 0 && record(value.active) && integer(value.active.argument) && integer(value.active.offset) && value.active.offset > 0);
  const childSignals = (count: unknown): boolean => integer(count) && record(value) && integer(value.sequence) && count <= value.sequence;
  const disabledBuiltins = (value: unknown): value is string[] => strings(value) && new Set(value).size === value.length && value.every(name => builtinNames.has(name) || hostedBuiltinNames.has(name));
  const parentPid = (value: unknown): boolean => value === '1' || record(value) && (value.kind === 'indexed' || value.kind === 'associative') &&
    Array.isArray(value.elements) && value.elements.length === 1 && Array.isArray(value.elements[0]) && value.elements[0][0] === '0' && value.elements[0][1] === '1' && !value.unassigned;
  const aliases = (value: unknown): value is Snapshot['aliases'] => Array.isArray(value) && value.every(entry => record(entry) && shellValue(entry.name) && aliasName(entry.name) && shellValue(entry.value)) && new Set(value.map(entry => JSON.stringify(entry.name))).size === value.length;
  const argumentStack = (variables: Record<string, unknown>): boolean => {
    const counts = variables.BASH_ARGC, arguments_ = variables.BASH_ARGV;
    if (!record(counts) || !record(arguments_) || !counts.callStack || !arguments_.callStack || counts.unassigned || arguments_.unassigned) return false;
    if ((counts.argumentStack !== undefined || arguments_.argumentStack !== undefined) && !(record(counts.argumentStack) && record(arguments_.argumentStack) &&
      JSON.stringify(counts.argumentStack.values) === JSON.stringify(arguments_.argumentStack.values))) return false;
    const lengths = counts.elements as [Value, Value][], entries = arguments_.elements as [Value, Value][];
    const countBase = record(counts.argumentStack) && counts.argumentStack.read && Array.isArray(counts.argumentStack.values) ? counts.argumentStack.values.length : 0;
    const argumentBase = record(arguments_.argumentStack) && arguments_.argumentStack.read && Array.isArray(arguments_.argumentStack.values) ? arguments_.argumentStack.values.length : 0;
    return (counts.argumentStack !== undefined || lengths.length > 0) && lengths.every(([key, length], index) => key === String(index) && typeof length === 'string' && decimal(length) && String(Number(length)) === length && integer(Number(length))) &&
      entries.every(([key], index) => key === String(index)) && lengths.reduce((total, [, length]) => total + Number(length), 0) - countBase === entries.length - argumentBase;
  };
  const descriptorFlags = (flags: unknown, table: unknown): boolean => Array.isArray(flags) && record(table) &&
    flags.every(fd => integer(fd) && fd > 2 && Object.hasOwn(table, String(fd))) && new Set(flags).size === flags.length;
  const environment = (value: unknown): boolean => record(value) && record(value.seconds) && Object.keys(value.seconds).length === 2 && Number.isSafeInteger(value.seconds.origin) && number(value.seconds.initial) && record(value.random) && Object.keys(value.random).length === 2 && integer(value.random.seed) && value.random.seed <= 4294967295 && integer(value.random.last) && value.random.last <= 32767 && shellValue(value.argv0) && shellValue(value.diagnosticName) && shellValue(value.currentCommand) && jobId(value.processId) && Number(value.processId) >= 2 && record(value.variables) && parentPid(value.variables.PPID) && Array.isArray(value.readonlyVariables) && value.readonlyVariables.includes('PPID') && Number.isInteger(value.subshellLevel) && Number(value.subshellLevel) >= -2147483648 && Number(value.subshellLevel) <= 2147483647 && aliases(value.aliases) && typeof value.expand_aliases === 'boolean' && disabledBuiltins(value.disabledBuiltins) && strings(value.namerefs) && value.namerefs.every(storedName) && new Set(value.namerefs).size === value.namerefs.length && record(value.caseAttributes) && Object.entries(value.caseAttributes).every(([name, attribute]) => storedName(name) && (attribute !== null && caseAttributes.some(entry => entry === attribute))) && strings(value.tracedVariables) && value.tracedVariables.every(storedName) && new Set(value.tracedVariables).size === value.tracedVariables.length && strings(value.readonlyVariables) && value.readonlyVariables.every(storedName) && new Set(value.readonlyVariables).size === value.readonlyVariables.length && strings(value.integers) && value.integers.every(storedName) && new Set(value.integers).size === value.integers.length && getopts(value.getopts) && integer(value.umask) && value.umask <= 0o777 && record(value.variables) && Object.entries(value.variables).every(([name, entry]) => storedName(name) && variable(entry, name)) &&
    argumentStack(value.variables) && Array.isArray(value.jobs) && value.jobs.filter(job => record(job) && job.coprocess !== undefined).length <= 1 && value.jobs.every(job => jobReceipt(job) && job.observation === undefined && job.inherited === undefined && job.pid === undefined) &&
    Array.isArray(value.inheritedJobs) && value.inheritedJobs.every(job => jobReceipt(job) && job.inherited === undefined && job.pid === undefined) && value.jobs.length + value.inheritedJobs.length <= maxJobs &&
    new Set([...value.inheritedJobs, ...value.jobs].map(job => job.id)).size === value.jobs.length + value.inheritedJobs.length &&
    new Set([...value.inheritedJobs, ...value.jobs].filter(job => job.listed).map(job => job.number)).size === [...value.inheritedJobs, ...value.jobs].filter(job => job.listed).length &&
    (value.currentJob === null ? value.previousJob === null : jobId(value.currentJob) && jobId(value.previousJob) &&
      [...value.inheritedJobs, ...value.jobs].some(job => job.listed && !job.lastpipe && job.id === value.currentJob) &&
      [...value.inheritedJobs, ...value.jobs].some(job => job.listed && !job.lastpipe && job.id === value.previousJob)) &&
    (value.lastBackground === null || jobId(value.lastBackground)) &&
    record(value.globalWrites) && Object.entries(value.globalWrites).every(([name, saved]) => identifier(name) && record(saved) && variable(saved.value, name) && typeof saved.exported === 'boolean' && typeof saved.integer === 'boolean' && typeof saved.readonly === 'boolean' && typeof saved.traced === 'boolean' && caseAttributes.some(entry => entry === saved.caseAttribute) && typeof saved.nameref === 'boolean') && inheritedEnvironment(value.inheritedEnvironment) && strings(value.exported) && value.exported.every(storedName) &&
    childSignals(value.childSignals) && Array.isArray(value.signals) && value.signals.every(signal) && new Set(value.signals).size === value.signals.length &&
    Array.isArray(value.shellSignals) && value.shellSignals.every(entry => (value.signals as unknown[]).includes(entry)) && new Set(value.shellSignals).size === value.shellSignals.length &&
    strings(value.directoryStack) && value.directoryStack.every(path => !path.includes("\0")) &&
    values(value.positional) && typeof value.cwd === "string" && value.cwd.startsWith("/") && !value.cwd.includes("\0") &&
    Array.isArray(value.functions) && new Set(value.functions.map(entry => record(entry) ? JSON.stringify(entry.name) : null)).size === value.functions.length && value.functions.every(entry => record(entry) && Object.keys(entry).length === (entry.caseAttribute === undefined ? 5 : 6) && (entry.caseAttribute === undefined || entry.caseAttribute !== null && caseAttributes.some(attribute => attribute === entry.caseAttribute)) && typeof entry.traced === 'boolean' && shellValue(entry.name) && integer(entry.body) && functions.has(entry.body) && equalValues(functions.get(entry.body)!, entry.name) && typeof entry.exported === 'boolean' && typeof entry.readonly === 'boolean') && fds(value.fds) && descriptorFlags(value.closeOnExec, value.fds) &&
    typeof value.nounset === "boolean" && typeof value.noglob === "boolean" && typeof value.braceexpand === "boolean" && typeof value.patsub_replacement === "boolean" && typeof value.nocasematch === "boolean" && typeof value.nullglob === "boolean" && typeof value.dotglob === "boolean" && typeof value.nocaseglob === "boolean" && values(value.globignore) && typeof value.globskipdots === "boolean" && typeof value.failglob === "boolean" && typeof value.globstar === "boolean" && typeof value.noclobber === "boolean" && typeof value.varredir_close === "boolean" && typeof value.execfail === "boolean" && typeof value.extdebug === "boolean" && typeof value.extglob === "boolean" && typeof value.lastpipe === "boolean" && typeof value.localvar_inherit === "boolean" && typeof value.localvar_unset === "boolean" && typeof value.promptvars === "boolean" && typeof value.arithmeticExpanded === "boolean" && typeof value.assoc_expand_once === "boolean" && typeof value.noexpand_translation === "boolean" && typeof value.messageLanguage === "string" && typeof value.jobControl === "boolean" && (!value.jobControl || value.monitor === true) && typeof value.monitor === "boolean" && typeof value.notify === "boolean" && typeof value.inherit_errexit === "boolean" && typeof value.allexport === "boolean" && typeof value.physical === "boolean" && typeof value.pipefail === "boolean" && typeof value.functrace === "boolean" && typeof value.errtrace === "boolean" && typeof value.errexit === "boolean" && typeof value.exitTrapFired === "boolean" && traps(value.traps) && (value.inheritedTraps === null || traps(value.inheritedTraps));
  const locals = (value: unknown): boolean => record(value) && Object.entries(value).every(([name, previous]) => storedName(name) &&
    record(previous) && (previous.value === null || variable(previous.value, name)) && typeof previous.exported === "boolean" && (previous.declared === undefined || previous.declared === true) && typeof previous.integer === 'boolean' && typeof previous.readonly === 'boolean' && typeof previous.traced === 'boolean' && caseAttributes.some(entry => entry === previous.caseAttribute) && typeof previous.nameref === 'boolean' && (previous.getopts === undefined || name === 'OPTIND' && getopts(previous.getopts)));
  const bytes = (value: unknown): value is number[] => Array.isArray(value) && value.every(byte => integer(byte) && byte <= 255);
  const arithmeticReference = (reference: unknown): boolean => record(reference) && (reference.local === undefined || integer(reference.local) && reference.origin !== undefined) && (reference.origin === undefined || typeof reference.origin === 'string' && identifier(reference.origin)) && typeof reference.name === 'string' && storedName(reference.name) &&
    (reference.key === null ? reference.arrayKind === undefined : shellValue(reference.key) && (reference.arrayKind === 'associative' || reference.arrayKind === 'indexed' && (reference.unreadable === true && (reference.key === '@' || reference.key === '*') || number(reference.key)))) && (reference.unreadable === undefined || reference.unreadable === true && reference.key !== null);
  function checkArithmetic(evaluation: unknown, source: unknown, phase: string, maxSteps: number, depthLimit: number, used: number): void {
    if (!record(evaluation) || !values(evaluation.sources) || !evaluation.sources.length || !shellValue(source) || !equalValues(evaluation.sources[0]!, source) ||
      !Array.isArray(evaluation.frames) || !number(evaluation.value) || evaluation.frames.length > maxSteps) return invalid();
    let units = 0;
    const maxDepth = Math.min(depthLimit, limits.maxArithmeticDepth ?? Infinity);
    const work = (amount: number): void => { units += amount; if (units > used) invalid(); };
    for (const source of evaluation.sources) work(source.length + 1);
    if (phase === 'finish' ? evaluation.frames.length !== 0 : evaluation.frames.length === 0) return invalid();
    if (phase === 'error') {
      if (!record(evaluation.error) || !shellValue(evaluation.error.message) || evaluation.error.syntax !== undefined && evaluation.error.syntax !== true ||
        evaluation.error.name !== null && (typeof evaluation.error.name !== 'string' || !identifier(evaluation.error.name))) return invalid();
    } else if (evaluation.error !== null) return invalid();
    const token = (candidate: unknown, source: Value): boolean => {
      if (!record(candidate) || !integer(candidate.start) || !integer(candidate.end) || candidate.start > candidate.end || candidate.end > source.length ||
        typeof candidate.literal !== 'boolean' || !['operand', 'name', 'value', 'group', 'prefix'].includes(String(candidate.context)) || !number(candidate.value) || candidate.selected !== null && !arithmeticReference(candidate.selected)) return false;
      try {
        const parsed = arithmeticToken(source, candidate.start, candidate.context as ArithmeticToken['context'], () => candidate.literal === true, work, maxDepth);
        if (parsed.kind !== candidate.kind || parsed.literal !== candidate.literal || parsed.kind !== 'name' && (parsed.value !== candidate.value || candidate.selected !== null) || parsed.end !== candidate.end || !shellValue(candidate.text) || !equalValues(parsed.text, candidate.text) ||
          (parsed.subscript === null ? candidate.subscript !== null : !shellValue(candidate.subscript) || !equalValues(parsed.subscript, candidate.subscript))) return false;
      } catch { return false; }
      return true;
    };
    let active = -1, nodes = 0, programs = 0;
    for (let position = 0; position < evaluation.frames.length; position++) {
      const entry: unknown = evaluation.frames[position];
      if (!record(entry) || !integer(entry.program) || entry.program >= evaluation.sources.length) return invalid();
      const source = evaluation.sources[entry.program]!;
      if (entry.kind === 'program') {
        if (!integer(entry.cursor) || entry.cursor > source.length || !integer(entry.previous) || entry.previous > source.length ||
          !['start', 'expression', 'finish'].includes(String(entry.phase)) || entry.token === null && (entry.phase === 'finish' || entry.cursor !== 0 || entry.previous !== 0) || entry.token !== null && (!token(entry.token, source) || (entry.token as { end: number }).end !== entry.cursor)) return invalid();
        if (position === 0) { if (entry.program !== 0 || entry.name !== null || entry.key !== null) return invalid(); }
        else {
          const prior = evaluation.frames[position - 1];
          if (typeof entry.name !== 'string' || !identifier(entry.name) || !arithmeticReference(entry) || !record(prior) || prior.kind !== 'node' || prior.role !== 'token' || prior.phase !== 'variable' ||
            !integer(prior.program) || entry.program <= prior.program || !record(prior.selected) || prior.selected.name !== entry.name || JSON.stringify(prior.selected.key) !== JSON.stringify(entry.key)) return invalid();
        }
        active = entry.program;
        if (++programs > maxDepth) return invalid();
        continue;
      }
      if (entry.role === 'expression' && ++nodes > maxDepth || entry.kind !== 'node' || entry.program !== active ||
        !['expression', 'token'].includes(String(entry.role)) || entry.afterIncrement !== null && (entry.role !== 'token' || entry.afterIncrement !== 'prefix' && entry.afterIncrement !== 'postfix') || !integer(entry.minimum) || entry.minimum > 15 || (entry.role === 'token' ? entry.minimum !== 0 : entry.minimum < 1) ||
        typeof entry.skip !== 'boolean' || typeof entry.postfix !== 'boolean' || !integer(entry.offset) || entry.offset > source.length || !integer(entry.operation) || entry.operation > source.length ||
        entry.operator !== null && (typeof entry.operator !== 'string' || !['(', '+', '-', '!', '~', '++', '--', ',', '=', '+=', '-=', '*=', '/=', '%=', '<<=', '>>=', '&=', '^=', '|=', '?', '||', '&&', '|', '^', '&', '==', '!=', '<', '<=', '>', '>=', '<<', '>>', '*', '/', '%', '**'].includes(entry.operator)) ||
        entry.selected !== null && !arithmeticReference(entry.selected) || !number(entry.left) || entry.written !== null && !number(entry.written) || entry.branch !== null && !number(entry.branch) ||
        entry.target !== null && !token(entry.target, source)) return invalid();
      const target = entry.target;
      if (entry.role === 'token') {
        if (!['enter', 'select', 'selected', 'variable'].includes(String(entry.phase)) || entry.operator !== null || entry.written !== null ||
          entry.phase !== 'enter' && !record(target) || (entry.phase === 'select' || entry.phase === 'selected') && (entry.skip || !record(target) || target.kind !== 'name') ||
          entry.phase === 'select' && entry.selected !== null || entry.phase === 'selected' && entry.selected === null) return invalid();
      } else {
        if (!['enter', 'primary', 'loop', 'operand', 'group', 'right', 'yes', 'no', 'write-select', 'write', 'written'].includes(String(entry.phase)) ||
          ['primary', 'operand', 'group', 'right', 'yes', 'no', 'write-select', 'write', 'written'].includes(String(entry.phase)) && entry.operator === null) return invalid();
        if (entry.phase === 'write' || entry.phase === 'write-select' || entry.phase === 'written') {
          if (entry.skip || !record(target) || target.kind !== 'name' || entry.written === null ||
            !['=', '+=', '-=', '*=', '/=', '%=', '<<=', '>>=', '&=', '^=', '|=', '++', '--'].includes(String(entry.operator))) return invalid();
          const operation = sliceValue(source, entry.operation, entry.operation + String(entry.operator).length);
          if (operation !== entry.operator) return invalid();
          if (entry.operator === '++' || entry.operator === '--' ? entry.postfix ? entry.operation < Number(target.end) : entry.operation >= Number(target.start) : entry.operation < Number(target.end)) return invalid();
          const gap = sliceValue(source, entry.postfix || entry.operator !== '++' && entry.operator !== '--' ? Number(target.end) : entry.operation + 2,
            entry.postfix || entry.operator !== '++' && entry.operator !== '--' ? entry.operation : Number(target.start));
          if (typeof gap !== 'string' || [...gap].some(character => !' \t\n'.includes(character))) return invalid();
          if (entry.phase === 'write' && (position !== evaluation.frames.length - 1 || entry.selected === null)) return invalid();
        } else if (entry.written !== null && entry.phase !== 'written') return invalid();
      }
      if (entry.selected !== null && record(entry.selected)) {
        if (!record(target) || target.kind !== 'name' || (entry.selected.origin === undefined ? entry.selected.name !== target.text || (target.subscript === null ? entry.selected.key !== null : entry.selected.key === null) : entry.selected.origin !== target.text)) return invalid();
      }
    }
    const pending = evaluation.frames.at(-1);
    if (phase === 'evaluate' && (!record(pending) || !['write', 'select', 'selected', 'write-select', 'written'].includes(String(pending.phase)))) return invalid();
    if (record(evaluation.error) && evaluation.error.name !== null) {
      if (!record(pending) || evaluation.error.message !== `${evaluation.error.name}: unbound variable` ||
        (pending.phase === 'selected' ? !record(pending.selected) || pending.selected.name !== evaluation.error.name : pending.phase !== 'select' && pending.phase !== 'write-select')) return invalid();
    }
  }

  let value: unknown;
  try { value = JSON.parse(snapshot); } catch { return invalid(); }
  if (!record(value)) return invalid();
  if (!Array.isArray(value.sources) || !record(value.limits) || typeof value.rootLocale !== 'boolean') return invalid();
  const syntaxLimit = value.limits.maxSyntaxDepth;
  if (syntaxLimit !== undefined && !integer(syntaxLimit)) return invalid();
  const maxSyntaxDepth = syntaxLimit === undefined ? limits.maxSyntaxDepth : limits.maxSyntaxDepth === undefined ? syntaxLimit : Math.min(syntaxLimit, limits.maxSyntaxDepth);
  if (!integer(value.limits.maxPatternSteps) || !integer(value.patternSteps)) return invalid();
  const maxPatternSteps = Math.min(value.limits.maxPatternSteps, limits.maxPatternSteps ?? value.limits.maxPatternSteps);
  let parsedWork = 0;
  const work = (amount: number): void => {
    if (amount > maxPatternSteps - parsedWork) throw new Error('Pattern work limit exceeded');
    parsedWork += amount;
  };
  program.length = 0;
  parse(source, maxSyntaxDepth, program, false, { offset: 0, byteLocale: value.rootLocale, work });
  if (program[0]!.translation ? !translation(value.rootTranslation) || value.rootTranslation.literal || value.rootTranslation.values.length !== 0 : value.rootTranslation !== undefined) return invalid();
  const compounds = new Map<string, Set<number>>();
  const sources = new Map<string, Set<number>>(), references = new Map<string, Set<number>>();
  const units = new Map<number, { file?: true; source: Value; filename: Value | null; lineOffset: number; offset: number; byteLocale: boolean; reference: boolean; backtick?: number }>([[0, { source, filename: null, lineOffset: 0, offset: 0, byteLocale: value.rootLocale, reference: false }]]);
  const prompts = new Map<string, Set<number>>();
  const indexedSources = new Set<number>(), literalSources = new Set<number>();
  const retainedSources = new Map<number, Value>([[0, source]]);
  const sourceIds = new Map([[JSON.stringify(source), 0]]);
  const identities = new Set<string>();
  const streamOrigins = new Set<number>();
  for (const entry of value.sources) {
    if (!record(entry) || entry.compound !== undefined && (entry.compound !== true || entry.file || entry.reference || entry.indexed || entry.literal || entry.prompt || entry.stream || entry.backtick !== undefined || entry.offset !== 0 || entry.origin !== undefined) || entry.file !== undefined && (entry.file !== true || entry.reference || entry.indexed || entry.literal || entry.prompt || entry.stream || entry.backtick !== undefined || entry.filename === null) || entry.literal !== undefined && (entry.literal !== true || entry.reference !== true || entry.indexed || entry.prompt || entry.stream || entry.backtick !== undefined || entry.offset !== 0 || entry.origin !== undefined) || entry.indexed !== undefined && (entry.indexed !== true || entry.stream || entry.prompt || entry.backtick !== undefined || entry.offset !== 0 || entry.origin !== undefined) || !integer(entry.lineOffset) || entry.stream && entry.lineOffset !== 0 || entry.filename !== null && (!shellValue(entry.filename) || !entry.filename.length || indexValue(entry.filename, '\0') !== -1) || entry.prompt !== undefined && (entry.prompt !== true || entry.reference || entry.stream || entry.backtick !== undefined || entry.offset !== 0) || entry.reference !== undefined && entry.reference !== true || entry.script !== program.length ||
      !integer(entry.offset) || typeof entry.byteLocale !== 'boolean' || typeof entry.aliasLocale !== 'boolean' || typeof entry.extglob !== 'boolean' || !disabledBuiltins(entry.disabledBuiltins) || !aliases(entry.aliases) || entry.reference && entry.offset !== 0 ||
      entry.stream !== undefined && (entry.stream !== true || entry.origin !== undefined || entry.reference || entry.backtick !== undefined || entry.offset !== 0)) return invalid();
    if (entry.translation !== undefined && !translation(entry.translation)) return invalid();
    if (entry.translatedFrom !== undefined) {
      if (!integer(entry.translatedFrom) || entry.translatedFrom >= program.length || !translation(entry.translation)) return invalid();
      const previous = entry.translatedFrom === 0 ? undefined : (value.sources as Record<string, unknown>[]).find(unit => unit.script === entry.translatedFrom);
      const selected = previous?.translation ?? value.rootTranslation;
      const pending = program[entry.translatedFrom]?.translation;
      if (!pending || !translation(selected) || entry.translation.values.length !== selected.values.length + 1 ||
        JSON.stringify({ ...entry.translation, values: selected.values }) !== JSON.stringify(selected) ||
        JSON.stringify(entry.translation.values.slice(0, -1)) !== JSON.stringify(selected.values) ||
        !equalValues(entry.translation.values.at(-1)!.message, pending.message) ||
        ['compound', 'file', 'literal', 'indexed', 'lineOffset', 'filename', 'offset', 'byteLocale', 'aliasLocale', 'extglob', 'disabledBuiltins', 'aliases', 'prompt', 'backtick', 'end', 'stream', 'origin', 'source'].some(key =>
          JSON.stringify(entry[key]) !== JSON.stringify(previous ? previous[key] : ({ lineOffset: 0, filename: null, offset: 0, byteLocale: value.rootLocale, aliasLocale: value.rootLocale, extglob: false, disabledBuiltins: [], aliases: [], source } as Record<string, unknown>)[key]))) return invalid();
    } else if (translation(entry.translation) && entry.translation.values.length && !entry.stream && !streamOrigins.has(Number(entry.origin))) return invalid();
    if (entry.origin !== undefined) {
      const filename = integer(entry.origin) ? units.get(entry.origin)?.filename : undefined;
      if (filename === undefined || entry.backtick === undefined && units.get(Number(entry.origin))?.file !== entry.file || units.get(Number(entry.origin))?.lineOffset !== entry.lineOffset || (filename === null ? entry.filename !== null : entry.filename === null || !equalValues(filename, entry.filename as Value))) return invalid();
    }
    if (entry.stream) streamOrigins.add(program.length);
    const input = entry.origin === undefined ? entry.source : integer(entry.origin) ? retainedSources.get(entry.origin) : undefined;
    if (integer(entry.lineOffset) && (shellValue(input) || bytes(input)) && entry.lineOffset > Number.MAX_SAFE_INTEGER - input.length) return invalid();
    if (!(shellValue(input) || (entry.stream || streamOrigins.has(Number(entry.origin))) && bytes(input)) || entry.origin !== undefined && (entry.source !== undefined || entry.offset === 0 && entry.backtick === undefined) || entry.backtick === undefined && entry.offset > input.length) return invalid();
    if (entry.end !== undefined && (!integer(entry.end) || entry.end <= entry.offset || entry.end > input.length ||
      !entry.stream && !streamOrigins.has(Number(entry.origin)) || entry.backtick !== undefined || entry.reference)) return invalid();
    if (entry.stream && entry.end === undefined) return invalid();
    if (entry.origin === undefined) retainedSources.set(program.length, input);
    const backtick = integer(entry.backtick) ? program[entry.backtick]?.backtick : undefined;
    if (entry.backtick !== undefined && (!backtick || entry.reference || !integer(entry.backtick) ||
      !equalValues([...units].findLast(([script]) => script <= (entry.backtick as number))?.[1].source ?? source, input))) return invalid();
    const begin = backtick?.offsets[0] ?? 0, end = backtick?.offsets.at(-1) ?? input.length;
    if (entry.offset !== begin && (entry.offset >= end || ![...units].some(([script, unit]) => !unit.reference && unit.file === entry.file && unit.lineOffset === entry.lineOffset && unit.backtick === entry.backtick && equalValues(unit.source, input) && program[script]!.next === entry.offset))) return invalid();
    const key = JSON.stringify(input);
    if (!sourceIds.has(key)) sourceIds.set(key, sourceIds.size);
    const identity = JSON.stringify([entry.lineOffset, entry.filename, sourceIds.get(key), entry.offset, entry.byteLocale, entry.aliasLocale, entry.extglob, entry.disabledBuiltins, entry.aliases, entry.compound === true, entry.reference === true, entry.prompt === true, entry.indexed === true, entry.literal === true, entry.file === true, entry.backtick, entry.translation, entry.translatedFrom,
      entry.stream ? entry.script : streamOrigins.has(Number(entry.origin)) ? entry.origin : null]);
    if (identities.has(identity)) return invalid();
    identities.add(identity);
    if (entry.indexed) indexedSources.add(program.length);
    if (entry.literal) literalSources.add(program.length);
    const table = entry.compound ? compounds : entry.prompt ? prompts : entry.reference ? references : sources;
    if (entry.offset === 0 && !backtick) {
      if (!table.has(key)) table.set(key, new Set());
      table.get(key)!.add(program.length);
    }
    units.set(program.length, { ...(entry.file ? { file: true } as const : {}), source: input, filename: entry.filename as Value | null, lineOffset: entry.lineOffset, offset: entry.offset, byteLocale: entry.byteLocale, reference: entry.reference === true, ...(integer(entry.backtick) ? { backtick: entry.backtick } : {}) });
    try { parse(input, maxSyntaxDepth, program, entry.reference === true, { work, ...(entry.compound ? { compound: true } : {}), ...(entry.file ? { file: true } : {}), ...(entry.literal ? { literal: true } : {}), ...(entry.indexed ? { indexed: true } : {}), ...(entry.prompt ? { prompt: true } : {}), lineOffset: entry.lineOffset, offset: entry.offset, byteLocale: entry.byteLocale, aliasLocale: entry.aliasLocale, extglob: entry.extglob, disabledBuiltins: entry.disabledBuiltins, aliases: entry.aliases, ...(translation(entry.translation) ? { translation: entry.translation } : {}), ...(integer(entry.end) ? { end: entry.end } : {}), ...(backtick ? { backtick } : {}) }); } catch (error) { if (error instanceof Error && (error.message === 'Syntax depth limit exceeded' || error.message === 'Pattern work limit exceeded')) throw error; return invalid(); }
    if (entry.translatedFrom === undefined && !entry.stream && !streamOrigins.has(Number(entry.origin)) && Boolean(program[entry.script as number]!.translation) !== (entry.translation !== undefined)) return invalid();
    if (entry.stream || streamOrigins.has(Number(entry.origin))) {
      const end = program[entry.script as number]!.next ?? input.length;
      const prefix = JSON.stringify(input.slice(0, end));
      if (!sources.has(prefix)) sources.set(prefix, new Set());
      sources.get(prefix)!.add(entry.script as number);
      if (!sources.has(key)) sources.set(key, new Set());
      sources.get(key)!.add(entry.script as number);
    }
  }
  if (parsedWork > value.patternSteps) return invalid();
  for (const script of program) for (const list of script.lists) for (const command of list.commands) {
    if (command.kind === "function" && !command.invalidName) functions.set(command.body, command.name);
  }
  for (const script of program) for (const list of script.lists) for (const command of list.commands) {
    const words = command.redirects.map(entry => entry.word);
    if ('words' in command) words.push(...command.words ?? []);
    if (command.kind === 'arithmetic-command') words.push(command.expression);
    if (command.kind === 'arithmetic-for') words.push(...command.expressions);
    while (words.length) {
      const word = words.pop()!;
      if (word.array) words.push(...word.array.words);
      for (const part of word.parts) {
        if (part.kind === 'process') processBodies.add(part.script);
        if ('word' in part) words.push(part.word);
        if (part.kind === 'parameter' && part.subscript) words.push(part.subscript);
      }
    }
  }
  if (!record(value.descriptions) || !record(value.pipes) || !record(value.tasks) ||
    !integer(value.nextTask) || value.nextTask < 3 || !integer(value.nextPipe) || value.nextPipe < 1 ||
    typeof value.cursor !== 'string' ||
    !integer(value.pendingBytes) || !integer(value.pendingOperations)) return invalid();
  nextTask = value.nextTask;
  if (!integer(value.sequence)) return invalid();
  sequence = value.sequence;
  if (!integer(value.limits.maxJobs)) return invalid();
  maxJobs = Math.min(value.limits.maxJobs, limits.maxJobs ?? Infinity);
  for (const [id, pipe] of Object.entries(value.pipes)) {
    if (!id.startsWith('p') || !decimal(id.slice(1)) || Number(id.slice(1)) >= value.nextPipe) return invalid();
    try { validatePipe(pipe, Math.min(Number(value.limits.maxPipelineBytes), limits.maxPipelineBytes ?? Infinity)); } catch { return invalid(); }
  }
  descriptions = value.descriptions;
  if (!record(value.directories) || value.closingDirectory !== null && (typeof value.closingDirectory !== 'string' || !Object.hasOwn(value.directories, value.closingDirectory))) return invalid();
  const directoryOwners = new Set<string>();
  const directoryOpeningOwners = new Set<string>();
  const globStatOwners = new Set<string>();
  const descriptorResolutionOwners = new Set<string>();
  const directoryCheckOwners = new Set<string>();
  const predicateCheckOwners = new Set<string>();
  const probeOwners = new Set<string>();
  const openingOwners = new Set<string>();
  const cookie = (candidate: unknown): candidate is string => typeof candidate === 'string' && candidate.length <= 20 && decimal(candidate) && String(BigInt(candidate)) === candidate && BigInt(candidate) <= 0xffffffffffffffffn;
  const directoryError = (candidate: unknown): boolean => record(candidate) && Object.keys(candidate).every(key => ['code', 'message'].includes(key)) &&
    ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(String(candidate.code)) && typeof candidate.message === 'string';
  const fileOperations = new Set<string>();
  for (const [id, directory] of Object.entries(value.directories)) {
    if (!id || !record(directory) || Object.keys(directory).some(key => !['offset', 'anchor', 'distance', 'power', 'pageSize', 'phase', 'read', 'error', 'close'].includes(key)) ||
      !cookie(directory.offset) || !cookie(directory.anchor) || !cookie(directory.distance) || !cookie(directory.power) || BigInt(directory.power) === 0n ||
      (BigInt(directory.power) & (BigInt(directory.power) - 1n)) !== 0n || BigInt(directory.distance) >= BigInt(directory.power) ||
      (!integer(value.globEntries) || BigInt(directory.power) > BigInt(value.globEntries) + 1n) ||
      !integer(directory.pageSize) || ![128, 256, 512, 1000].includes(directory.pageSize) || directory.phase !== 'read' && directory.phase !== 'close' ||
      directory.error !== undefined && (directory.phase !== 'close' || !directoryError(directory.error)) ||
      directory.phase === 'close' && directory.read !== undefined || directory.close !== undefined &&
      (directory.close !== 'started' && directory.close !== 'done' || directory.phase !== 'close' && value.closingDirectory !== id || directory.close === 'done' && directory.read !== undefined)) return invalid();
    if (directory.read !== undefined) {
      const read = directory.read;
      if (!record(read) || Object.keys(read).some(key => !['id', 'offset', 'maximum', 'bytes', 'phase', 'page', 'error'].includes(key)) ||
        typeof read.id !== 'string' || !read.id.length || fileOperations.has(read.id) || read.offset !== directory.offset ||
        !integer(read.maximum) || read.maximum === 0 || read.maximum > Number(directory.pageSize) || read.maximum > Number(value.limits.maxGlobEntries) + 1 ||
        !integer(read.bytes) || read.bytes === 0 || read.bytes > Number(value.limits.maxGlobBytes) + 1 ||
        !['prepared', 'started', 'done'].includes(String(read.phase))) return invalid();
      fileOperations.add(read.id);
      if (read.phase === 'done') {
        if (read.page === null) { if (!directoryError(read.error)) return invalid(); }
        else {
          const page = read.page;
          if (read.error !== undefined || !record(page) || Object.keys(page).some(key => !['entries', 'eof'].includes(key)) ||
            !Array.isArray(page.entries) || page.entries.length > read.maximum || typeof page.eof !== 'boolean' || !page.entries.length && !page.eof) return invalid();
          let size = 0, offset = read.offset;
          for (const entry of page.entries) {
            if (!record(entry) || Object.keys(entry).some(key => !['name', 'nextOffset'].includes(key)) || !bytes(entry.name) || !entry.name.length ||
              entry.name.includes(0) || entry.name.includes(47) || entry.name[0] === 46 && (entry.name.length === 1 || entry.name.length === 2 && entry.name[1] === 46) ||
              !cookie(entry.nextOffset) || entry.nextOffset === '0' || entry.nextOffset === offset) return invalid();
            size += entry.name.length; offset = entry.nextOffset;
          }
          if (size > read.bytes) return invalid();
        }
      } else if (read.page !== undefined || read.error !== undefined) return invalid();
    }
  }
  for (const [id, description] of Object.entries(descriptions)) {
    if (!id || !record(description)) return invalid();
    if (description.kind !== 'file' && (!record(description.stat) || !integer(description.stat.created) ||
      description.stat.uid !== null && !integer(description.stat.uid) || description.stat.gid !== null && !integer(description.stat.gid))) return invalid();
    if (description.kind === 'pipe' && description.mode !== 'r') {
      const peer = descriptions[String(description.pipe) + ':r'];
      const stat = description.stat, other = record(peer) ? peer.stat : undefined;
      if (peer !== undefined && (!record(other) || !record(stat) || ['created', 'uid', 'gid'].some(key => other[key] !== stat[key]))) return invalid();
    }
    if (description.kind === "capture") { if (!bytes(description.bytes)) return invalid(); }
    else if (description.kind === "document" || description.kind === "input") {
      if (description.kind === "input" && id !== "input" || !bytes(description.bytes) || !integer(description.position) || description.position > (description.bytes as number[]).length) return invalid();
    }
    else if (description.kind === "pipe") {
      if (typeof description.pipe !== 'string' || !Object.hasOwn(value.pipes, description.pipe) ||
        description.mode !== 'r' && description.mode !== 'w' && description.mode !== 'rw' || id !== description.pipe + ':' + description.mode) return invalid();
    }
    else if (description.kind === "file") {
      if (description.close !== undefined && (description.close !== 'started' && description.close !== 'done' || description.close === 'done' &&
        (description.read !== undefined || description.write !== undefined || description.probe !== undefined))) return invalid();
      if (!["r", "w", "a", "rw"].includes(String(description.mode)) || !bytes(description.bytes) || (description.bytes as number[]).length > 65536 ||
        !integer(description.cursor) || ((description.bytes as number[]).length === 0 ? description.cursor !== 0 : description.cursor >= (description.bytes as number[]).length) ||
        description.mode !== "r" && description.mode !== "rw" && (description.bytes as number[]).length !== 0 ||
        !(description.position === null && description.mode === "a" || typeof description.position === "string" && decimal(description.position) && BigInt(description.position) <= 9223372036854775807n && BigInt(description.position) >= BigInt(description.cursor))) return invalid();
      if (description.read !== undefined) {
        const read = description.read;
        if (!record(read) || typeof read.id !== 'string' || !read.id.length || fileOperations.has(read.id) ||
          !['prepared', 'started', 'done'].includes(String(read.phase)) || read.position !== description.position ||
          description.mode !== 'r' && description.mode !== 'rw' || (description.bytes as number[]).length !== 0 ||
          !integer(read.size) || read.size === 0 || read.size > 65536 ||
          read.deadline !== undefined && (typeof read.deadline !== 'number' || !Number.isFinite(read.deadline) || read.deadline < 0 || read.deadline > Number.MAX_SAFE_INTEGER) ||
          Object.keys(read).some(key => !['id', 'position', 'size', 'phase', 'deadline', 'bytes'].includes(key)) ||
          (read.phase === 'done' ? read.bytes === null ? read.deadline === undefined : !bytes(read.bytes) || (read.bytes as number[]).length > read.size : read.bytes !== undefined)) return invalid();
        fileOperations.add(read.id);
      }
      if (description.probe !== undefined) {
        const probe = description.probe;
        if (!record(probe) || typeof probe.id !== 'string' || !probe.id.length || fileOperations.has(probe.id) ||
          Object.keys(probe).some(key => !['id', 'phase'].includes(key)) || !['prepared', 'started'].includes(String(probe.phase)) ||
          description.read !== undefined || description.write !== undefined || (description.bytes as number[]).length !== 0) return invalid();
        fileOperations.add(probe.id);
      }
      if (description.write !== undefined) {
        const write = description.write;
        if (!record(write) || typeof write.id !== 'string' || !write.id.length || fileOperations.has(write.id) || typeof write.owner !== 'string' || !write.owner.length ||
          Object.keys(write).some(key => !['id', 'owner', 'position', 'append', 'bytes', 'phase', 'result'].includes(key)) ||
          !['prepared', 'started', 'done'].includes(String(write.phase)) || !bytes(write.bytes) || !write.bytes.length || write.bytes.length > 65536 ||
          description.mode === 'r' || write.append !== (description.mode === 'a') || description.read !== undefined ||
          !(write.position === null && write.append || typeof write.position === 'string' && write.position.length <= 19 && decimal(write.position) && String(BigInt(write.position)) === write.position && BigInt(write.position) <= 9223372036854775807n)) return invalid();
        fileOperations.add(write.id);
        if (write.phase === 'done') {
          const result = write.result;
          if (!record(result) || Object.keys(result).some(key => !['count', 'position'].includes(key)) || !integer(result.count) || !result.count || result.count > write.bytes.length ||
            result.position !== undefined && (!write.append || typeof result.position !== 'string' || result.position.length > 19 || !decimal(result.position) || String(BigInt(result.position)) !== result.position || BigInt(result.position) > 9223372036854775807n) ||
            (description.bytes as number[]).length !== 0 || description.cursor !== 0 ||
            description.position !== (write.append ? result.position ?? null : String(BigInt(String(write.position)) + BigInt(result.count)))) return invalid();
        } else if (write.result !== undefined || description.position !== write.position) return invalid();
      }
    } else if (id !== "stdin" && id !== "stdout" && id !== "stderr" || description.kind !== (id === "stdin" ? "empty" : id)) return invalid();
  }
  if (!record(value.openings)) return invalid();
  for (const [id, opening] of Object.entries(value.openings)) {
    const inherited = record(opening) && typeof opening.descriptor === 'string' ? descriptions[opening.descriptor] : undefined;
    if (!id || fileOperations.has(id) || !record(opening) || Object.keys(opening).some(key => !['path', 'mode', 'permissions', 'exclusive', 'descriptor', 'cancelled', 'phase', 'error'].includes(key)) ||
      !shellValue(opening.path) || indexValue(opening.path, '/') !== 0 || indexValue(opening.path, '\0') !== -1 || !['r', 'w', 'a', 'rw'].includes(String(opening.mode)) ||
      !integer(opening.permissions) || (opening.permissions & ~0o666) !== 0 || typeof opening.exclusive !== 'boolean' || opening.exclusive && opening.mode !== 'w' ||
      typeof opening.cancelled !== 'boolean' || !['prepared', 'started', 'done'].includes(String(opening.phase)) || opening.phase === 'prepared' && opening.cancelled ||
      opening.descriptor !== null && (typeof opening.descriptor !== 'string' || opening.descriptor === id || !record(inherited) || inherited.kind !== 'file')) return invalid();
    fileOperations.add(id);
    if (opening.phase === 'done') {
      if (opening.error === null) {
        const description = descriptions[id];
        if (!record(description) || description.kind !== 'file' || description.mode !== opening.mode || description.position !== '0' ||
          (description.bytes as number[]).length || description.cursor !== 0 || description.read !== undefined || description.write !== undefined || description.probe !== undefined || description.close !== undefined) return invalid();
      } else if (!record(opening.error) || Object.keys(opening.error).some(key => !['message', 'code'].includes(key)) || typeof opening.error.message !== 'string' ||
        opening.error.code !== undefined && !isErrnoCode(opening.error.code) || Object.hasOwn(descriptions, id)) return invalid();
    } else if (opening.error !== undefined || Object.hasOwn(descriptions, id)) return invalid();
  }
  if (!record(value.predicateChecks)) return invalid();
  for (const [id, check] of Object.entries(value.predicateChecks)) {
    if (!id || fileOperations.has(id) || !record(check) || Object.keys(check).some(key => !['operator', 'operands', 'cwd', 'cancelled', 'phase', 'result'].includes(key)) ||
      typeof check.operator !== 'string' || !(filePredicateOperators as readonly string[]).includes(check.operator) || !values(check.operands) ||
      check.operands.length !== (['-ef', '-nt', '-ot'].includes(check.operator) ? 2 : 1) ||
      typeof check.cwd !== 'string' || !check.cwd.startsWith('/') || check.cwd.includes('\0') || typeof check.cancelled !== 'boolean' ||
      !['prepared', 'started', 'done'].includes(String(check.phase)) || check.phase === 'prepared' && check.cancelled) return invalid();
    fileOperations.add(id);
    if (check.phase === 'done' ? check.result === null ? !check.cancelled : check.result !== 0 && check.result !== 1 : check.result !== undefined) return invalid();
  }
  if (!record(value.directoryChecks)) return invalid();
  for (const [id, resolution] of Object.entries(value.directoryChecks)) {
    if (!id || fileOperations.has(id) || !record(resolution) || Object.keys(resolution).some(key => !['path', 'cancelled', 'phase', 'value', 'error'].includes(key)) ||
      typeof resolution.path !== 'string' || indexValue(resolution.path, '/') !== 0 || indexValue(resolution.path, '\0') !== -1 ||
      typeof resolution.cancelled !== 'boolean' ||
      !['prepared', 'started', 'done'].includes(String(resolution.phase)) || resolution.phase === 'prepared' && resolution.cancelled) return invalid();
    fileOperations.add(id);
    if (resolution.phase === 'done') {
      if (resolution.error === null) {
        if (typeof resolution.value !== 'string' || indexValue(resolution.value, '/') !== 0 || indexValue(resolution.value, '\0') !== -1) return invalid();
      } else if (resolution.value !== null || !record(resolution.error) || Object.keys(resolution.error).some(key => !['message', 'code'].includes(key)) ||
        typeof resolution.error.message !== 'string' || resolution.error.code !== undefined && !isErrnoCode(resolution.error.code)) return invalid();
    } else if (resolution.value !== undefined || resolution.error !== undefined) return invalid();
  }
  if (!record(value.descriptorResolutions)) return invalid();
  for (const [id, resolution] of Object.entries(value.descriptorResolutions)) {
    if (!id || fileOperations.has(id) || !record(resolution) || Object.keys(resolution).some(key => !['path', 'exclusive', 'cancelled', 'phase', 'value', 'error'].includes(key)) ||
      !shellValue(resolution.path) || indexValue(resolution.path, '/') !== 0 || indexValue(resolution.path, '\0') !== -1 ||
      typeof resolution.exclusive !== 'boolean' || typeof resolution.cancelled !== 'boolean' ||
      !['prepared', 'started', 'done'].includes(String(resolution.phase)) || resolution.phase === 'prepared' && resolution.cancelled) return invalid();
    fileOperations.add(id);
    if (resolution.phase === 'done') {
      if (resolution.error === null) {
        if (!shellValue(resolution.value) || indexValue(resolution.value, '/') !== 0 || indexValue(resolution.value, '\0') !== -1) return invalid();
      } else if (resolution.value !== null || !record(resolution.error) || Object.keys(resolution.error).some(key => !['message', 'code'].includes(key)) ||
        typeof resolution.error.message !== 'string' || resolution.error.code !== undefined && !isErrnoCode(resolution.error.code)) return invalid();
    } else if (resolution.value !== undefined || resolution.error !== undefined) return invalid();
  }
  if (!record(value.globStats)) return invalid();
  for (const [id, observation] of Object.entries(value.globStats)) {
    if (!id || fileOperations.has(id) || !record(observation) || Object.keys(observation).some(key => !['path', 'followFinal', 'cancelled', 'phase', 'result'].includes(key)) ||
      !shellValue(observation.path) || indexValue(observation.path, '/') !== 0 || indexValue(observation.path, '\0') !== -1 || typeof observation.cancelled !== 'boolean' ||
      typeof observation.followFinal !== 'boolean' || observation.followFinal !== (sliceValue(observation.path, -1) === '/') ||
      !['prepared', 'started', 'done'].includes(String(observation.phase)) || observation.phase === 'prepared' && observation.cancelled) return invalid();
    fileOperations.add(id);
    if (observation.phase === 'done' ? observation.result !== null && (typeof observation.result !== 'string' || !['file', 'directory', 'symlink', 'character', 'fifo', 'socket'].includes(observation.result)) : observation.result !== undefined) return invalid();
  }
  if (!record(value.directoryOpenings)) return invalid();
  for (const [id, opening] of Object.entries(value.directoryOpenings)) {
    if (!id || fileOperations.has(id) || !record(opening) || Object.keys(opening).some(key => !['path', 'cancelled', 'phase', 'error'].includes(key)) ||
      !shellValue(opening.path) || indexValue(opening.path, '/') !== 0 || indexValue(opening.path, '\0') !== -1 || typeof opening.cancelled !== 'boolean' ||
      !['prepared', 'started', 'done'].includes(String(opening.phase)) || opening.phase === 'prepared' && opening.cancelled) return invalid();
    fileOperations.add(id);
    const directory = value.directories[id];
    if (opening.phase === 'done') {
      if (opening.error === null) {
        if (!record(directory) || directory.offset !== '0' || directory.anchor !== '0' || directory.distance !== '0' || directory.power !== '1' ||
          directory.pageSize !== 128 || directory.phase !== 'read' || directory.close !== undefined || directory.read !== undefined || directory.error !== undefined) return invalid();
      } else if (!record(opening.error) || Object.keys(opening.error).some(key => !['message', 'code'].includes(key)) || typeof opening.error.message !== 'string' ||
        opening.error.code !== undefined && !isErrnoCode(opening.error.code) || directory !== undefined) return invalid();
    } else if (opening.error !== undefined || directory !== undefined) return invalid();
  }
  if (!record(descriptions.stdin) || descriptions.stdin.kind !== "empty" || !record(descriptions.stdout) || descriptions.stdout.kind !== "stdout" ||
    !record(descriptions.stderr) || descriptions.stderr.kind !== "stderr") return invalid();
  if (!shellValue(value.source) || !equalValues(value.source, source)) throw new TypeError("Snapshot source does not match");
  if (value.version !== 332 || !integer(value.startedAt) || !Array.isArray(value.frames) || !environment(value) || !shellStatus(value.status) || value.frames.length === 0 && (value.status === -1 || value.status > 255) ||
    !Array.isArray(value.signals) || !value.signals.every(signal) || new Set(value.signals).size !== value.signals.length || value.frames.length === 0 && (value.signals.length !== 0 || value.childSignals !== 0) ||
    !integer(value.outputBytes) || !integer(value.inputBytes) || !integer(value.patternSteps) || !integer(value.arithmeticSteps) || !integer(value.globEntries) || !integer(value.globBytes) ||
    !bytes(value.stdout) || !bytes(value.stderr) || !integer(value.commands) || !integer(value.iterations) || !integer(value.sequence) || !record(value.limits)) return invalid();
  for (const [name, limit] of Object.entries(value.limits)) {
    if (!["maxCommands", "maxOutputBytes", "maxSyntaxDepth", "maxLoopIterations", "maxCallDepth", "maxInputBytes", "maxPipelineBytes", "maxHereDocumentBytes", "maxPatternSteps", "maxReadBytes", "maxArithmeticSteps", "maxArithmeticDepth", "maxGlobEntries", "maxGlobBytes", "maxTasks", "maxJobs", "maxPendingBytes", "maxPendingOperations"].includes(name) || !integer(limit)) return invalid();
  }
  if (!integer(value.limits.maxReadBytes) || !integer(value.limits.maxHereDocumentBytes) || !integer(value.limits.maxPipelineBytes) || !integer(value.limits.maxPatternSteps) ||
    !integer(value.limits.maxArithmeticSteps) || !integer(value.limits.maxArithmeticDepth) || !integer(value.limits.maxGlobEntries) || !integer(value.limits.maxGlobBytes) || !integer(value.limits.maxTasks) || !integer(value.limits.maxPendingBytes) || !integer(value.limits.maxPendingOperations)) return invalid();
  const root = value;
  const checkCatalogueOpening = (pending: unknown, path: Value, umask: number): void => {
    const opening = record(pending) && typeof pending.id === 'string' ? (root.openings as Record<string, unknown>)[pending.id] : undefined;
    if (!record(pending) || Object.keys(pending).some(key => key !== 'id') || typeof pending.id !== 'string' || !record(opening) || openingOwners.has(pending.id) ||
      !equalValues(opening.path as Value, path) || opening.mode !== 'r' || opening.exclusive !== false || opening.descriptor !== null ||
      opening.permissions !== (0o666 & ~umask) || (opening.phase === 'done' && opening.error === null) !== (root.retained as string[]).includes(pending.id)) return invalid();
    openingOwners.add(pending.id);
  };
  const checkCatalogue = (loading: unknown): void => {
    const description = record(loading) && typeof loading.descriptor === 'string' ? descriptions[loading.descriptor] : undefined;
    if (!record(loading) || !record(description) || description.kind !== 'file' || description.mode !== 'r' ||
      !(root.retained as string[]).includes(String(loading.descriptor)) || !bytes(loading.bytes) ||
      loading.bytes.length > Number(root.inputBytes) || loading.bytes.length > Math.min(Number((root.limits as Record<string, unknown>).maxReadBytes), limits.maxReadBytes ?? Infinity) ||
      description.position !== String(loading.bytes.length) || description.cursor !== 0 || !Array.isArray(description.bytes) || description.bytes.length !== 0 ||
      !['input', 'release'].includes(String(loading.phase)) || loading.phase === 'release' && description.read !== undefined) return invalid();
  };

  if (!strings(root.retained) || new Set(root.retained).size !== root.retained.length ||
    root.retained.some(id => !record(descriptions[id]) || !['file', 'document', 'capture'].includes(String(descriptions[id].kind))) ||
    root.closing !== null && (typeof root.closing !== 'string' || !root.retained.includes(root.closing))) return invalid();
  const ownedDescriptions = new Set<string>(root.retained);
  if (!strings(root.retainedPipes) || new Set(root.retainedPipes).size !== root.retainedPipes.length) return invalid();
  for (const id of root.retainedPipes) {
    if (!Object.hasOwn(root.pipes as object, id)) return invalid();
    for (const mode of ['r', 'w']) {
      const endpoint = id + ':' + mode;
      if (!Object.hasOwn(descriptions, endpoint)) return invalid();
      ownedDescriptions.add(endpoint);
    }
  }
  const ownedTasks = new Set<string>();
  const detachedStages = new Map<string, { owner: string; scope: number; frame: Extract<Snapshot['frames'][number], { kind: 'pipeline-join' }> }>();
  if (!Array.isArray(root.detachedPipelines) || root.detachedPipelines.length > Object.keys(root.tasks as object).length) return invalid();
  for (const entry of root.detachedPipelines) {
    if (!record(entry) || Object.keys(entry).some(key => !['owner', 'scope', 'frame'].includes(key)) ||
      typeof entry.owner !== 'string' || !decimal(entry.owner) || String(Number(entry.owner)) !== entry.owner || Number(entry.owner) >= nextTask || !integer(entry.scope) || !record(entry.frame)) return invalid();
    const frame = entry.frame;
    const command = integer(frame.script) && integer(frame.list) && integer(frame.command) ? program[frame.script]?.lists[frame.list]?.commands[frame.command] : undefined;
    if (frame.kind !== 'pipeline-join' || frame.phase !== 'body' || command?.kind !== 'pipeline' || frame.index !== command.stages.length ||
      !shellStatus(frame.status) || typeof frame.pipefail !== 'boolean' || frame.cancelling !== undefined || frame.close !== undefined || !record(frame.last) ||
      Object.keys(frame.last).some(key => !['phase', 'stdin', 'status'].includes(key)) || frame.last.phase !== 'done' || frame.last.stdin !== null || !integer(frame.last.status) || frame.last.status > 255 ||
      !strings(frame.pipes) || frame.pipes.length !== command.stages.length - 1 || !Array.isArray(frame.stages) || frame.stages.length !== command.stages.length - 1 || !frame.stages.some(stage => record(stage) && stage.status === null)) return invalid();
    for (const [index, stage] of frame.stages.entries()) {
      if (!record(stage) || !jobId(stage.id) || stage.status !== null && (!integer(stage.status) || stage.status > 255) || ownedTasks.has(stage.id)) return invalid();
      ownedTasks.add(stage.id);
      const task = (root.tasks as Record<string, unknown>)[stage.id];
      if (stage.status === null) {
        if (!record(task) || task.kind !== 'pipeline' || task.parent !== entry.owner || task.scope !== entry.scope || !Array.isArray(task.frames) || !record(task.frames[entry.scope]) ||
          task.frames[entry.scope].kind !== 'pipeline' || task.frames[entry.scope].index !== index || task.frames[entry.scope].script !== frame.script || task.frames[entry.scope].list !== frame.list || task.frames[entry.scope].command !== frame.command) return invalid();
        detachedStages.set(stage.id, entry as unknown as Snapshot['detachedPipelines'][number]);
      } else if (task !== undefined) return invalid();
    }
    for (const pipe of frame.pipes) for (const mode of ['r', 'w']) {
      const endpoint = pipe + ':' + mode, description = descriptions[endpoint];
      if (!record(description) || description.kind !== 'pipe' || description.mode !== mode || ownedDescriptions.has(endpoint)) return invalid();
      ownedDescriptions.add(endpoint);
    }
  }
  const ownedInvocations = new Set<string>();
  const endpoints = new Map<string, number>();
  const processEndpoints = new Set<string>();
  if (!Array.isArray(root.retainedEndpoints) || root.closingEndpoint !== null && (!integer(root.closingEndpoint) || root.closingEndpoint >= root.retainedEndpoints.length)) return invalid();
  for (const entry of root.retainedEndpoints) {
    const description = record(entry) && typeof entry.descriptor === 'string' ? descriptions[entry.descriptor] : undefined;
    if (!record(entry) || typeof entry.owner !== 'string' || !decimal(entry.owner) || String(Number(entry.owner)) !== entry.owner || Number(entry.owner) >= nextTask ||
      typeof entry.descriptor !== 'string' || !record(description) || description.kind !== 'pipe' || description.mode === 'rw' || processEndpoints.has(entry.owner + ':' + entry.descriptor)) return invalid();
    processEndpoints.add(entry.owner + ':' + entry.descriptor);
    endpoints.set(entry.descriptor, (endpoints.get(entry.descriptor) ?? 0) + 1);
  }
  const writeOwners = new Map<string, { descriptor: string; bytes: number[]; offset: number; ready: boolean }>();
  let pendingBytes = 0, pendingOperations = 0;
  for (const directory of Object.values(value.directories)) if (record(directory) && record(directory.read)) {
    pendingBytes += Number(directory.read.bytes); pendingOperations++;
  }
  for (const description of Object.values(descriptions)) if (record(description) && description.kind === 'file' && record(description.read)) {
    pendingBytes += Number(description.read.size); pendingOperations++;
  }
  for (const description of Object.values(descriptions)) if (record(description) && description.kind === 'file' && record(description.write)) {
    pendingBytes += (description.write.bytes as number[]).length; pendingOperations++;
  }
  for (const description of Object.values(descriptions)) if (record(description) && description.kind === 'file' && record(description.probe)) pendingOperations++;
  for (const opening of [...Object.values(value.openings), ...Object.values(value.directoryOpenings), ...Object.values(value.globStats), ...Object.values(value.descriptorResolutions), ...Object.values(value.directoryChecks)]) { pendingBytes += valueBytes((opening as { path: Value }).path).length; pendingOperations++; }
  for (const resolution of [...Object.values(value.descriptorResolutions), ...Object.values(value.directoryChecks)]) if (record(resolution) && resolution.phase === 'done' && resolution.value !== null) pendingBytes += valueBytes(resolution.value as Value).length;
  for (const check of Object.values(value.predicateChecks)) {
    const request = check as { cwd: string; operands: Value[] };
    pendingBytes += valueBytes(request.cwd).length + request.operands.reduce((size, value) => size + valueBytes(value).length, 0); pendingOperations++;
  }
  const taskEntries = Object.entries(root.tasks as Record<string, unknown>);
  const ownedProcessIds = new Set<string>();
  if (taskEntries.length > Number((root.limits as Record<string, unknown>).maxTasks)) return invalid();
  for (const [id, task] of [['0', root], ...taskEntries] as [string, unknown][]) {
    if (!record(task) || !Array.isArray(task.frames) || !environment(task) || !shellStatus(task.status) ||
      !Array.isArray(task.signals) || !task.signals.every(signal) || new Set(task.signals).size !== task.signals.length) return invalid();
    if (task.stopped !== undefined && (!isStopSignal(task.stopped) || !task.frames.length || task.signals.includes('CONT') ||
      task.stopped !== 'STOP' && Object.hasOwn(task.traps as object, task.stopped))) return invalid();
    if (Object.keys(task.globalWrites as object).some(name => !(task.frames as unknown[]).some(frame => record(frame) && record(frame.locals) && Object.hasOwn(frame.locals, name)))) return invalid();
    if (!Array.isArray(task.writes) || task.writes.length && task.boundary === null || task.boundary !== null && (!record(task.boundary) || typeof task.boundary.kind !== 'string' ||
      task.boundary.kind === 'finished' || task.boundary.kind === 'foreground-finished' || task.boundary.kind === 'waiting' ||
      !(shellValue(task.boundary.source) || bytes(task.boundary.source)) || !equalValues(task.boundary.source, source) && !compounds.has(JSON.stringify(task.boundary.source)) && !sources.has(JSON.stringify(task.boundary.source)) && !prompts.has(JSON.stringify(task.boundary.source)) && !references.has(JSON.stringify(task.boundary.source)) ||
      !integer(task.boundary.sequence) || task.boundary.sequence > Number(root.sequence))) return invalid();
    for (const write of task.writes) {
      if (!record(write) || typeof write.descriptor !== 'string') return invalid();
      const description = descriptions[write.descriptor];
      if (!record(description) || (description.kind === 'file' ? !['w', 'a', 'rw'].includes(String(description.mode)) : description.kind !== 'pipe' || description.mode === 'r') ||
        !(shellValue(write.source) || bytes(write.source)) || !equalValues(write.source, source) && !compounds.has(JSON.stringify(write.source)) && !sources.has(JSON.stringify(write.source)) && !prompts.has(JSON.stringify(write.source)) && !references.has(JSON.stringify(write.source)) ||
        !bytes(write.bytes) || !integer(write.offset) || write.offset > (write.bytes as number[]).length || typeof write.announced !== 'boolean' || !write.announced && write.offset !== 0 ||
        (description.kind === 'file' ? typeof write.id !== 'string' || !write.id.length || write.id.includes(':') || writeOwners.has(write.id) : write.id !== undefined)) return invalid();
      if (description.kind === 'file') writeOwners.set(String(write.id), { descriptor: write.descriptor, bytes: write.bytes as number[], offset: write.offset as number, ready: write.announced === true });
      pendingBytes += (write.bytes as number[]).length; pendingOperations++;
    }
    let scope = 0;
    if (id !== '0') {
      if (Object.keys(task).some(key => !['kind', 'random', 'seconds', 'argv0', 'diagnosticName', 'currentCommand', 'processId', 'subshellLevel', 'aliases', 'expand_aliases', 'disabledBuiltins', 'namerefs', 'readonlyVariables', 'tracedVariables', 'caseAttributes', 'integers', 'getopts', 'umask', 'jobs', 'inheritedJobs', 'currentJob', 'previousJob', 'lastBackground', 'variables', 'globalWrites', 'inheritedEnvironment', 'exported', 'functions', 'positional', 'cwd', 'directoryStack', 'fds', 'closeOnExec', 'traps', 'inheritedTraps', 'exitTrapFired',
        'functrace', 'errtrace', 'errexit', 'pipefail', 'nounset', 'noglob', 'braceexpand', 'nocasematch', 'patsub_replacement', 'nullglob', 'dotglob', 'nocaseglob', 'globskipdots', 'globignore', 'failglob', 'globstar', 'noclobber', 'varredir_close', 'execfail', 'extdebug', 'extglob', 'lastpipe', 'localvar_inherit', 'localvar_unset', 'promptvars', 'arithmeticExpanded', 'assoc_expand_once', 'noexpand_translation', 'messageLanguage', 'physical', 'allexport', 'inherit_errexit', 'monitor', 'notify', 'jobControl', 'frames', 'status', 'signals', 'shellSignals', 'childSignals', 'stopped', 'writes', 'boundary', 'parent', 'scope', 'endpoints'].includes(key))) return invalid();
      if (task.kind !== 'pipeline' && task.kind !== 'background' || !decimal(id) || Number(id) < 3 || String(Number(id)) !== id || Number(id) >= Number(root.nextTask) || typeof task.parent !== 'string' ||
        !decimal(task.parent) || Number(task.parent) >= Number(id) || !integer(task.scope) || !strings(task.endpoints) || new Set(task.endpoints).size !== task.endpoints.length) return invalid();
      scope = task.scope;
      const parent = task.parent === '0' ? root : (root.tasks as Record<string, unknown>)[task.parent];
      if (task.kind === 'pipeline' && !detachedStages.has(id) && (!record(parent) || !Array.isArray(parent.frames) || !record(parent.frames[scope]) || parent.frames[scope].kind !== 'pipeline-join' ||
        !record(task.frames[scope]) || task.frames[scope].kind !== 'pipeline')) return invalid();
      if (task.kind === 'background') {
        if (!record(task.frames[scope]) || task.frames[scope].kind !== 'background') return invalid();
        ownedTasks.add(id);
      }
      const launch = task.frames[scope], ancestor = task.frames.slice(0, scope).findLast(entry => record(entry) && (entry.kind === 'background' || entry.kind === 'pipeline'));
      if (!record(launch) || !record(launch.saved)) return invalid();
      const join = detachedStages.get(id)?.frame ?? (record(parent) && Array.isArray(parent.frames) ? parent.frames[scope] : undefined);
      const first = record(join) && Array.isArray(join.stages) ? join.stages[0] : undefined;
      const expectedGroup = launch.saved.jobControl && launch.substitution === undefined ? task.kind === 'background' ? id : record(first) ? first.id : undefined
        : record(ancestor) ? ancestor.group : '0';
      if (launch.group !== expectedGroup) return invalid();
      for (const endpoint of task.endpoints) {
        const description = descriptions[endpoint];
        if (!record(description) || description.kind !== 'pipe' || description.mode === 'rw') return invalid();
        endpoints.set(endpoint, (endpoints.get(endpoint) ?? 0) + 1);
      }
    }
    const isolated = task.frames.slice(id === '0' ? 0 : scope + 1).filter(frame => record(frame) &&
      (frame.kind === 'subshell' || frame.kind === 'substitution') && (frame.phase === 'body' || frame.phase === 'finish'));
    let processId = id === '0' ? '2' : id;
    if (ownedProcessIds.has(processId)) return invalid();
    ownedProcessIds.add(processId);
    for (let index = 0; index < isolated.length; index++) {
      const frame = isolated[index]!;
      if (!record(frame.saved) || frame.saved.processId !== processId) return invalid();
      const next = isolated[index + 1];
      const childId = next && record(next.saved) ? next.saved.processId : task.processId;
      const launch = id === '0' ? undefined : task.frames[scope];
      const command = record(launch) && integer(launch.script) && integer(launch.list) && integer(launch.command)
        ? program[launch.script]?.lists[launch.list]?.commands[launch.command] : undefined;
      const shared = frame.kind === 'subshell' && record(launch) &&
        (launch.kind === 'background' && launch.script === frame.script && launch.list === frame.list && launch.command === frame.command ||
          launch.kind === 'pipeline' && command?.kind === 'pipeline' && integer(launch.index) && command.stages[launch.index] === frame.script && frame.list === 0 && frame.command === 0);
      if (!jobId(childId) || (shared ? childId !== processId : Number(childId) <= Number(processId) || ownedProcessIds.has(childId))) return invalid();
      ownedProcessIds.add(childId); processId = childId;
    }
    if (task.processId !== processId) return invalid();
    const value = { ...root, ...task };
    const owner = task.parent === '0' ? root : (root.tasks as Record<string, unknown>)[String(task.parent)];
    const join = record(owner) && Array.isArray(owner.frames) ? owner.frames[scope] : undefined;
    const cancellation = record(owner) && Array.isArray(owner.frames) ? owner.frames.slice(scope + 1).findLast(entry => record(entry) && entry.kind === 'unwind') : undefined;
    const cancelledUnwind = (frame: Record<string, unknown>): boolean => {
      if (frame.kind !== 'unwind' || !integer(frame.script) || frame.target !== scope || frame.action !== 'exit' || frame.list !== 0 || frame.command !== 0) return false;
      if (task.kind === 'pipeline' && record(join) && join.kind === 'pipeline-join' &&
        (join.cancelling === 'KILL' && frame.interrupt === 'KILL' || join.cancelling === true && frame.interrupt === 'TERM') &&
        record(cancellation) && sources.get(JSON.stringify(`exit ${cancellation.status}`))?.has(frame.script)) return true;
      if (task.kind !== 'background') return false;
      for (const candidate of [root, ...Object.values(root.tasks as Record<string, unknown>)]) {
        if (!record(candidate) || !Array.isArray(candidate.frames)) continue;
        const frames = candidate.frames.slice(candidate === root ? 0 : Number(candidate.scope) + 1);
        const transfer = frames.findLast(entry => record(entry) && entry.kind === 'unwind');
        if (!record(transfer) || !sources.get(JSON.stringify(`exit ${transfer.status}`))?.has(frame.script)) continue;
        for (const foreground of frames) {
          if (!record(foreground) || foreground.kind !== 'fg' && foreground.kind !== 'foreground-wait' || foreground.phase !== 'wait' ||
            !(foreground.cancelling === 'KILL' && frame.interrupt === 'KILL' || foreground.cancelling === true && frame.interrupt === 'TERM')) continue;
          const scope = Array.isArray(task.frames) ? task.frames[Number(task.scope)] : undefined;
          if (record(scope) && scope.group === foreground.selected) return true;
        }
      }
      return false;
    };
    if (!Array.isArray(value.frames) || !record(value.limits) || !integer(value.commands) || !integer(value.patternSteps) ||
      !integer(value.iterations) || !integer(value.arithmeticSteps) || !integer(value.limits.maxArithmeticSteps) || !integer(value.limits.maxArithmeticDepth) || !integer(value.globBytes) || !integer(value.globEntries)) return invalid();
  const calls = value.frames.filter(frame => record(frame) && (frame.kind === "call" || frame.kind === "eval" || frame.kind === "source" || frame.kind === "trap"));
  let parameters = 0;
  const words: Word[] = [];
  for (const script of program) for (const list of script.lists) for (const command of list.commands) {
    words.push(...command.redirects.map(redirect => redirect.word));
    if (command.kind === "coproc" || command.kind === "simple" || command.kind === "for" || command.kind === "select" || command.kind === "case" || command.kind === 'conditional') words.push(...command.words ?? []);
    else if (command.kind === 'arithmetic-command') { words.push(command.expression); parameters++; }
    else if (command.kind === 'arithmetic-for') { words.push(...command.expressions); parameters++; }
  }
  while (words.length) {
    const word = words.pop()!;
    if (word.array) { parameters += 2; words.push(...word.array.words); }
    for (const part of word.parts) if (part.kind === "parameter" || part.kind === 'arithmetic' || part.kind === 'arithmetic-subscript') { parameters++; words.push(part.word); if (part.kind === 'parameter' && part.subscript) words.push(part.subscript); }
  }
  const externalScopes = value.frames.filter(frame => frame.kind === 'subshell' && frame.externalRedirection === true).length;
  if (calls.length > value.commands || value.frames.length > (program.length * 7 + parameters) * (calls.length + value.frames.filter(frame => frame.kind === 'prompt').length + 1) + externalScopes + 1) return invalid();
  const identityFrames: Record<string, unknown>[] = [];
  for (const frame of value.frames) {
    if (frame.stacked || frame.argumentCount !== undefined) identityFrames.push(frame);
    if (!record(frame.cleanup) || frame.cleanup.calls === undefined) continue;
    const archived = frame.cleanup.calls;
    if (frame.kind !== 'unwind' || !Array.isArray(archived) || archived.length > Number(value.commands)) return invalid();
    for (const call of archived) {
      if (!record(call) || call.kind !== 'call' || call.stacked !== true || !shellValue(call.name) || !values(call.args) ||
        !integer(call.script) || !integer(call.list) || !integer(call.command) || !integer(call.body) ||
        program[call.script]?.lists[call.list]?.commands[call.command]?.kind !== 'simple' ||
        !functions.has(call.body) || !equalValues(functions.get(call.body)!, call.name) ||
        call.argumentCount !== undefined && (!integer(call.argumentCount) || call.argumentCount !== call.args.length) ||
        Object.keys(call).some(key => !['kind', 'stacked', 'name', 'script', 'list', 'command', 'body', 'args', 'argumentCount'].includes(key))) return invalid();
    }
    identityFrames.push(...(archived as Record<string, unknown>[]).toReversed());
  }
  const callFrames = identityFrames.filter(frame => frame.stacked).toReversed();
  const argumentFrames = identityFrames.filter(frame => frame.argumentCount !== undefined).toReversed();
  const counts = (value.variables as Snapshot['variables']).BASH_ARGC as { elements: [Value, Value][]; argumentStack?: unknown };
  const arguments_ = (value.variables as Snapshot['variables']).BASH_ARGV as { elements: [Value, Value][] };
  if (counts.elements.length !== argumentFrames.length + Number(counts.argumentStack === undefined || record(counts.argumentStack) && counts.argumentStack.read === true)) return invalid();
  let argumentOffset = 0;
  for (const [index, frame] of argumentFrames.entries()) {
    if (!values(frame.args) || !shellValue(frame.name)) return invalid();
    const args: Value[] = frame.kind === 'source' && frame.args.length === 0 ? [frame.name] : frame.args;
    if (counts.elements[index]?.[1] !== String(frame.argumentCount) || !frame.argumentRebased && (frame.argumentCount !== args.length ||
      args.toReversed().some((entry, offset) => !equalValues(entry, arguments_.elements[argumentOffset + offset]?.[1] ?? '')))) return invalid();
    argumentOffset += Number(frame.argumentCount);
  }
  for (const name of ['FUNCNAME', 'BASH_SOURCE', 'BASH_LINENO']) {
    const stack = (value.variables as Record<string, unknown>)[name];
    if (!record(stack) || !stack.callStack) { if (name !== 'FUNCNAME') return invalid(); else continue; }
    if (Boolean(stack.unassigned) !== (name === 'FUNCNAME' && !callFrames.some(frame => frame.kind === 'call')) &&
      !(name === 'FUNCNAME' && stack.unassigned && !value.frames.some(frame => frame.kind === 'call' && frame.stacked)) ||
      (stack.elements as [Value, Value][]).some(([key, entry]) => {
        const frame = callFrames[Number(key)];
        if (!frame) return true;
        const expected = name === 'FUNCNAME' ? frame.kind === 'call' ? frame.name : 'source'
          : name === 'BASH_LINENO' ? String(program[Number(frame.script)]?.lists[Number(frame.list)]?.commands[Number(frame.command)]?.endLine) : frame.kind === 'source' ? frame.name : (root.sources as Snapshot['sources']).findLast(source => source.script <= Number(frame.body))?.filename ?? 'environment';
        return !shellValue(expected) || !equalValues(entry, expected);
      })) return invalid();
  }
  let arithmeticDepth = 0;
  for (let index = 0; index < value.frames.length; index++) {
    const owned = index < scope ? new Set<string>() : ownedDescriptions;
    const frame: unknown = value.frames[index];
    if (!record(frame) || !integer(frame.list) || !integer(frame.script)) return invalid();
    if (frame.argumentCount !== undefined && (!integer(frame.argumentCount) || frame.stacked !== true && !(frame.kind === 'source' && frame.phase === 'finish') || frame.kind !== 'call' && frame.kind !== 'source')) return invalid();
    if (frame.argumentRebased !== undefined && (frame.argumentRebased !== true || frame.kind !== 'source' || !Array.isArray(frame.args) || frame.args.length !== 0 || frame.argumentCount === undefined || counts.argumentStack !== undefined)) return invalid();
    if (frame.stacked !== undefined && (frame.stacked !== true || frame.kind !== 'call' && frame.kind !== 'source' || ['read', 'enter'].includes(String(frame.phase)))) return invalid();
    if (frame.warning !== undefined && frame.kind !== 'script') return invalid();
    if (frame.visible !== undefined && frame.kind !== 'declaration') return invalid();
    if ((frame.redirecting !== undefined || frame.redirectFailure !== undefined || frame.redirectionOnly !== undefined || frame.externalRedirection !== undefined) && frame.kind !== 'subshell') return invalid();
    if (frame.removedLocals !== undefined) {
      if (frame.kind !== 'subshell' && frame.kind !== 'substitution' || !frame.saved || !Array.isArray(frame.removedLocals) || !frame.removedLocals.length) return invalid();
      const removed = new Set<string>();
      for (const entry of frame.removedLocals) {
        if (!record(entry) || !integer(entry.index) || entry.index >= index || typeof entry.name !== 'string' || !identifier(entry.name) ||
          !locals({ [entry.name]: entry.binding })) return invalid();
        const owner = value.frames[entry.index];
        if (!record(owner) || !record(owner.locals) || Object.hasOwn(owner.locals, entry.name) || removed.has(entry.index + ':' + entry.name)) return invalid();
        removed.add(entry.index + ':' + entry.name);
      }
    }
    if (frame.emptyStatus !== undefined && (frame.kind !== 'source' || !shellStatus(frame.emptyStatus))) return invalid();
    if (frame.returning !== undefined && (frame.kind !== 'call' && frame.kind !== 'source' || (frame.phase !== 'finish' && !(frame.kind === 'source' && frame.phase === 'body' && record(frame.returning) && frame.returning.handled === false && frame.returning.status === 2 &&
      record(value.frames[index + 1]) && value.frames[index + 1].kind === 'script' && program[Number(value.frames[index + 1].script)]?.error !== undefined)) || !record(frame.returning) ||
      !shellStatus(frame.returning.status) || !shellStatus(frame.returning.prior) || typeof frame.returning.handled !== 'boolean')) return invalid();
    if (frame.errorTrapped !== undefined && frame.kind !== 'and-or') return invalid();
    if (frame.subshellFailure !== undefined && frame.kind !== 'unwind') return invalid();
    if (frame.diagnostic !== undefined && frame.kind !== 'word' && frame.kind !== 'bad-substitution') return invalid();
    if (frame.replacementScope !== undefined && frame.kind !== 'simple') return invalid();
    if (frame.replacement !== undefined && frame.kind !== 'call' && frame.kind !== 'unwind' && frame.kind !== 'subshell' && frame.kind !== 'simple') return invalid();
    if (frame.returnStatus !== undefined && (frame.kind !== 'unwind' || frame.action !== 'return' || !shellStatus(frame.returnStatus))) return invalid();
    const localOptions = frame.localOptions;
    if (localOptions !== undefined && (!['call', 'subshell', 'substitution', 'pipeline', 'background'].includes(String(frame.kind)) ||
      !['body', 'finish', 'leave', 'close'].includes(String(frame.phase)) || !value.frames.slice(0, index + 1).some(entry => record(entry) && entry.kind === 'call') ||
      !record(localOptions) || Object.keys(localOptions).length !== localOptionNames.length || !localOptionNames.every(name => typeof localOptions[name] === 'boolean'))) return invalid();
    const script = program[frame.script];
    if (!script) return invalid();
    const parent = value.frames[index - 1] as Record<string, unknown> | undefined;
    if (frame.processes !== undefined) {
      if (!Array.isArray(frame.processes) || !frame.processes.length ||
        !(frame.kind === 'and-or' && integer(frame.command) && frame.command > 0 && (index > scope || id === '0') ||
          frame.kind === 'background' && frame.foreground === true && frame.phase === 'body' && index === scope && id !== '0')) return invalid();
      for (const resource of frame.processes) {
        const description = record(resource) && typeof resource.descriptor === 'string' ? descriptions[resource.descriptor] : undefined;
        if (!record(resource) || !integer(resource.fd) || typeof resource.descriptor !== 'string' ||
          !record(description) || description.kind !== 'pipe' || resource.closing !== undefined && resource.closing !== true ||
          processEndpoints.has(id + ':' + resource.descriptor)) return invalid();
        processEndpoints.add(id + ':' + resource.descriptor);
        endpoints.set(resource.descriptor, (endpoints.get(resource.descriptor) ?? 0) + 1);
      }
    }
    if (frame.shell !== undefined && frame.kind !== 'signal') return invalid();
    if (frame.loopFlow !== undefined) {
      const flow = frame.loopFlow;
      const boundary = value.frames.slice(0, index).findLastIndex(entry => entry.kind === 'call' || (entry.kind === 'subshell' || entry.kind === 'substitution') && (entry.phase === 'body' || entry.phase === 'finish') || entry.kind === 'pipeline' || entry.kind === 'background' || entry.kind === 'trap' && entry.signal === 'EXIT');
      const loops = value.frames.slice(boundary + 1, index).filter(entry => ['for', 'select', 'arithmetic-for', 'while', 'until'].includes(String(entry.kind))).length;
      if (frame.kind !== 'script' || !record(flow) || !integer(flow.script) || !integer(flow.list) || !integer(flow.command) ||
        program[flow.script]?.lists[flow.list]?.commands[flow.command]?.kind !== 'simple' || typeof flow.admitted !== 'boolean' ||
        !integer(flow.breaks) || !integer(flow.continues) || flow.breaks + flow.continues === 0 || Math.max(flow.breaks, flow.continues) > Number(root.sequence) ||
        flow.admitted && (Math.max(flow.breaks, flow.continues) > loops || !parent || !(parent.phase === 'body' && ['for', 'select', 'arithmetic-for', 'group', 'case', 'if', 'while', 'until'].includes(String(parent.kind)) ||
          parent.phase === 'condition' && ['if', 'while', 'until'].includes(String(parent.kind))) ||
          script.lists.length !== 1 || script.lists[0]!.commands.length !== 1 || script.lists[0]!.background) ||
        Object.keys(flow).some(key => !['script', 'list', 'command', 'breaks', 'continues', 'admitted'].includes(key))) return invalid();
    }
    if (frame.initializeRoot !== undefined && (frame.kind !== 'arithmetic-reference' || frame.initializeRoot !== true || frame.rejectedRoot !== null)) return invalid();
    if (frame.rootWarnings !== undefined && (frame.kind !== 'arithmetic-reference' || frame.rejectedRoot !== null || !strings(frame.rootWarnings) || frame.rootWarnings.length === 0 || !frame.rootWarnings.every(identifier))) return invalid();
    if (frame.kind === 'binding-reference' && parent?.kind === 'read' ? typeof frame.readRoot !== 'string' || !identifier(frame.readRoot) : frame.readRoot !== undefined) return invalid();
    if (frame.rejectedRoot !== undefined && frame.kind !== 'arithmetic-reference' && frame.kind !== 'binding-reference') return invalid();
    if (frame.arithmeticTruncated !== undefined && frame.kind !== 'arithmetic-reference') return invalid();
    if (integer(frame.reference) && literalSources.has(frame.reference) &&
      !['word', 'read-target', 'unset', 'unwind', 'arithmetic-reference'].includes(String(frame.kind)) && !(frame.kind === 'binding-reference' && parent?.kind === 'printf')) return invalid();
    const evaluation = frame.kind === 'parameter' ? frame.indexEvaluation : frame.evaluation;
    if (record(evaluation) && Array.isArray(evaluation.frames)) {
      for (const entry of evaluation.frames) if (record(entry) && record(entry.selected) && entry.selected.local !== undefined) {
        const local = entry.selected.local;
        if (!integer(local) || local >= index || !record(value.frames[local]?.locals) || typeof entry.selected.name !== 'string' || !Object.hasOwn(value.frames[local]!.locals as object, entry.selected.name)) return invalid();
      }
      const ceiling = Math.min(Number(value.limits.maxArithmeticDepth), limits.maxArithmeticDepth ?? Infinity);
      if (evaluation.frames.filter(entry => record(entry) && entry.kind === 'node' && entry.role === 'expression').length + arithmeticDepth > ceiling) return invalid();
      arithmeticDepth += evaluation.frames.filter(entry => record(entry) && entry.kind === 'program').length;
      if (arithmeticDepth > ceiling) return invalid();
    }
    if (record(evaluation) && evaluation.error === null && Array.isArray(evaluation.frames)) {
      const pending = evaluation.frames.at(-1);
      if (record(pending) && (pending.phase === 'select' || pending.phase === 'write-select' && pending.selected === null) && value.frames[index + 1]?.kind !== 'arithmetic-reference' &&
        !(value.frames[index + 1]?.kind === 'unwind' && (signal(value.frames[index + 1]?.interrupt) || (value.frames[index + 1]?.interrupt === 'parameter' || value.frames[index + 1]?.interrupt === 'readonly' || value.frames[index + 1]?.interrupt === 'arithmetic') && value.frames[index + 1]?.reference !== undefined))) return invalid();
    }
    if (frame.retaining !== undefined) {
      if (frame.kind !== 'declaration' && frame.kind !== 'export' || frame.phase !== 'apply' || frame.kind === 'declaration' && (frame.local || frame.global) || !record(frame.retaining) || !shellValue(frame.retaining.value) ||
        !integer(frame.retaining.remaining) || frame.retaining.remaining < 1 || frame.retaining.remaining > 2 || !record(frame.integer) || !shellValue(frame.integer.source) || !equalValues(frame.integer.source, frame.retaining.value) ||
        !Array.isArray(frame.args) || !integer(frame.index) || !shellValue(frame.args[frame.index]) || !record(frame.assignments) || (frame.kind === 'export' ? frame.remove || frame.functions || frame.compound !== undefined : !(frame.exportSet || frame.readonlySet && !frame.readonlyUnset))) return invalid();
      const argument = frame.args[frame.index], equals = indexValue(argument, '='), name = record(frame.binding) ? frame.binding.name : equals < 0 ? argument : sliceValue(argument, 0, equals > 0 && sliceValue(argument, equals - 1, equals) === '+' ? equals - 1 : equals);
      if (typeof name !== 'string' || !Object.hasOwn(frame.assignments, name) || frame.args[0] === 'readonly' && (equals < 0 || frame.arrayKind !== null) && frame.retaining.remaining !== 1) return invalid();
      if (frame.kind === 'export' && (equals < 1 || frame.retaining.remaining === 2 && !equalValues(frame.retaining.value, sliceValue(argument, equals + 1)))) return invalid();
    }
    if (frame.kind === 'declaration' && frame.namerefUnset === true && frame.namerefSet === false && frame.local === false &&
      frame.binding !== undefined && frame.namerefRemoval === undefined) return invalid();
    if (frame.namerefRemoval !== undefined) {
      const removal = frame.namerefRemoval;
      if (frame.kind !== 'declaration' || frame.namerefUnset !== true || frame.namerefSet !== false || frame.local !== false ||
        !record(removal) || typeof removal.name !== 'string' || !identifier(removal.name) || typeof removal.applied !== 'boolean' ||
        !record(frame.binding) || removal.applied !== (frame.binding.reference !== null) || Object.keys(removal).some(key => key !== 'name' && key !== 'applied')) return invalid();
    }
    if (frame.integer !== undefined) {
      if (!['word', 'array-assignment', 'parameter', 'read', 'read-target', 'mapfile', 'for', 'select', 'declaration', 'export', 'getopts', 'printf', 'directory-change'].includes(String(frame.kind)) ||
        !record(frame.integer) || !shellValue(frame.integer.source) || frame.integer.base !== undefined && !shellValue(frame.integer.base) || frame.integer.value !== null && !number(frame.integer.value)) return invalid();
      const child = value.frames[index + 1];
      if (frame.integer.value === null && child?.kind !== 'integer-value') return invalid();
      if (frame.kind === 'export' && !frame.remove && Array.isArray(frame.args) && integer(frame.index) && shellValue(frame.args[frame.index]) && record(frame.assignments)) {
        const argument = frame.args[frame.index], equals = indexValue(argument, '='), name = record(frame.binding) ? frame.binding.name : sliceValue(argument, 0, equals > 0 && sliceValue(argument, equals - 1, equals) === '+' ? equals - 1 : equals);
        if (equals > 0 && typeof name === 'string' && Object.hasOwn(frame.assignments, name) && frame.retaining === undefined) return invalid();
      }
    }
    if (frame.binding !== undefined) {
      if (!['word', 'array-assignment', 'declaration', 'export', 'read', 'mapfile', 'getopts', 'select', 'simple', 'coproc', 'printf', 'descriptor-binding', 'descriptor-target', 'conditional', 'read-target', 'unset', 'directory-change'].includes(String(frame.kind))) return invalid();
      if (frame.kind === 'descriptor-target' && (frame.phase === 'expand' || !record(frame.binding) || frame.binding.reference !== null)) return invalid();
      if ((frame.kind === 'read-target' || frame.kind === 'unset') && (!record(frame.binding) || frame.binding.name !== frame.name || frame.binding.reference !== null || !integer(frame.binding.local) || frame.kind === 'unset' && !['subscript', 'evaluate', 'remove', 'error'].includes(String(frame.phase)))) return invalid();
      if (frame.kind === 'coproc' && !['pid', 'finish'].includes(String(frame.phase))) return invalid();
      if (frame.kind === 'select' && !['assign', 'reply', 'next', 'prompt-value', 'columns'].includes(String(frame.phase))) return invalid();
      const binding = frame.binding;
      if (!record(binding) || typeof binding.name !== 'string' || !storedName(binding.name) || !shellValue(binding.target) ||
        typeof binding.ready !== 'boolean' || typeof binding.unreadable !== 'boolean' ||
        binding.key !== null && !shellValue(binding.key) || binding.arrayKind !== null && binding.arrayKind !== 'indexed' && binding.arrayKind !== 'associative') return invalid();
      if (binding.local !== undefined && (!integer(binding.local) || binding.local >= index || !record(value.frames[binding.local]?.locals) || !Object.hasOwn(value.frames[binding.local]!.locals as object, binding.name))) return invalid();
      if (binding.reference === null) {
        if (binding.target !== binding.name || binding.key !== null || binding.arrayKind !== null || !binding.ready || binding.unreadable) return invalid();
      } else if (!integer(binding.reference) || !references.get(JSON.stringify(joinValues([binding.target, '='])))?.has(binding.reference) ||
        (binding.ready ? binding.key === null || binding.arrayKind === null : binding.key !== null || binding.arrayKind !== null || binding.unreadable || value.frames[index + 1]?.kind !== 'binding-reference')) return invalid();
    }
    if (frame.kind === 'integer-value') {
      if (!parent || !record(parent.integer) || frame.script !== parent.script || frame.list !== parent.list || frame.command !== parent.command || frame.prefix !== true ||
        !['evaluate', 'finish', 'error'].includes(String(frame.phase)) || (frame.phase === 'finish') !== (parent.integer.value !== null)) return invalid();
      if (frame.addend !== undefined && (parent.integer.base === undefined || !number(frame.addend)) || frame.phase === 'finish' && (frame.addend === undefined) !== (parent.integer.base === undefined)) return invalid();
      if (frame.evaluation === null) { if (frame.phase !== 'evaluate') return invalid(); }
      else {
        checkArithmetic(frame.evaluation, frame.addend === undefined ? parent.integer.base ?? parent.integer.source : parent.integer.source, String(frame.phase), value.limits.maxArithmeticSteps, value.limits.maxArithmeticDepth, value.arithmeticSteps);
        if (frame.phase === 'finish' && (!record(frame.evaluation) || !number(frame.evaluation.value) || (frame.addend === undefined ? frame.evaluation.value : String(BigInt.asIntN(64, BigInt(frame.addend as string) + BigInt(frame.evaluation.value)))) !== parent.integer.value)) return invalid();
      }
      continue;
    }
    if (frame.kind === 'descriptor-binding') {
      const wrapper = value.frames[index - 2];
      const command = integer(frame.command) ? script.lists[frame.list]?.commands[frame.command] : undefined;
      const redirection = wrapper?.kind === 'redirect' && integer(wrapper.index) ? command?.redirects[wrapper.index] : undefined;
      if (!parent || frame.script !== parent.script || frame.list !== parent.list || frame.command !== parent.command ||
        parent.kind === 'simple' && Array.isArray(parent.args) && parent.args.length === 0 ||
        !redirection || typeof redirection.variable !== 'string' || !identifier(redirection.variable) ||
        frame.phase !== 'bind' || !integer(frame.fd) || frame.fd < 10 || wrapper?.phase !== 'variable' || wrapper.selected !== frame.fd) return invalid();
      continue;
    }
    if (frame.kind === 'read-target' || frame.kind === 'descriptor-target' || frame.kind === 'wait-target') {
      if (!parent || frame.script !== parent.script || frame.list !== parent.list || frame.command !== parent.command ||
        !['expand', 'subscript', 'evaluate', 'write', 'error'].includes(String(frame.phase)) || frame.prefix !== (frame.kind === 'read-target') || !integer(frame.reference) ||
        typeof frame.name !== 'string' || !(frame.kind === 'read-target' ? storedName(frame.name) : identifier(frame.name)) || !shellValue(frame.expression) ||
        frame.readReference !== undefined && (frame.kind !== 'read-target' || !shellValue(frame.readReference)) ||
        frame.descriptorReference !== undefined && (!shellValue(frame.descriptorReference) || frame.kind !== 'descriptor-target' || frame.fd === null || frame.descriptorInteger !== undefined) ||
        frame.descriptorInteger !== undefined && (frame.descriptorInteger !== true || frame.kind !== 'descriptor-target' || frame.fd === null || frame.phase === 'expand') ||
        frame.descriptorError !== undefined && (!shellValue(frame.descriptorError) || identifier(frame.descriptorError) || frame.descriptorInteger !== undefined || frame.kind !== 'descriptor-target' || frame.phase === 'expand' || frame.binding !== undefined || frame.descriptorCircular !== undefined) ||
        frame.descriptorCircular !== undefined && (frame.descriptorCircular !== true && frame.descriptorCircular !== 'warn' || frame.kind !== 'descriptor-target' || frame.phase === 'expand' || !record(frame.binding) || frame.binding.name !== frame.name || frame.binding.local !== undefined)) return invalid();
      if (frame.kind === 'read-target') {
        if (parent.kind !== 'read' || parent.phase !== 'target' || frame.fd !== undefined || !integer(parent.index) || !values(parent.names) || parent.index >= parent.names.length ||
          !references.get(JSON.stringify(joinValues([frame.readReference as Value ?? parent.names[parent.index]!, '='])))?.has(frame.reference)) return invalid();
      } else if (frame.kind === 'wait-target') {
        if (parent.kind !== 'wait' || parent.phase !== 'publish-target' || frame.fd !== undefined || !shellValue(parent.variable) ||
          !references.get(JSON.stringify(joinValues([parent.variable, '='])))?.has(frame.reference)) return invalid();
      } else {
        const wrapper = value.frames[index - 2];
        const command = integer(frame.command) ? script.lists[frame.list]?.commands[frame.command] : undefined;
        const redirection = wrapper?.kind === 'redirect' && integer(wrapper.index) ? command?.redirects[wrapper.index] : undefined;
        if (!redirection?.variable || !wrapper || (frame.fd === null ? wrapper.phase !== 'apply' || wrapper.target !== '-'
          : !integer(frame.fd) || frame.fd < 10 || wrapper.phase !== 'variable' || wrapper.selected !== frame.fd) ||
          !(frame.descriptorReference === undefined ? sources : references).get(JSON.stringify(joinValues([frame.descriptorReference ?? redirection.variable, '='])))?.has(frame.reference) ||
          frame.descriptorReference !== undefined && !identifier(redirection.variable)) return invalid();
      }
      const reference = program[frame.reference], command = reference?.lists[0]?.commands[0], word = command?.kind === 'simple' ? command.words[0] : undefined;
      if (reference?.lists.length !== 1 || reference.lists[0]!.commands.length !== 1 || command?.kind !== 'simple' || command.redirects.length || command.words.length !== 1 ||
        (identifier(frame.name) && word?.assignment !== frame.name) || !word?.array || word.array.compound || word.array.elements.length !== 1 || word.array.elements[0]!.subscript === null ||
        !(frame.kind === 'descriptor-target' && frame.descriptorReference === undefined ? sources : references).get(JSON.stringify(joinValues([word.array.label, '='])))?.has(frame.reference)) return invalid();
      const parts = word.array.words[word.array.elements[0]!.value]!.parts;
      if (parts.length !== 1 || parts[0]?.kind !== 'text' || parts[0].value !== '') return invalid();
      if (frame.phase === 'write' ? !shellValue(frame.key) || frame.arrayKind !== 'indexed' && frame.arrayKind !== 'associative' ||
        frame.arrayKind === 'indexed' && (frame.key === '@' || frame.key === '*' ? frame.key !== frame.expression : !number(frame.key))
        : frame.key !== null || (frame.kind === 'descriptor-target' && (frame.phase === 'subscript' || frame.phase === 'evaluate' || frame.phase === 'error') ? frame.arrayKind !== 'indexed' && frame.arrayKind !== 'associative' : frame.arrayKind !== null)) return invalid();
      if ((frame.phase === 'expand' || frame.phase === 'subscript') && (frame.expression !== '' || frame.evaluation !== null) ||
        frame.phase === 'subscript' && value.frames[index + 1]?.kind !== 'word' && !(value.frames[index + 1]?.kind === 'unwind' && value.frames[index + 1]?.reference === frame.reference)) return invalid();
      if (frame.kind === 'descriptor-target' && (frame.phase === 'expand' ? indexedSources.has(frame.reference) : !(frame.fd === null && frame.phase === 'write') && indexedSources.has(frame.reference) !== (frame.arrayKind === 'indexed'))) return invalid();
      if (frame.evaluation !== null) {
        if (frame.kind === 'descriptor-target' && frame.arrayKind !== 'indexed' || !['evaluate', 'write', 'error'].includes(String(frame.phase))) return invalid();
        checkArithmetic(frame.evaluation, frame.expression, frame.phase === 'write' ? 'finish' : String(frame.phase), value.limits.maxArithmeticSteps, value.limits.maxArithmeticDepth, value.arithmeticSteps);
      } else if (frame.phase === 'error') return invalid();
      continue;
    }
    if (frame.kind === 'arithmetic-reference' || frame.kind === 'indirect-reference' || frame.kind === 'binding-reference') {
      const reference = integer(frame.reference) ? program[frame.reference] : undefined, command = reference?.lists[0]?.commands[0], word = command?.kind === 'simple' ? command.words[0] : undefined;
      if (frame.kind === 'arithmetic-reference' && frame.phase === 'warning' && (frame.subscript === '@' || frame.subscript === '*') &&
        (frame.key !== frame.subscript || frame.expression !== frame.subscript || frame.evaluation !== null)) return invalid();
      if (frame.rejectedRoot !== undefined && (frame.kind === 'indirect-reference' || frame.local !== undefined ||
        frame.rejectedRoot !== null && (!shellValue(frame.rejectedRoot) || identifier(frame.rejectedRoot)) ||
        frame.kind === 'arithmetic-reference' && typeof frame.origin !== 'string')) return invalid();
      if (frame.local !== undefined && (frame.kind !== 'arithmetic-reference' || typeof frame.origin !== 'string' || !identifier(frame.origin) ||
        !integer(frame.local) || frame.local >= index || !record(value.frames[frame.local]?.locals) || typeof frame.name !== 'string' || !Object.hasOwn(value.frames[frame.local]!.locals as object, frame.name))) return invalid();
      if (!parent || frame.script !== parent.script || frame.list !== parent.list || frame.command !== parent.command ||
        !['expand', 'subscript', 'evaluate', 'warning', 'error'].includes(String(frame.phase)) || typeof frame.unreadable !== 'boolean' ||
        (frame.phase === 'warning' ? !(arithmeticReference(frame) || frame.kind === 'arithmetic-reference' && (frame.key === '@' || frame.key === '*') && frame.subscript === frame.key && frame.expression === frame.key && (frame.arrayKind === 'indexed' || frame.arrayKind === 'associative' && typeof frame.origin === 'string') && frame.evaluation === null || frame.kind === 'binding-reference' && (parent.kind === 'printf' || parent.kind === 'read' || parent.kind === 'getopts' || parent.kind === 'coproc' || parent.kind === 'descriptor-binding' || parent.kind === 'select' && parent.phase === 'assign' || (parent.kind === 'export' && (parent.arrayKind !== 'associative' || parent.indexedSet === true) || parent.kind === 'declaration' && (parent.args as Value[])[0] === 'readonly' && (parent.arrayKind !== 'associative' || parent.indexedSet === true) || parent.kind === 'declaration' && frame.arrayKind === 'indexed') && frame.subscript === frame.key) && (frame.key === '@' || frame.key === '*') && frame.expression === frame.key && frame.arrayKind === 'indexed' && frame.evaluation === null) || !frame.unreadable : frame.key !== null || frame.unreadable || (frame.kind === 'arithmetic-reference' || frame.phase === 'evaluate' || frame.phase === 'error' || frame.phase === 'subscript' && (parent.kind === 'descriptor-binding' || parent.kind === 'conditional') ? frame.arrayKind !== 'indexed' && frame.arrayKind !== 'associative' : frame.arrayKind !== null)) || typeof frame.prefix !== 'boolean' ||
        frame.prefix !== (parent.kind === 'array-assignment' || parent.prefix === true) ||
        typeof frame.name !== 'string' || !storedName(frame.name) || !shellValue(frame.subscript) || !shellValue(frame.expression) || !integer(frame.reference) ||
        !word?.assignment || !references.get(JSON.stringify(joinValues([word.assignment, '[', frame.subscript, ']='])))?.has(frame.reference)) return invalid();
      if (frame.kind === 'arithmetic-reference' || (parent.kind === 'descriptor-binding' || parent.kind === 'conditional') && frame.phase !== 'expand' ? indexedSources.has(frame.reference) !== (frame.arrayKind === 'indexed') : indexedSources.has(frame.reference)) return invalid();
      if (frame.kind === 'indirect-reference') {
        if (parent.kind !== 'parameter' || parent.phase !== 'reference' || !record(parent.indirect) || parent.indirect.reference !== frame.reference || parent.indirect.key !== null ||
          !shellValue(parent.target) || !references.get(JSON.stringify(joinValues([parent.target, '='])))?.has(frame.reference)) return invalid();
      } else if (frame.kind === 'binding-reference') {
        if (!record(parent.binding) || parent.binding.reference !== frame.reference || parent.binding.ready !== false || parent.binding.name !== frame.name ||
          !shellValue(parent.binding.target) || !references.get(JSON.stringify(joinValues([parent.binding.target, '='])))?.has(frame.reference)) return invalid();
      } else {
      const owner = parent.kind === 'parameter' ? parent.indexEvaluation : parent.evaluation;
      const pending = record(owner) && Array.isArray(owner.frames) ? owner.frames.at(-1) : undefined;
      if (!record(pending) || pending.kind !== 'node' || pending.phase !== 'select' && pending.phase !== 'write-select' ||
        !record(owner) || !values(owner.sources) || !integer(pending.program) || !record(pending.target)) return invalid();
      if ((frame.rootWarnings !== undefined || frame.initializeRoot !== undefined) && pending.phase !== 'write-select') return invalid();
      const target = pending.target;
      if (!record(target)) return invalid();
      const subscript = frame.arithmeticTruncated === true && shellValue(target.subscript) ? sliceValue(target.subscript, 0, indexValue(target.subscript, ']')) : target.subscript;
      if (frame.arithmeticTruncated !== undefined && (frame.arithmeticTruncated !== true || frame.arrayKind !== 'indexed' || pending.phase !== 'select' || !shellValue(target.subscript) || indexValue(target.subscript, ']') < 0) ||
        (frame.origin === undefined ? target.kind !== 'name' || target.text !== frame.name || !shellValue(subscript) || !equalValues(subscript, frame.subscript)
        : target.kind !== 'name' || target.text !== frame.origin)) return invalid();
      }
      if (reference?.lists.length !== 1 || reference.lists[0]!.commands.length !== 1 || command?.kind !== 'simple' || command.redirects.length || command.words.length !== 1 ||
        (identifier(frame.name) ? word?.assignment !== frame.name : frame.kind === 'arithmetic-reference' ? word?.assignment !== frame.origin : frame.kind !== 'binding-reference') || !word?.array || word.array.compound || word.array.elements.length !== 1 || word.array.elements[0]!.subscript === null) return invalid();
      const parts = word.array.words[word.array.elements[0]!.value]!.parts;
      if (parts.length !== 1 || parts[0]?.kind !== 'text' || parts[0].value !== '') return invalid();
      if (frame.phase !== 'evaluate' && frame.phase !== 'warning' && frame.phase !== 'error' && (frame.expression !== '' || frame.evaluation !== null) ||
        frame.phase === 'subscript' && value.frames[index + 1]?.kind !== 'word' && !(value.frames[index + 1]?.kind === 'unwind' && (value.frames[index + 1]?.reference === frame.reference || signal(value.frames[index + 1]?.interrupt))) ||
        (frame.phase === 'error' && frame.evaluation === null || frame.arrayKind === 'associative' && frame.evaluation !== null)) return invalid();
      if (frame.evaluation !== null) {
        if (frame.phase !== 'evaluate' && frame.phase !== 'warning' && frame.phase !== 'error') return invalid();
        checkArithmetic(frame.evaluation, frame.expression, frame.phase === 'warning' ? 'finish' : frame.phase === 'error' ? 'error' : 'evaluate', value.limits.maxArithmeticSteps, value.limits.maxArithmeticDepth, value.arithmeticSteps);
      }
      continue;
    }
    if (frame.kind === 'declaration-operand') {
      const command = integer(frame.command) ? script.lists[frame.list]?.commands[frame.command] : undefined;
      const word = command?.kind === 'simple' && integer(frame.word) ? command.words[frame.word] : undefined;
      if (!word?.array || word.array.compound || word.array.elements.length !== 1 || word.array.elements[0]!.subscript === null ||
        parent?.kind !== 'simple' || parent.phase !== 'arguments' || frame.word !== parent.word || frame.script !== parent.script || frame.list !== parent.list || frame.command !== parent.command ||
        !['key', 'value', 'finish'].includes(String(frame.phase)) || !shellValue(frame.value) ||
        (frame.phase === 'key' ? frame.key !== null : !shellValue(frame.key)) || frame.phase !== 'finish' && frame.value !== '') return invalid();
      continue;
    }
    if (frame.compoundKind !== undefined && frame.kind !== 'script') return invalid();
    if (frame.kind === 'export' && frame.compound === undefined && frame.pending !== undefined) return invalid();
    if (frame.compound !== undefined) {
      if ((frame.kind !== 'declaration' && frame.kind !== 'export') || !integer(frame.compound) || !['compound', 'compound-error'].includes(String(frame.phase)) ||
        !values(frame.args) || !integer(frame.index) || frame.index >= frame.args.length || frame.names !== null || frame.kind === 'export' && frame.functions || frame.reference !== undefined) return invalid();
      const argument = frame.args[frame.index]!, equals = indexValue(argument, '='), append = sliceValue(argument, equals - 1, equals) === '+';
      const name = record(frame.binding) ? frame.binding.name : sliceValue(argument, 0, append ? equals - 1 : equals);
      const operand = sliceValue(argument, equals + 1);
      if (equals < 1 || typeof name !== 'string' || !identifier(name) || sliceValue(operand, 0, 1) !== '(' || sliceValue(operand, -1) !== ')' ||
        record(frame.binding) && frame.binding.key !== null || !record(frame.pending) || !variables(frame.pending) || Object.keys(frame.pending).some(key => key !== name) || !compounds.get(JSON.stringify(joinValues([name, append ? '+=' : '=', operand])))?.has(frame.compound)) return invalid();
      const selected = program[frame.compound], command = selected?.lists[0]?.commands[0];
      if ((frame.phase === 'compound-error') !== (selected?.error !== undefined) || frame.phase === 'compound' &&
        (selected?.translation === undefined && (selected?.lists.length !== 1 || selected.lists[0]!.commands.length !== 1 || command?.kind !== 'simple' || command.words.length !== 1 || command.redirects.length !== 0 || command.negate || !command.words[0]!.array?.compound))) return invalid();
    } else if ((frame.kind === 'declaration' || frame.kind === 'export') && (frame.phase === 'compound' || frame.phase === 'compound-error')) return invalid();
    if (frame.kind === 'array-assignment') {
      if (frame.reference !== undefined && (!integer(frame.reference) || parent?.kind !== 'declaration' && parent?.kind !== 'export' || frame.reference !== (parent.compound ?? parent.reference) || frame.word !== 0 || frame.scope !== undefined)) return invalid();
      const command = frame.reference === undefined ? integer(frame.command) ? script.lists[frame.list]?.commands[frame.command] : undefined : program[Number(frame.reference)]?.lists[0]?.commands[0];
      let array = command?.kind === 'simple' && integer(frame.word) ? command.words[frame.word]?.array : undefined;
      const quoted = frame.reference !== undefined && array?.compound === true;
      const replacement = parent?.kind === 'simple' && array?.compound && frame.arrayKind === 'associative' &&
        (frame.scope !== undefined || Array.isArray(parent.args) && parent.args.length === 0) && command?.kind === 'simple' && !command.words[frame.word as number]!.assignment!.endsWith('+');
      if (frame.pending !== undefined) {
        const name = record(frame.binding) ? frame.binding.name : command?.kind === 'simple' ? command.words[frame.word as number]?.assignment : undefined;
        if (!replacement || !['subscript', 'evaluate', 'write', 'warning', 'error', 'invalid', 'finish'].includes(String(frame.phase)) ||
          typeof name !== 'string' || !record(frame.pending) || !variables(frame.pending) || Object.keys(frame.pending).length !== 1 ||
          !Object.hasOwn(frame.pending, name) || !record(frame.pending[name]) || frame.pending[name].kind !== 'associative') return invalid();
      } else if (replacement && ['subscript', 'evaluate', 'write', 'warning', 'error', 'invalid'].includes(String(frame.phase))) return invalid();
      if (frame.phase === 'target-error' && frame.scope === undefined && array?.compound) {
        if (!array?.error || parent?.kind !== 'simple' && parent?.kind !== 'declaration' && parent?.kind !== 'export' || frame.word !== (parent.kind === 'export' ? 0 : parent.word) || frame.script !== parent.script || frame.list !== parent.list || frame.command !== parent.command ||
          parent.phase !== (parent.kind === 'simple' ? 'assignments' : 'array') || frame.arrayKind !== null ||
          frame.evaluation !== null || frame.key !== null || frame.index !== 0 || frame.field !== 0 || frame.next !== '0' || frame.binding !== undefined || frame.braceexpand !== undefined || frame.expression !== '' ||
          !Array.isArray(frame.values) || !Array.isArray(frame.keys) || frame.keys.length ||
          (parent.kind === 'simple' ? frame.values.length !== 0 : frame.values.length !== 1 || !values(frame.values[0]))) return invalid();
        if (parent.kind === 'declaration') {
          const operand = Array.isArray(parent.arrays) ? parent.arrays.find(entry => record(entry) && entry.word === frame.word && entry.argument === parent.index) : undefined;
          if (!record(operand) || !shellValue(operand.value) || frame.values[0].length !== 1 || !equalValues(frame.values[0][0], operand.value)) return invalid();
        }
        continue;
      }
      if (frame.scope !== undefined) {
        if (!array?.compound || parent?.kind !== 'simple' || !Array.isArray(parent.args) || !['local', 'visible', 'global'].includes(String(frame.scope))) return invalid();
        let scope = parent.args[0] !== 'readonly' && parent.args[0] !== 'export' && value.frames.slice(0, index).some(entry => entry.kind === 'call') ? 'local' : 'visible', selected: string | null = null;
        for (const argument of parent.args.slice(1)) {
          if (typeof argument !== 'string' || !argument.startsWith('-') && !argument.startsWith('+') || argument === '-' || argument === '+' || argument === '--') break;
          for (const option of argument.slice(1)) {
            if (option === 'a' && argument[0] === '-' && selected !== 'associative') selected = 'indexed';
            else if (option === 'A' && argument[0] === '-') selected = 'associative';
            else if (option === 'g' && argument[0] === '-' && scope !== 'visible') scope = 'global';
          }
        }
        if (frame.scope !== scope || selected !== null && frame.arrayKind !== selected) return invalid();
        if (frame.phase === 'conversion' && frame.conversion !== (scope === 'global' && selected === null ? undefined : frame.arrayKind === 'associative' ? 'indexed' : 'associative')) return invalid();
        if (frame.phase === 'retype' && (scope !== 'global' || selected !== null || frame.arrayKind !== 'associative')) return invalid();
      }
      if (frame.phase === 'nameref-error') {
        if (!array || parent?.kind !== 'simple' && parent?.kind !== 'declaration' && parent?.kind !== 'export' || frame.word !== (parent.kind === 'export' ? 0 : parent.word) || frame.script !== parent.script || frame.list !== parent.list || frame.command !== parent.command ||
          !shellValue(frame.expression) || frame.expression.length === 0 || frame.evaluation !== null || frame.key !== null || frame.index !== 0 || frame.field !== 0 || frame.next !== '0' || frame.binding !== undefined || (frame.scope === undefined ? frame.arrayKind !== null : frame.arrayKind !== null && frame.arrayKind !== 'indexed' && frame.arrayKind !== 'associative') || frame.braceexpand !== undefined ||
          !Array.isArray(frame.values) || !frame.values.every(values) || !Array.isArray(frame.keys) || frame.keys.length) return invalid();
        continue;
      }
      if (array) array = { ...array, elements: arrayElements(array, frame.braceexpand === true) };
      if (!array || typeof frame.braceexpand !== 'boolean' || parent?.kind !== 'simple' && parent?.kind !== 'declaration' && parent?.kind !== 'export' || parent.phase !== (quoted ? 'compound' : parent.kind === 'simple' ? frame.scope === undefined ? 'assignments' : 'arguments' : 'array') || frame.word !== (parent.kind === 'export' ? 0 : parent.word) || frame.script !== parent.script ||
        frame.list !== parent.list || frame.command !== parent.command || !Array.isArray(parent.args) ||
        !['target-error', 'value', 'expand-key', 'key-warning', 'retype', 'reset', 'subscript', 'evaluate', 'write', 'warning', 'conversion', 'error', 'invalid', 'finish'].includes(String(frame.phase)) ||
        frame.arrayKind !== 'indexed' && frame.arrayKind !== 'associative' ||
        !Array.isArray(frame.values) || !frame.values.every(values) || frame.values.length > array.elements.length ||
        !Array.isArray(frame.keys) || !frame.keys.every((key, index) => array.elements[index]?.subscript === null ? key === null : shellValue(key)) ||
        frame.keys.length !== (array.compound ? frame.values.length + (frame.phase === 'value' || frame.phase === 'key-warning' ? 1 : 0) : 0) ||
        !integer(frame.index) || frame.index > array.elements.length || !integer(frame.field) ||
        typeof frame.next !== 'string' || !decimal(frame.next) || String(BigInt(frame.next)) !== frame.next || BigInt(frame.next) > 9223372036854775808n ||
        frame.key !== null && !shellValue(frame.key) || !shellValue(frame.expression)) return invalid();
      if (frame.phase === 'target-error' && (!array.error || frame.index !== 0 || frame.field !== 0 || frame.evaluation !== null || frame.expression !== '')) return invalid();
      if (frame.phase === 'retype' && (frame.scope !== 'global' || command?.kind !== 'simple' || command.words[frame.word as number]!.assignment!.endsWith('+') ||
        frame.evaluation !== null || frame.expression !== '')) return invalid();
      const associative = frame.arrayKind === 'associative' && array.compound && (quoted || frame.scope !== undefined || parent.kind === 'declaration' || parent.args.length === 0);
      if (parent.kind === 'export' && parent.arrayKind !== null && frame.arrayKind !== (parent.indexedSet ? 'indexed' : parent.arrayKind)) return invalid();
      const paired = associative && array.elements[0]?.subscript === null;
      if (frame.phase === 'value' && associative && !paired && (array.elements[frame.values.length]?.subscript === null || (quoted || parent.kind === 'simple' && frame.scope === undefined) && frame.keys[frame.values.length] === '')) return invalid();
      const incremental = associative && command?.kind === 'simple' && command.words[frame.word as number]!.assignment!.endsWith('+') && (quoted || parent.kind === 'simple' && frame.scope === undefined);
      const end = incremental ? Math.min(array.elements.length, frame.index + (paired ? 2 : 1)) : array.elements.length;
      const keys = frame.keys;
      if (associative && frame.values.some((fields, index) => fields.length !== 1 && !(fields.length === 0 && !paired && (quoted || parent.kind === 'simple' && frame.scope === undefined) && keys[index] === (array!.elements[index]!.subscript === null ? null : ''))) || paired && frame.field !== 0) return invalid();
      if (frame.phase === 'key-warning' && (!associative || paired || !quoted && (parent.kind !== 'simple' || frame.scope !== undefined) || frame.keys[frame.values.length] !== (array.elements[frame.values.length]?.subscript === null ? null : '') || frame.evaluation !== null || frame.key !== null)) return invalid();
      if (paired && frame.index < array.elements.length && frame.index % 2 !== 0) return invalid();
      const element = integer(frame.index) ? array.elements[frame.index] : undefined;
      const selectedEntry = frame.arrayKind === 'indexed' && array.compound && element?.subscript !== null && element?.subscript !== undefined && frame.field === 0 && ['evaluate', 'write', 'warning', 'error', 'invalid'].includes(String(frame.phase));
      if (selectedEntry !== (frame.entry !== undefined)) return invalid();
      if (frame.entry !== undefined) {
        if (!record(frame.entry) || !shellValue(frame.entry.value) || frame.entry.key !== null && !shellValue(frame.entry.key) || typeof frame.entry.append !== 'boolean') return invalid();
        const spelling = joinValues(['[', frame.keys[frame.index] as Value, element!.append ? ']+=' : ']=', frame.values[frame.index]![0]!]);
        const operand = expandedElement(spelling, '');
        if (frame.entry.append !== (operand?.append ?? false) || !equalValues(frame.entry.value, operand?.value ?? spelling) ||
          (operand ? frame.entry.key === null || !equalValues(frame.entry.key, operand.key) : frame.entry.key !== null)) return invalid();
        if (frame.entry.key === null && (frame.phase !== 'write' || frame.key !== frame.next || frame.expression !== '' || frame.evaluation !== null)) return invalid();
        if (frame.entry.key !== null && frame.entry.key.length && !equalValues(frame.expression as Value, frame.entry.key)) return invalid();
      }
      const emptySubscript = record(frame.entry) ? frame.entry.key !== null && shellValue(frame.entry.key) && frame.entry.key.length === 0
        : element?.subscript !== null && element?.subscript !== undefined && !array.words[element.subscript]!.parts.length;
      if (associative && !paired && element?.subscript === null && ['subscript', 'evaluate', 'write', 'error', 'invalid'].includes(String(frame.phase))) return invalid();
      if (frame.phase === 'warning' && ((!associative && !(array.compound && emptySubscript)) || frame.evaluation !== null || frame.key !== (paired || array.elements[frame.index]?.subscript !== null ? '' : null))) return invalid();
      if (frame.phase === 'value' || frame.phase === 'expand-key' || frame.phase === 'key-warning' ? frame.values.length >= end || !incremental && frame.index !== 0 || frame.field !== 0
        : frame.values.length !== end) return invalid();
      if (frame.conversion !== undefined && frame.phase !== 'conversion' || frame.phase === 'conversion' && (frame.scope === undefined || frame.evaluation !== null || frame.expression !== '')) return invalid();
      if ((frame.phase === 'reset' || frame.phase === 'conversion' || frame.phase === 'retype') && (frame.index !== 0 || frame.field !== 0 || frame.key !== null || !array.compound || frame.scope === undefined && parent.kind === 'simple' && parent.args.length !== 0)) return invalid();
      if (['subscript', 'evaluate', 'write', 'warning', 'error', 'invalid'].includes(String(frame.phase)) &&
        (frame.index >= array.elements.length || frame.field >= frame.values[frame.index]!.length)) return invalid();
      if (frame.phase === 'subscript' && (array.elements[frame.index]!.subscript === null || frame.field !== 0)) return invalid();
      if (frame.phase !== 'warning' && (frame.phase === 'write' || frame.phase === 'invalid' ? frame.key === null : frame.key !== null)) return invalid();
      const assignment = command?.kind === 'simple' ? command.words[frame.word as number]!.assignment! : '';
      if (parent.kind === 'declaration' && !parent.global && !(parent.local && record(parent.assignments) && Object.hasOwn(parent.assignments, assignment.endsWith('+') ? assignment.slice(0, -1) : assignment)) &&
        parent.arrayKind !== null && frame.arrayKind !== parent.arrayKind) return invalid();
      if (parent.kind === 'declaration' && !array.compound) {
        const operand = frame.reference === undefined ? Array.isArray(parent.arrays) ? parent.arrays.find(entry => record(entry) && entry.word === frame.word && entry.argument === parent.index) : undefined
          : Array.isArray(parent.args) && shellValue(parent.args[parent.index as number]) ? expandedElement(parent.args[parent.index as number], assignment) : undefined;
        if (!record(operand) || !shellValue(operand.key) || !shellValue(operand.value) || frame.values.length !== 1 || frame.values[0]!.length !== 1 ||
          !equalValues(frame.values[0]![0]!, operand.value) || !['target-error', 'subscript', 'evaluate', 'write', 'error', 'invalid', 'finish'].includes(String(frame.phase)) || frame.reference === undefined && !equalValues(frame.expression as Value, frame.phase === 'target-error' ? '' : operand.key)) return invalid();
      }
      if (paired && (frame.phase === 'write' || frame.phase === 'warning')) {
        const element = array.elements[frame.index]!;
        const content = frame.values[frame.index]![0]!;
        const selected = element.subscript === null ? content : joinValues(['[', frame.keys[frame.index] as Value, element.append ? ']+=' : ']=', content]);
        if (!shellValue(frame.key) || !equalValues(frame.key, selected)) return invalid();
      }
      if (frame.evaluation !== null) {
        if (!['evaluate', 'write', 'error', 'invalid'].includes(String(frame.phase))) return invalid();
        checkArithmetic(frame.evaluation, frame.expression, frame.phase === 'write' || frame.phase === 'invalid' ? 'finish' : String(frame.phase), value.limits.maxArithmeticSteps, value.limits.maxArithmeticDepth, value.arithmeticSteps);
      } else if (frame.phase === 'error') return invalid();
      continue;
    }
    if (frame.kind === "signal") {
      if (frame.children !== undefined && (frame.signal !== 'CHLD' || !record(frame.children) ||
        !integer(frame.children.remaining) || frame.children.remaining === 0 || frame.children.remaining > Number(root.sequence) ||
        frame.children.pipelineStatus !== null && !variable(frame.children.pipelineStatus) ||
        !record(frame.handler) || !frame.handler.source || Object.keys(frame.children).some(key => !['remaining', 'pipelineStatus'].includes(key)))) return invalid();
      const command = integer(frame.command) ? script.lists[frame.list]?.commands[frame.command] : undefined;
      const signalScope = value.frames.slice(0, index).findLastIndex(entry => (entry.kind === 'subshell' || entry.kind === 'substitution') &&
        (entry.phase === 'body' || entry.phase === 'finish') || (entry.kind === 'pipeline' || entry.kind === 'background') || entry.kind === 'trap');
      if (!parent || command?.kind !== "simple" || !signal(frame.signal) || !["dispatch", "finish"].includes(String(frame.phase)) ||
        !shellStatus(frame.status) || typeof frame.shell !== 'boolean' || frame.children !== undefined && !frame.shell || frame.signal === 'STOP' || (frame.signal === 'CONT' || isStopSignal(frame.signal)) && frame.handler === null || frame.signal === 'KILL' && frame.handler !== null || frame.signal !== 'KILL' && value.frames.slice(signalScope + 1, index).some(entry => entry.kind === "signal" || entry.kind === "trap" ||
          entry.kind === 'unwind' && !(entry === parent && frame.children !== undefined && record(entry.cleanup) && entry.cleanup.phase === 'children'))) return invalid();
      if (frame.handler === null) {
        const source = `exit ${128 + signalNumbers[frame.signal as keyof typeof signalNumbers]}`;
        if (frame.phase !== "dispatch" || !sources.get(JSON.stringify(source))?.has(frame.script) || frame.list !== 0 || frame.command !== 0) return invalid();
      } else if (!trap(frame.handler) || !record(frame.handler) || frame.handler.script !== frame.script || frame.handler.list !== frame.list ||
        frame.handler.command !== frame.command || frame.phase === "finish" && !frame.handler.source) return invalid();
      continue;
    }
    if (frame.debugged !== undefined && (frame.debugged !== true || !['simple', 'conditional', 'arithmetic-command', 'case', 'for', 'select', 'arithmetic-for', 'call', 'pipeline-join', 'pipeline', 'background-start', 'background'].includes(String(frame.kind)))) return invalid();
    if (frame.debugTrap !== undefined && (frame.kind !== 'call' && frame.kind !== 'source' || frame.phase === 'enter' || frame.phase === 'read' || frame.debugTrap !== null && !trap(frame.debugTrap))) return invalid();
    if (frame.debugFlow !== undefined) {
      const flow = frame.debugFlow;
      if (frame.kind !== 'and-or' || !record(flow) || !integer(flow.script) || !integer(flow.list) || !integer(flow.command) ||
        program[flow.script]?.lists[flow.list]?.commands[flow.command]?.kind !== 'simple' || !['break', 'continue'].includes(String(flow.action)) ||
        !integer(flow.target) || flow.target >= index || !['for', 'select', 'while', 'until', 'arithmetic-for'].includes(String(value.frames[flow.target]?.kind))) return invalid();
    }
    if (frame.kind === "trap") {
      if (frame.deferredSignals !== undefined && (parent?.kind !== 'signal' || !Array.isArray(frame.deferredSignals) || !frame.deferredSignals.length ||
        !frame.deferredSignals.every(signal) || new Set(frame.deferredSignals).size !== frame.deferredSignals.length)) return invalid();
      if (frame.pipelineStatus !== null && !variable(frame.pipelineStatus)) return invalid();
      if (!trap(frame) || !parent || frame.signal !== "DEBUG" && frame.signal !== "RETURN" && frame.signal !== "ERR" && frame.signal !== "EXIT" && !signal(frame.signal) || !["enter", "body", "finish"].includes(String(frame.phase)) || !shellStatus(frame.status) ||
        (frame.phase === "enter" ? frame.body !== null : frame.body === null ? frame.phase !== "finish" : !integer(frame.body) || !sources.get(JSON.stringify(frame.source))?.has(frame.body))) return invalid();
      if (frame.signal === 'ERR') {
        const failure = frame.failure;
        if (!record(failure) || !integer(failure.script) || !integer(failure.list) || !integer(failure.command) || typeof failure.redirectFailure !== 'boolean' ||
          failure.status !== undefined && failure.status !== null && !shellStatus(failure.status) || failure.statuses !== undefined && (!Array.isArray(failure.statuses) || !failure.statuses.every(shellStatus)) || frame.status === 0) return invalid();
        if (parent.script !== failure.script || parent.list !== failure.list || parent.command !== failure.command + Number(parent.kind === 'and-or')) return invalid();
        const command = program[failure.script]?.lists[failure.list]?.commands[failure.command];
        if (command && Array.isArray(failure.statuses) && failure.statuses.length !== (command.kind === 'pipeline' ? command.stages.length : 1)) return invalid();
        if (!command || command.negate && !subshellInvertsBody(program, value.frames.slice(0, index) as Snapshot['frames'], failure.script) || !failure.redirectFailure && !['simple', 'conditional', 'arithmetic-command', 'subshell', 'pipeline'].includes(command.kind) || parent.kind === 'unwind') return invalid();
      } else if (frame.failure !== undefined) return invalid();
      if (frame.signal === 'DEBUG' && (parent.debugged !== true || !(
        parent.kind === 'simple' && parent.phase === 'arguments' || parent.kind === 'call' && parent.phase === 'start' ||
        (parent.kind === 'conditional' || parent.kind === 'arithmetic-command') && parent.phase === 'enter' ||
        parent.kind === 'case' && parent.phase === 'subject' || parent.kind === 'for' && parent.phase === 'assign' ||
        (parent.kind === 'select' || parent.kind === 'arithmetic-for') && parent.phase === 'expand' ||
        parent.kind === 'pipeline-join' && parent.phase === 'start' || parent.kind === 'background-start'))) return invalid();
      if (frame.signal === 'RETURN' && (parent.kind !== 'call' && parent.kind !== 'source' || parent.phase !== 'finish' || !record(parent.returning) || parent.returning.handled !== true || parent.returning.status !== frame.status)) return invalid();
      if (frame.signal !== "EXIT" && frame.signal !== 'ERR' && frame.signal !== 'RETURN' && frame.signal !== 'DEBUG') {
        if (parent.kind !== "signal" || parent.phase !== "finish" || parent.signal !== frame.signal || !record(parent.handler) ||
          !shellValue(parent.handler.source) || !shellValue(frame.source) || !equalValues(parent.handler.source, frame.source) || parent.script !== frame.script || parent.list !== frame.list || parent.command !== frame.command) return invalid();
      } else if (frame.signal === "EXIT") {
        const pipeline = value.frames.slice(0, index).findLastIndex(entry => (entry.kind === 'pipeline' || entry.kind === 'background'));
        const body = value.frames[pipeline]?.kind === 'background' ? 3 : 4;
        if (!(parent.kind === "unwind" && parent.phase === "before" && (parent.action === "exit" || parent.action === "return" &&
          integer(parent.target) && ["subshell", "substitution", "pipeline", "background"].includes(value.frames[parent.target]?.kind)) ||
        parent.kind === "script" && index === 1 && (parent.origin ?? parent.script) === 0 && parent.list === program[parent.script as number]!.lists.length + Number(program[parent.script as number]!.error !== undefined) ||
        parent.kind === 'redirect' && parent.phase === 'body' && pipeline >= 0 && index === pipeline + body ||
        parent.kind === 'call' && parent.phase === 'finish' && pipeline >= 0 &&
          (index === pipeline + body || index === pipeline + body + 1 && value.frames[index - 2]?.kind === 'redirect') ||
        (parent.kind === "substitution" || parent.kind === "subshell" || parent.kind === "subshell-body" || (parent.kind === "pipeline" || parent.kind === "background")) && parent.phase === "body")) return invalid();
        const child = value.frames.slice(index + 1).find(entry => record(entry) &&
          ((entry.kind === "substitution" || entry.kind === "subshell") && (entry.phase === "body" || entry.phase === "finish") || (entry.kind === "pipeline" || entry.kind === "background")));
        if (child ? !record(child.saved) || child.saved.exitTrapFired !== true : value.exitTrapFired !== true) return invalid();
      }
      continue;
    }
    if (frame.kind === 'glob') {
      if (!values(frame.ignore) || typeof frame.unicode !== 'boolean' || typeof frame.nullglob !== 'boolean' || typeof frame.dotglob !== 'boolean' || typeof frame.nocaseglob !== 'boolean' || typeof frame.globskipdots !== 'boolean' || typeof frame.failglob !== 'boolean' || typeof frame.globstar !== 'boolean' || typeof frame.extglob !== 'boolean' || typeof frame.readPage !== 'boolean') return invalid();
      if (!parent || parent.kind !== 'word' || parent.phase !== 'glob' || parent.mode !== 'fields' || frame.script !== parent.script || frame.list !== parent.list || frame.command !== parent.command ||
        !['field', 'walk', 'read', 'match', 'stat', 'descend', 'error', 'finish'].includes(String(frame.phase)) || typeof frame.cwd !== 'string' || !frame.cwd.startsWith('/') || frame.cwd.includes('\0') ||
        !integer(frame.index) || !values(parent.fields) || !values(parent.patterns) || frame.index > parent.fields.length ||
        !values(frame.components) || !Array.isArray(frame.pending) || !values(frame.entries) || !values(frame.matches) || !values(frame.result) || value.patternSteps === 0) return invalid();
      if (frame.stat !== undefined) {
        const observation = typeof frame.stat === 'string' ? (root.globStats as Record<string, unknown>)[frame.stat] : undefined;
        if (index < scope || !['stat', 'descend'].includes(String(frame.phase)) || frame.directory !== undefined || frame.opening !== undefined || typeof frame.stat !== 'string' || !record(observation) || globStatOwners.has(frame.stat) ||
          !record(frame.current) || !shellValue(frame.current.path) || !equalValues(observation.path as Value, indexValue(frame.current.path, '/') === 0 ? frame.current.path : joinValues([frame.cwd, '/', frame.current.path]))) return invalid();
        globStatOwners.add(frame.stat);
      }
      if (frame.opening !== undefined) {
        const opening = typeof frame.opening === 'string' ? (root.directoryOpenings as Record<string, unknown>)[frame.opening] : undefined;
        if (index < scope || frame.phase !== 'read' || frame.directory !== undefined || typeof frame.opening !== 'string' || !record(opening) || directoryOpeningOwners.has(frame.opening) ||
          !record(frame.current) || !shellValue(frame.current.path) || !equalValues(opening.path as Value, indexValue(frame.current.path, '/') === 0 ? frame.current.path : joinValues([frame.cwd, '/', frame.current.path])) ||
          root.closingDirectory === frame.opening) return invalid();
        directoryOpeningOwners.add(frame.opening);
        if (opening.phase === 'done' && opening.error === null) { if (directoryOwners.has(frame.opening)) return invalid(); directoryOwners.add(frame.opening); }
      }
      if (frame.directory !== undefined) {
        if (index < scope || typeof frame.directory !== 'string' || frame.phase !== 'read' || !Object.hasOwn(root.directories as object, frame.directory) || directoryOwners.has(frame.directory) || root.closingDirectory === frame.directory) return invalid();
        directoryOwners.add(frame.directory);
        const directory = (root.directories as Record<string, Record<string, unknown>>)[frame.directory]!;
        if (BigInt(String(directory.power)) + BigInt(String(directory.distance)) - 1n !== BigInt(frame.entries.length) ||
          (directory.distance === '0' ? directory.anchor !== directory.offset : directory.anchor === directory.offset)) return invalid();
        if (directory.offset === '0' ? frame.readPage || frame.entries.length !== 0 : !frame.readPage || frame.entries.length === 0) {
          // A successful empty EOF page has no entries but still records readPage.
          if (!(directory.phase === 'close' && directory.offset === '0' && frame.readPage && frame.entries.length === 0)) return invalid();
        }
      }
      const savedComponents = frame.components;
      const count = savedComponents.length;
      const path = (candidate: unknown): candidate is { path: Value; index: number; recursive?: 'inspect' | 'read' } => record(candidate) && shellValue(candidate.path) && indexValue(candidate.path, '\0') < 0 && integer(candidate.index) && candidate.index <= count &&
        (candidate.recursive === undefined || frame.globstar === true && savedComponents[candidate.index] === '**' && candidate.path.length > 0 &&
          (candidate.recursive === 'inspect' ? sliceValue(candidate.path, -1) !== '/' : candidate.recursive === 'read' && sliceValue(candidate.path, -1) === '/'));
      if (!frame.pending.every(path) || frame.current !== null && !path(frame.current) || frame.entries.some(name => !name.length || name === '.' || name === '..' || indexValue(name, '/') >= 0 || indexValue(name, '\0') >= 0) ||
        frame.entries.length > value.globEntries || frame.phase !== 'match' && !(frame.phase === 'read' && (frame.directory !== undefined || index < scope)) && (frame.entries.length !== 0 || frame.readPage) || !frame.readPage && frame.entries.length !== 0) return invalid();
      if (frame.phase === 'finish') {
        if (frame.index !== parent.fields.length || frame.components.length !== 0 || frame.pending.length !== 0 || frame.current !== null || frame.matches.length !== 0) return invalid();
      } else if (frame.phase === 'field') {
        if (frame.index !== 0 || frame.components.length !== 0 || frame.pending.length !== 0 || frame.current !== null || frame.matches.length !== 0 || frame.result.length !== 0) return invalid();
      } else {
        if (frame.index >= parent.fields.length || parent.patterns[frame.index]!.length > value.patternSteps) return invalid();
        const components = globComponents(parent.patterns[frame.index]!);
        if (components.length !== count || !components.every((part, index) => equalValues(part, (frame.components as Value[])[index]!))) return invalid();
        if (frame.phase === 'descend' ? !path(frame.current) || frame.current.recursive !== 'inspect' : path(frame.current) && frame.current.recursive === 'inspect') return invalid();
        if (frame.phase === 'error' && (!frame.failglob || frame.pending.length !== 0 || frame.matches.length !== 0)) return invalid();
        if (frame.phase === 'walk' || frame.phase === 'error' ? frame.current !== null : frame.current === null || !path(frame.current) ||
          (frame.phase === 'stat' ? frame.current.index !== count : frame.current.index >= count)) return invalid();
      }
      const retained = [...frame.entries, ...frame.matches, ...frame.result, ...frame.pending.map(entry => (entry as { path: Value }).path), ...(path(frame.current) ? [frame.current.path] : [])];
      if (retained.reduce((sum, text) => sum + valueBytes(text).byteLength, 0) > value.globBytes) return invalid();
      continue;
    }
    if (frame.kind === 'prompt') {
      if (!parent || parent.kind !== 'parameter' || parent.phase !== 'prompt' || parent.script !== frame.script || parent.list !== frame.list || parent.command !== frame.command ||
        !values(parent.operands) || !values(frame.values) || frame.values.length >= parent.operands.length ||
        !['decode', 'read', 'expand', 'value'].includes(String(frame.phase)) || !shellStatus(frame.status) || frame.pipelineStatus !== null && !variable(frame.pipelineStatus, 'PIPESTATUS') || !shellValue(frame.value)) return invalid();
      const command = integer(frame.command) ? script.lists[frame.list]?.commands[frame.command] : undefined;
      const wordCommand = integer(parent.reference) ? program[parent.reference]?.lists[0]?.commands[0] : command;
      const path = parent.path as number[];
      const part = wordCommand && parameterPart(wordAt(wordCommand, Number(parent.word), parent.redirect === true, path.slice(0, -1), parent.element as number | undefined, parent.variant as number | undefined)?.parts[path.at(-1)!]);
      if (part?.operator !== '@P') return invalid();
      if (!integer(frame.cursor) || frame.cursor > parent.operands[frame.values.length]!.length || frame.now !== null && !integer(frame.now) || !record(frame.identity) ||
        Object.keys(frame.identity).some(key => key !== 'passwd' && key !== 'hostname') || Object.values(frame.identity).some(value => value !== null && !shellValue(value))) return invalid();
      if (frame.phase === 'read' ? frame.reading !== '/etc/passwd' && frame.reading !== '/etc/hostname' || frame.identity[frame.reading === '/etc/passwd' ? 'passwd' : 'hostname'] !== undefined : frame.reading !== undefined) return invalid();
      if (frame.opening !== undefined) {
        const pending = frame.opening, opening = record(pending) && typeof pending.id === 'string' ? (root.openings as Record<string, unknown>)[pending.id] : undefined;
        if (index < scope || frame.phase !== 'read' || frame.loading !== undefined || !record(pending) || Object.keys(pending).some(key => key !== 'id') ||
          typeof pending.id !== 'string' || !record(opening) || openingOwners.has(pending.id) || opening.path !== frame.reading || opening.mode !== 'r' ||
          opening.exclusive !== false || opening.descriptor !== null || opening.permissions !== (0o666 & ~Number(task.umask)) ||
          (opening.phase === 'done' && opening.error === null) !== (root.retained as string[]).includes(pending.id)) return invalid();
        openingOwners.add(pending.id);
      }
      if (frame.loading !== undefined) {
        const loading = frame.loading;
        const description = record(loading) && typeof loading.descriptor === 'string' ? descriptions[loading.descriptor] : undefined;
        if (index < scope || frame.phase !== 'read' || !record(loading) || !record(description) || description.kind !== 'file' || description.mode !== 'r' ||
          !(root.retained as string[]).includes(String(loading.descriptor)) || !bytes(loading.bytes) ||
          loading.bytes.length > Number(root.inputBytes) || loading.bytes.length > Math.min(Number(value.limits.maxReadBytes), limits.maxReadBytes ?? Infinity) ||
          description.position !== String(loading.bytes.length) || description.cursor !== 0 || (description.bytes as number[]).length !== 0 ||
          !['input', 'release'].includes(String(loading.phase)) || loading.unavailable !== undefined && loading.unavailable !== true ||
          (loading.phase === 'release' || loading.unavailable) && description.read !== undefined) return invalid();
      }
      if (frame.phase === 'read') {
        const input = parent.operands[frame.values.length]!, escape = sliceValue(input, frame.cursor, frame.cursor + 2);
        if (frame.now === null || (frame.reading === '/etc/passwd' ? escape !== '\\u' : escape !== '\\h' && escape !== '\\H')) return invalid();
      }
      if (frame.phase === 'decode' || frame.phase === 'read' ? frame.source !== null || frame.reference !== undefined : !shellValue(frame.source) || frame.now === null || frame.cursor !== parent.operands[frame.values.length]!.length) return invalid();
      if (value.frames.slice(0, index + 1).filter(entry => entry.kind === 'prompt').length > (maxSyntaxDepth ?? 128)) return invalid();
      if (frame.reference !== undefined && (!integer(frame.reference) || !prompts.get(JSON.stringify(frame.source))?.has(frame.reference))) return invalid();
      if (frame.phase === 'expand' && (frame.reference === undefined || frame.value !== '' || !['word', 'unwind'].includes(String(value.frames[index + 1]?.kind)))) return invalid();
      continue;
    }
    if (frame.kind === "word" || frame.kind === "parameter" || frame.kind === 'arithmetic' || frame.kind === 'arithmetic-subscript' || frame.kind === "substitution" || frame.kind === "unbound" || frame.kind === 'bad-substitution' || frame.kind === 'process-start') {
      const command = integer(frame.command) ? script.lists[frame.list]?.commands[frame.command] : undefined;
      if (!parent || parent.script !== frame.script || parent.list !== frame.list || parent.command !== frame.command ||
        !command) return invalid();
      const reference = frame.kind === 'word' || frame.kind === 'parameter' || frame.kind === 'arithmetic' || frame.kind === 'arithmetic-subscript' ? frame.reference : parent.reference;
      if (reference !== undefined && !integer(reference)) return invalid();
      const wordCommand = reference === undefined ? command : program[reference]?.lists[0]?.commands[0];
      if (!wordCommand) return invalid();
      if (frame.kind === "word" || frame.kind === "parameter" || frame.kind === 'arithmetic' || frame.kind === 'arithmetic-subscript') {
        if (frame.kind === 'word' && (!['brace', 'expand', 'glob', 'finish', 'error'].includes(String(frame.phase)) || frame.phase === 'error' && frame.diagnostic !== true ||
          frame.phase !== 'expand' && (frame.value !== '' || frame.pattern !== '' || frame.present !== false || frame.whitespace !== false))) return invalid();
        if (frame.diagnostic !== undefined && (frame.kind !== 'word' || frame.diagnostic !== true || frame.redirect !== true || frame.mode !== 'fields' ||
          ['<<', '<<-', '<<<'].includes(command.redirects[Number(frame.word)]?.operator ?? ''))) return invalid();
        if (!integer(frame.word) || typeof frame.redirect !== "boolean" || frame.element !== undefined && !integer(frame.element)) return invalid();
        if (frame.kind === 'word' ? (parent.kind === 'array-assignment' || parent.kind === 'declaration-operand' || parent.kind === 'unset' || parent.kind === 'arithmetic-reference' || parent.kind === 'indirect-reference' || parent.kind === 'binding-reference' || parent.kind === 'read-target' || parent.kind === 'descriptor-target' || parent.kind === 'wait-target') !== (frame.element !== undefined) : frame.element !== parent.element) return invalid();
        if (frame.kind === 'word' ? frame.reference !== (parent.kind === 'prompt' || parent.kind === 'array-assignment' || parent.kind === 'unset' || parent.kind === 'arithmetic-reference' || parent.kind === 'indirect-reference' || parent.kind === 'binding-reference' || parent.kind === 'read-target' || parent.kind === 'descriptor-target' || parent.kind === 'wait-target' ? parent.reference : undefined) : frame.reference !== parent.reference) return invalid();
        if (frame.kind !== 'word' && (!Array.isArray(frame.path) || frame.kind !== 'arithmetic' && !frame.path.length || !frame.path.every(Number.isSafeInteger))) return invalid();
        const path = frame.kind !== 'word' ? frame.path as number[] : [];
        const word = wordAt(wordCommand, frame.word, frame.redirect, path, frame.element as number | undefined, frame.variant as number | undefined);
        if (!word) return invalid();
        if (frame.variant !== undefined && !integer(frame.variant)) return invalid();
        if (frame.kind !== 'word' && frame.variant !== parent.variant) return invalid();
        if (frame.kind === 'word') {
          if (frame.variant === undefined ? frame.brace !== undefined || frame.phase === 'brace' : !record(frame.brace) || !values(frame.brace.fields)) return invalid();
          if (frame.variant !== undefined) {
            const original = wordAt(wordCommand, frame.word, frame.redirect, [], frame.element as number | undefined);
            const eligible = !frame.prefix && (frame.mode === 'fields' || parent.kind === 'simple' && frame.mode === 'assignment') ||
              parent.kind === 'array-assignment' && parent.phase === 'value' && frame.mode !== 'scalar' && wordCommand.kind === 'simple' && wordCommand.words[frame.word]?.array?.compound;
            if (!original?.braces || !eligible || frame.redirect && ['<<', '<<-', '<<<'].includes(command.redirects[frame.word]!.operator) ||
              frame.variant > Number(value.patternSteps) || ((frame.brace as { fields: Value[] }).fields).reduce((size, value) => size + value.length + 1, 0) > Number(value.patternSteps)) return invalid();
            if (frame.phase === 'brace' && (frame.part !== 0 || !Array.isArray(frame.fields) || frame.fields.length !== 0 || !Array.isArray(frame.patterns) || frame.patterns.length !== 0)) return invalid();
          }
        }

        if (frame.kind === 'word' && frame.phase !== 'expand' && frame.phase !== 'brace' && frame.part !== word?.parts.length) return invalid();
        if (frame.kind === 'word' && frame.phase === 'glob' && value.frames[index + 1]?.kind !== 'glob' && value.frames[index + 1]?.kind !== 'unwind') return invalid();
        const wrapper = value.frames[index - 2];
        if (frame.kind === 'arithmetic-subscript') {
          if (parent.kind !== 'arithmetic' && parent.kind !== 'arithmetic-subscript' && !(parent.kind === 'word' && integer(reference) && indexedSources.has(reference)) || parent.phase !== 'expand' || frame.phase !== 'expand' || frame.mode !== 'scalar' ||
            frame.prefix !== parent.prefix || frame.word !== parent.word || frame.redirect !== parent.redirect || parent.kind !== 'word' && !Array.isArray(parent.path)) return invalid();
          const parentPath = parent.kind === 'word' ? [] : parent.path as number[];
          if (path.length !== parentPath.length + 1 || path.at(-1) !== parent.part || !parentPath.every((entry, index) => path[index] === entry) ||
            wordAt(wordCommand, frame.word, frame.redirect, parentPath, frame.element as number | undefined, frame.variant as number | undefined)?.parts[parent.part as number]?.kind !== 'arithmetic-subscript') return invalid();
        } else if (frame.kind === 'arithmetic') {
          if (frame.mode !== 'scalar' ||
            !['expand', 'evaluate', 'error', 'finish'].includes(String(frame.phase)) || !Array.isArray(frame.fields) || frame.fields.length !== 0 || frame.whitespace !== false) return invalid();
          if (parent.kind === 'arithmetic-command') {
            if (command.kind !== 'arithmetic-command' || parent.phase !== 'body' || path.length !== 0 || frame.word !== 0 || frame.redirect || frame.prefix) return invalid();
          } else if (parent.kind === 'arithmetic-for') {
            if (command.kind !== 'arithmetic-for' || parent.phase !== 'evaluate' || path.length !== 0 || frame.word !== parent.word || frame.redirect || frame.prefix) return invalid();
          } else {
            if (parent.kind !== 'word' && parent.kind !== 'parameter' && parent.kind !== 'arithmetic' && parent.kind !== 'arithmetic-subscript' || parent.kind !== 'word' && parent.phase !== 'expand' && parent.phase !== 'subscript' ||
              frame.word !== parent.word || frame.redirect !== parent.redirect || frame.prefix !== parent.prefix) return invalid();
            const parentPath = parent.kind === 'word' ? [] : parent.path as number[];
            if (path.length !== parentPath.length + 1 || path.at(-1) !== parent.part || !parentPath.every((entry, index) => path[index] === entry) ||
              wordAt(wordCommand, frame.word, frame.redirect, parentPath, frame.element as number | undefined, frame.variant as number | undefined)?.parts[parent.part as number]?.kind !== 'arithmetic') return invalid();
          }
          if (frame.phase === 'expand') { if (frame.evaluation !== null) return invalid(); }
          else {
            if (frame.part !== word?.parts.length) return invalid();
            if (frame.evaluation === null) { if (frame.phase !== 'evaluate') return invalid(); }
            else {
              checkArithmetic(frame.evaluation, frame.value, String(frame.phase), value.limits.maxArithmeticSteps, value.limits.maxArithmeticDepth, value.arithmeticSteps as number);
            }
          }
        } else if (frame.kind === "parameter") {
          if (parent.kind !== "word" && parent.kind !== "parameter" && parent.kind !== 'arithmetic' && parent.kind !== 'arithmetic-subscript' || parent.kind !== 'word' && parent.phase !== "expand" && parent.phase !== "subscript" ||
            !["subscript", "index", "index-warning", "index-error", "enter", "reference", "expand", "finish", "assign", "error", "invalid", "match", "transform", "prompt", "slice", "removed", "unbound"].includes(String(frame.phase)) || frame.word !== parent.word || frame.redirect !== parent.redirect ||
            frame.prefix !== parent.prefix) return invalid();
          const parentPath = parent.kind !== 'word' ? parent.path as number[] : [];
          if (path.length !== parentPath.length + 1 || (path.at(-1)! < 0 ? -path.at(-1)! - 1 : path.at(-1)) !== parent.part || !parentPath.every((entry, index) => path[index] === entry)) return invalid();
          const sourceParameter = parameterPart(wordAt(wordCommand, frame.word, frame.redirect, parentPath, frame.element as number | undefined, frame.variant as number | undefined)?.parts[parent.part as number]);
          if (sourceParameter?.kind !== "parameter") return invalid();
          if (frame.namerefLocal !== undefined && (!variable(frame.namerefLocal, frame.nameref) || typeof frame.nameref !== 'string' || !identifier(frame.nameref))) return invalid();
          if (frame.indirect !== undefined) {
            const selected = frame.indirect;
            if (!sourceParameter.indirect && frame.nameref === undefined || !record(selected) || !integer(selected.reference) || !shellValue(frame.target) || typeof selected.unreadable !== 'boolean' || selected.pass !== 1 && selected.pass !== 2 ||
              selected.pass === 2 && !['#', '##', '%', '%%', ':', '^', '^^', ',', ',,', '/', '//', '/#', '/%', '@a', '@A', '@P', '@Q', '@E', '@U', '@u', '@L', '@K', '@k', '@invalid'].includes(sourceParameter.operator) ||
              !references.get(JSON.stringify(joinValues([frame.target, '='])))?.has(selected.reference) || selected.key !== null && !shellValue(selected.key) ||
              (selected.key === null ? selected.kind !== null : selected.kind !== 'indexed' && selected.kind !== 'associative' || selected.kind === 'indexed' && !number(selected.key)) ||
              selected.key !== null && (selected.key.length === 0 || selected.kind === 'indexed' && (selected.key as string).startsWith('-')) && !selected.unreadable ||
              selected.key === null && (frame.phase !== 'reference' || value.frames[index + 1]?.kind !== 'indirect-reference' || selected.unreadable)) return invalid();
            const script = program[selected.reference], command = script?.lists[0]?.commands[0], word = command?.kind === 'simple' ? command.words[0] : undefined;
            const array = word?.array, element = array?.elements[0], operand = element && array?.words[element.value];
            if (script?.lists.length !== 1 || script.lists[0]!.commands.length !== 1 || command?.kind !== 'simple' || command.redirects.length || command.words.length !== 1 ||
              !word?.assignment || word.assignment.endsWith('+') || !array || !equalValues(array.label, frame.target) || array.compound || array.elements.length !== 1 || element?.subscript === null || element?.subscript === undefined ||
              operand?.parts.length !== 1 || operand.parts[0]?.kind !== 'text' || operand.parts[0].value !== '' || frame.target.length <= word.assignment.length + 2) return invalid();
          }

          const indirectVector = typeof frame.target === 'string' && (frame.target.endsWith('[@]') || frame.target.endsWith('[*]')) && identifier(frame.target.slice(0, -3)) ? frame.target.at(-2) as '@' | '*' : null;
          if (frame.arrayTransform !== undefined) {
            const selection = frame.arrayTransform;
            if (frame.phase !== 'transform' || sourceParameter.operator !== '@K' && sourceParameter.operator !== '@k' ||
              !indirectVector && (!sourceParameter.subscript || sourceParameter.indirect || frame.arrayMode !== '@' && frame.arrayMode !== '*') ||
              !record(selection) || selection.kind !== 'indexed' && selection.kind !== 'associative' || !values(selection.keys) || !values(frame.operands) ||
              selection.keys.length === 0 || selection.keys.length !== frame.operands.length || new Set(selection.keys.map(key => JSON.stringify(key))).size !== selection.keys.length ||
              !selection.keys.every((key, index, keys) => key.length > 0 && (selection.kind !== 'indexed' || typeof key === 'string' && number(key) && !key.startsWith('-') && (index === 0 || BigInt(keys[index - 1] as string) < BigInt(key))))) return invalid();
          }
          const subscript = ['subscript', 'index', 'index-warning', 'index-error'].includes(String(frame.phase));
          if (frame.destination !== undefined && (sourceParameter.operator !== '=' || !sourceParameter.subscript ||
            !record(frame.destination) || !shellValue(frame.destination.value) || typeof frame.destination.selected !== 'boolean' ||
            (frame.destination.selected ? frame.phase !== 'assign' || frame.arrayMode !== 'scalar' : !subscript))) return invalid();
          if (subscript && frame.declaration !== undefined) return invalid();
          if (sourceParameter.subscript ? subscript ? frame.key !== undefined || path.at(-1)! >= 0 : !shellValue(frame.key) || path.at(-1)! < 0
            : subscript || frame.key !== undefined || path.at(-1)! < 0) return invalid();
          if (sourceParameter.subscript && !subscript ? !['scalar', '@', '*'].includes(String(frame.arrayMode)) ||
            frame.arrayMode !== 'scalar' && frame.arrayMode !== sourceParameter.subscript.plain : frame.arrayMode !== undefined) return invalid();
          if (subscript) {
            if (frame.mode !== 'scalar' || !Array.isArray(frame.fields) || frame.fields.length !== 0 || frame.target !== undefined || frame.operands !== undefined ||
              frame.whitespace !== false || frame.quotedEmpty !== undefined) return invalid();
            if (frame.phase === 'subscript') { if (frame.indexEvaluation !== undefined) return invalid(); }
            else if (frame.phase === 'index-warning') {
              if (frame.part !== word.parts.length || sourceParameter.length || frame.destination !== undefined) return invalid();
              if (frame.indexEvaluation === undefined) { if (!shellValue(frame.value) || frame.value.length !== 0) return invalid(); }
              else {
                checkArithmetic(frame.indexEvaluation, frame.value, 'finish', value.limits.maxArithmeticSteps, value.limits.maxArithmeticDepth, value.arithmeticSteps);
                if (!record(frame.indexEvaluation) || !number(frame.indexEvaluation.value) || !frame.indexEvaluation.value.startsWith('-')) return invalid();
              }
            }
            else {
              if (frame.part !== word.parts.length) return invalid();
              checkArithmetic(frame.indexEvaluation, frame.value, frame.phase === 'index' ? 'evaluate' : 'error', value.limits.maxArithmeticSteps, value.limits.maxArithmeticDepth, value.arithmeticSteps);
            }
          } else {
          if (frame.indexEvaluation !== undefined) return invalid();
          if (sourceParameter.indirect && frame.nameref === undefined) {
            if (frame.phase === 'enter' ? frame.target !== undefined && !(sourceParameter.operator.startsWith('@') && frame.target === null) : frame.target !== null && !shellValue(frame.target)) return invalid();
            if (frame.phase !== 'enter' && frame.phase !== 'reference' && (frame.target === null
              ? !sourceParameter.operator.startsWith('@') && sourceParameter.name !== '@' && sourceParameter.name !== '*' && !(decimal(sourceParameter.name) && Number(sourceParameter.name) > 0)
              : frame.indirect === undefined && (typeof frame.target !== 'string' || !identifier(frame.target) && !['?', '#', '@', '*', '-', '$'].includes(frame.target) && !decimal(frame.target) && !indirectVector))) return invalid();
          } else if (frame.nameref === undefined && (frame.target !== undefined || frame.phase === 'reference')) return invalid();
          if (frame.namerefInvalid !== undefined && (frame.namerefInvalid !== true || !shellValue(frame.nameref) || sourceParameter.subscript || identifier(frame.nameref) || !sourceParameter.indirect && frame.phase !== 'enter')) return invalid();
          if (frame.nameref !== undefined && frame.nameref !== null) {
            if (!shellValue(frame.nameref)) return invalid();
            if (storedName(frame.nameref) && frame.namerefInvalid) return invalid();
            if (!storedName(frame.nameref)) {
              let target: Script[] = [];
              try { parsedWork = 0; target = parse(joinValues([frame.nameref, '=']), maxSyntaxDepth, [], true, { offset: 0, byteLocale: false, work }); } catch { if (!frame.namerefInvalid) return invalid(); }
              const command = target[0]?.lists[0]?.commands[0], array = command?.kind === 'simple' ? command.words[0]?.array : undefined;
              const valid = target[0]?.lists.length === 1 && target[0].lists[0]!.commands.length === 1 && command?.kind === 'simple' && !command.redirects.length && command.words.length === 1 && array && !array.compound && equalValues(array.label, frame.nameref);
              if (Boolean(valid) === Boolean(frame.namerefInvalid)) return invalid();
            }
          }
          const parameter = typeof frame.target === 'string' ? { ...sourceParameter, name: indirectVector ?? frame.target } : frame.arrayMode === '@' || frame.arrayMode === '*' ? { ...sourceParameter, name: frame.arrayMode } : sourceParameter;
          const removal = parameter.operator === "#" || parameter.operator === "##" || parameter.operator === "%" || parameter.operator === "%%" ||
            parameter.operator === '^' || parameter.operator === '^^' || parameter.operator === ',' || parameter.operator === ',,';
          const substring = parameter.operator === ':';
          if (frame.arrayIndices !== undefined && (!sourceParameter.subscript && !indirectVector || !substring || parameter.name !== '@' && parameter.name !== '*' ||
            !strings(frame.arrayIndices) || !frame.arrayIndices.every((key, index, keys) => number(key) && !key.startsWith('-') && (index === 0 || BigInt(keys[index - 1]!) < BigInt(key))) ||
            ['enter', 'reference', 'unbound'].includes(String(frame.phase)) || !values(frame.operands) || frame.operands.length > frame.arrayIndices.length)) return invalid();
          const replacement = parameter.operator === '/' || parameter.operator === '//' || parameter.operator === '/#' || parameter.operator === '/%';
          const transform = parameter.operator === '@P' || parameter.operator === '@Q' || parameter.operator === '@E' || parameter.operator === '@U' || parameter.operator === '@u' || parameter.operator === '@L' || parameter.operator === '@a' || parameter.operator === '@A' || parameter.operator === '@K' || parameter.operator === '@k' || parameter.operator === '@invalid';
          const names = parameter.operator === '@' || parameter.operator === '*';
          const selected = frame.phase === "expand" || frame.phase === "assign" || frame.phase === "error";
          const mode = (removal || substring || replacement || transform) && frame.phase !== "enter" && frame.phase !== 'reference' && frame.phase !== "unbound" ? substring ? 'scalar' : replacement && frame.search !== undefined ? frame.mode === 'scalar' ? 'scalar' : 'replacement' : "pattern"
            : selected && parameter.operator === "=" ? "assignment" : selected && parameter.operator === "?" ? "message" : parent.mode;
          if (parameter.operator === '') {
            if (!['enter', 'reference', 'finish', 'unbound', ...(parameter.length && parameter.subscript && shellValue(frame.key) && frame.key.length === 0 ? ['invalid'] : [])].includes(String(frame.phase)) || frame.part !== 0 || frame.operands !== undefined ||
              frame.phase === 'unbound' && value.frames[index + 1]?.kind !== 'unbound' && value.frames[index + 1]?.kind !== 'unwind') return invalid();
          } else if (names) {
            if (frame.part !== 0 || frame.phase !== 'enter' && frame.phase !== 'removed' ||
              (frame.phase === 'enter' ? frame.operands !== undefined : !values(frame.operands) || !frame.operands.every((name, index, all) =>
                storedName(variableKey(name)) && indexValue(name, parameter.name) === 0 && (index === 0 || compareValues(all[index - 1]!, name) < 0)))) return invalid();
          } else if (removal || substring || replacement || transform) {
            if (!(transform ? ['enter', 'reference', 'transform', ...(parameter.operator === '@P' ? ['prompt'] : []), 'removed', 'unbound'] : substring ? ['enter', 'reference', 'expand', 'slice', 'error', 'removed', 'unbound'] : ["enter", "reference", "expand", "match", "removed", "unbound"]).includes(String(frame.phase))) return invalid();
            if (frame.phase === "enter" || frame.phase === 'reference' || frame.phase === "unbound") {
              if (frame.operands !== undefined || frame.part !== 0 || frame.phase === "unbound" && frame.target !== null && ["?", "#", "@", "*", "-", "$"].includes(parameter.name)) return invalid();
              if (frame.phase === "unbound" && value.frames[index + 1]?.kind !== "unbound" && value.frames[index + 1]?.kind !== "unwind") return invalid();
            } else if (!values(frame.operands) || parameter.operator !== '@A' && parameter.name !== "@" && parameter.name !== "*" && frame.operands.length !== 1 ||
              !Array.isArray(frame.fields) || frame.fields.length !== 0 || frame.whitespace !== false ||
              (frame.phase === "match" || frame.phase === "transform") && frame.part !== word?.parts.length ||
              !substring && frame.phase === "removed" && frame.part !== 0 && frame.part !== word?.parts.length) return invalid();
          } else if (frame.operands !== undefined || ["match", "transform", "prompt", "slice", "removed", "unbound"].includes(String(frame.phase))) return invalid();
          if (parameter.operator === '@A' && (frame.phase === 'transform' || frame.phase === 'removed')) {
            const declaration = frame.declaration;
            if (!record(declaration) || !attributes(declaration.attributes) ||
              typeof declaration.vector !== 'boolean' || !values(frame.operands) || !declaration.vector && (frame.phase === 'removed' ? frame.operands.length !== 1 && parameter.name !== '@' && parameter.name !== '*' : frame.operands.length > 1)) return invalid();
            const flags = declaration.attributes;
            const binding = typeof frame.target === 'string' ? frame.target : sourceParameter.name;
            const positional = binding === '@' || binding === '*';
            const array = declaration.attributes.startsWith('a') || declaration.attributes.startsWith('A');
            if (declaration.vector !== (positional || (indirectVector !== null || frame.target === undefined && (frame.arrayMode === '@' || frame.arrayMode === '*')) && array) ||
              positional && declaration.attributes !== '' || frame.phase === 'transform' && (!declaration.attributes && frame.operands.length === 0 ||
                declaration.vector && array && declaration.keys === undefined && frame.operands.length > 0)) return invalid();
            if (declaration.keys !== undefined) {
              if (frame.phase !== 'transform' || !declaration.vector || !values(declaration.keys) || declaration.keys.length !== frame.operands.length ||
                !array || new Set(declaration.keys.map(key => JSON.stringify(key))).size !== declaration.keys.length ||
                !declaration.keys.every((key, index, keys) => key.length > 0 && (!flags.startsWith('a') || typeof key === 'string' && number(key) && !key.startsWith('-') && (index === 0 || BigInt(keys[index - 1] as string) < BigInt(key))))) return invalid();
            }
          } else if (frame.declaration !== undefined) return invalid();
          if (parameter.operator === '@a' && frame.operands !== undefined) {
            const operands = frame.operands;
            if (!strings(operands) || frame.phase === 'transform' && operands.length === 0 || !operands.every(value => attributes(value) && value === operands[0])) return invalid();
          }
          if (replacement) {
            if (frame.search !== undefined ? !shellValue(frame.search) || frame.phase === 'enter' || frame.phase === 'unbound' || Number(frame.part) < word.replacementStart!
              : frame.phase === 'match' || frame.phase === 'removed' && frame.part !== 0 || frame.phase === 'expand' && Number(frame.part) > word.replacementStart!) return invalid();
          } else if (frame.search !== undefined) return invalid();
          if (substring ? ['enter', 'reference', 'unbound'].includes(String(frame.phase)) ? frame.unicode !== undefined : typeof frame.unicode !== 'boolean' : frame.unicode !== undefined) return invalid();
          if (substring) {
            if (frame.phase === 'expand' ? frame.part !== 0 && frame.part !== 1 || frame.value !== '' || frame.present !== false
              : frame.phase === 'slice' || frame.phase === 'error' ? frame.part !== word?.parts.length || (word.parts.length === 1 ? frame.value !== '' : !number(frame.value)) : false) return invalid();
            if (frame.phase === 'slice' || frame.phase === 'error' || frame.phase === 'expand' && frame.part === 1) {
              if (!integer(frame.start) || !values(frame.operands) || frame.operands.length === 0) return invalid();
              const vector = parameter.name === '@' || parameter.name === '*';
              const size = vector ? frame.operands.length : valueCharacters(frame.operands[0]!, frame.unicode as boolean).length;
              if ((vector ? size : frame.operands[0]!.length) + 1 > value.arithmeticSteps || frame.start > size) return invalid();
              if (frame.phase === 'error' && (word?.parts.length !== 2 || !number(frame.value) || BigInt(frame.value) >= 0n || !vector && BigInt(size) + BigInt(frame.value) >= BigInt(frame.start))) return invalid();
            } else if (frame.start !== undefined) return invalid();
            if (frame.phase === 'removed' && frame.part !== 0 && frame.part !== 1 && frame.part !== word?.parts.length) return invalid();
          } else if (frame.start !== undefined) return invalid();
          if (frame.mode !== mode || frame.phase === "assign" && (parameter.operator !== "=" || !storedName(parameter.name) || frame.part !== word?.parts.length) ||
            frame.phase === "error" && (parameter.operator !== "?" && !substring || frame.part !== word?.parts.length) ||
            frame.phase === "invalid" && (frame.part !== 0 || !(parameter.length && parameter.subscript) && (parameter.operator !== "=" || identifier(parameter.name))) ||
            selected && parameter.operator === "=" && (!storedName(parameter.name) || !Array.isArray(frame.fields) || frame.fields.length !== 0)) return invalid();
          if ((frame.phase === 'enter' || frame.phase === 'reference') && frame.mode === 'regex') {
            const fragments = frame.regex ?? [], original = parent.regex ?? [];
            if (!regex(fragments) || !regex(original) || fragments.length !== original.length || !fragments.every((part, index) =>
              part.quoted === original[index]!.quoted && equalValues(part.value, original[index]!.value))) return invalid();
          }
          if ((frame.phase === "enter" || frame.phase === 'reference') && (frame.quotedEmpty !== parent.quotedEmpty || frame.part !== 0 || !shellValue(frame.value) || !shellValue(parent.value) || !equalValues(frame.value, parent.value) || !shellValue(frame.pattern) || !shellValue(parent.pattern) || !equalValues(frame.pattern, parent.pattern) || frame.present !== parent.present ||
            !values(frame.fields) || frame.fields.length !== (parent.fields as string[]).length || !frame.fields.every((field, index) => equalValues(field, (parent.fields as Value[])[index]!)) ||
            !values(frame.patterns) || frame.patterns.length !== (parent.patterns as string[]).length || !frame.patterns.every((pattern, index) => equalValues(pattern, (parent.patterns as Value[])[index]!)))) return invalid();
          }
        } else if (frame.redirect) {
          const redirect = command.redirects[frame.word];
          if (frame.diagnostic && redirect?.variable !== undefined && (frame.phase !== 'error' || !Array.isArray(frame.fields) || frame.fields.length !== 0 || frame.variant !== undefined)) return invalid();
          if (!wrapper || wrapper.kind !== "redirect" || wrapper.index !== frame.word || wrapper.phase !== "targets" || frame.prefix ||
            frame.mode !== (redirect?.operator === "<<" || redirect?.operator === "<<-" ? "scalar" : redirect?.operator === '<<<' ? 'assignment' : "fields")) return invalid();
        } else if (parent.kind === 'prompt') {
          if (parent.phase !== 'expand' || frame.word !== 0 || frame.prefix || frame.mode !== 'scalar' || frame.element !== undefined || frame.variant !== undefined) return invalid();
        } else if (parent.kind === 'conditional') {
          if (command.kind !== 'conditional' || parent.phase !== 'expand' || frame.word !== parent.word || frame.prefix || !Array.isArray(parent.operands) || !Array.isArray(parent.stack)) return invalid();
          const top = parent.stack.at(-1);
          const node = record(top) && integer(top.node) ? command.nodes[top.node] : undefined;
          if (node?.kind !== 'test' || frame.mode !== (parent.operands.length === 1 ? node.operator === '=~' ? 'regex' : ['=', '==', '!='].includes(node.operator) ? 'pattern' : 'scalar' : 'scalar')) return invalid();
        } else if (parent.kind === "case") {
          if (parent.phase !== (frame.word === 0 ? "subject" : "expand") || frame.word !== parent.word || frame.mode !== (frame.word === 0 ? "scalar" : "pattern") || frame.prefix) return invalid();
        } else if (parent.kind === 'unset' || parent.kind === 'arithmetic-reference' || parent.kind === 'indirect-reference' || parent.kind === 'binding-reference' || parent.kind === 'read-target' || parent.kind === 'descriptor-target' || parent.kind === 'wait-target') {
          if (parent.phase !== 'subscript' || frame.reference !== parent.reference || frame.word !== 0 || frame.prefix !== (parent.kind === 'arithmetic-reference' || parent.kind === 'indirect-reference' || parent.kind === 'binding-reference' || parent.kind === 'read-target' || parent.kind === 'descriptor-target' || parent.kind === 'wait-target' ? parent.prefix : false) || frame.mode !== 'scalar' ||
            wordCommand.kind !== 'simple' || frame.element !== wordCommand.words[0]?.array?.elements[0]?.subscript) return invalid();
        } else if (parent.kind === 'declaration-operand') {
          const array = command.kind === 'simple' ? command.words[frame.word]?.array : undefined, element = array?.elements[0];
          if (!element || array?.compound || frame.word !== parent.word || frame.prefix ||
            (parent.phase === 'key' ? frame.element !== element.subscript || frame.mode !== 'scalar'
              : parent.phase !== 'value' || frame.element !== element.value || frame.mode !== 'assignment')) return invalid();
        } else if (parent.kind === 'array-assignment') {
          if (wordCommand.kind !== 'simple' || frame.word !== parent.word || !frame.prefix || !Array.isArray(parent.values)) return invalid();
          const array = wordCommand.words[frame.word]?.array;
          const elements = array ? arrayElements(array, parent.braceexpand === true) : undefined;
          const element = elements?.[parent.phase === 'value' || parent.phase === 'expand-key' ? parent.values.length : Number(parent.index)];
          if (!array || !element || (parent.phase === 'value' ? frame.element !== element.value || frame.mode !== (parent.arrayKind === 'associative' && array.compound && (parent.reference !== undefined || parent.scope !== undefined || value.frames[index - 2]?.kind === 'declaration' || value.frames[index - 2]?.args?.length === 0) ? 'scalar' : array.compound && element.subscript === null ? 'fields' : 'assignment')
            : parent.phase !== 'subscript' && parent.phase !== 'expand-key' || frame.element !== element.subscript || frame.mode !== 'scalar')) return invalid();
        } else if (parent.kind === 'coproc') {
          if (command.kind !== 'coproc' || parent.phase !== 'name' || frame.word !== 0 || frame.prefix || frame.mode !== 'scalar') return invalid();
        } else if (parent.kind !== "simple" && parent.kind !== "for" && parent.kind !== "select" || parent.phase !== (parent.kind === "simple" ? frame.prefix ? "assignments" : "arguments" : "words") || frame.word !== parent.word) return invalid();
        // Enablement can change in a trap after word expansion selected its mode.
        else if (frame.variant === undefined && parent.kind === 'simple' && !frame.prefix && ['local', 'export', 'declare', 'typeset', 'readonly'].includes((parent.args as string[])[0]!) && word?.assignment !== null
          ? frame.mode !== 'assignment' && frame.mode !== 'fields'
          : frame.mode !== (frame.variant === undefined && frame.prefix ? 'assignment' : 'fields')) return invalid();
        if (frame.quotedEmpty !== undefined && (frame.quotedEmpty !== true || frame.mode !== 'pattern')) return invalid();
        if (!integer(frame.part) || frame.part > word.parts.length || !values(frame.fields) || !values(frame.patterns) || (frame.kind === 'word' && frame.phase === 'error' ? frame.patterns.length !== 0 : frame.patterns.length !== frame.fields.length) || !shellValue(frame.pattern) || !shellValue(frame.value) ||
          typeof frame.whitespace !== "boolean" || frame.whitespace && (frame.present !== false || frame.value !== "" || (frame.fields as string[]).length === 0) ||
          typeof frame.present !== "boolean" || !["fields", "scalar", "assignment", "pattern", "message", "replacement", "regex"].includes(String(frame.mode)) || typeof frame.prefix !== "boolean" ||
          frame.kind === "word" && frame.prefix && parent.kind !== 'array-assignment' && parent.kind !== 'read-target' && parent.kind !== 'arithmetic-reference' && parent.kind !== 'indirect-reference' && parent.kind !== 'binding-reference' && (parent.kind !== "simple" || parent.phase !== 'assignments' || word.assignment === null || frame.mode !== "assignment")) return invalid();
        if (frame.regex !== undefined && (frame.mode !== 'regex' || !regex(frame.regex))) return invalid();
        if (frame.mode === 'regex' && (!equalValues(joinValues((frame.regex as { value: Value }[] | undefined ?? []).map(part => part.value)), joinValues([...frame.fields, frame.value])) || frame.fields.length > 1 || frame.whitespace)) return invalid();
        if (frame.appendUnset !== undefined && (frame.appendUnset !== true || frame.kind !== 'word' || !frame.prefix || frame.redirect ||
          !word.assignment?.endsWith('+') || parent.kind !== 'simple' || (parent.args as string[]).length === 0)) return invalid();
      } else {
        if (frame.kind === "unbound" && parent.kind === "parameter" && parent.phase === "unbound") {
          const path = parent.path as number[];
          const parameter = parameterPart(wordAt(wordCommand, parent.word as number, parent.redirect as boolean, path.slice(0, -1), parent.element as number | undefined, parent.variant as number | undefined)?.parts[path.at(-1)!]);
          if (parameter?.kind !== "parameter" || frame.name !== (parameter.indirect ? '!' + parameter.name : parameter.name)) return invalid();
          continue;
        }
        if (parent.kind !== "word" && parent.kind !== "parameter" && parent.kind !== 'arithmetic' && parent.kind !== 'arithmetic-subscript' || parent.kind !== 'word' && parent.phase !== "expand" && parent.phase !== "subscript") return invalid();
        const word = wordAt(wordCommand, parent.word as number, parent.redirect as boolean, parent.kind !== 'word' ? parent.path as number[] : [], parent.element as number | undefined, parent.variant as number | undefined);
        const part = word?.parts[parent.part as number];
        if (frame.kind === 'bad-substitution') {
          if (part?.kind !== 'bad-substitution' || frame.errexitStatus !== part.errexitStatus || !shellValue(frame.source) || !equalValues(frame.source, part.source) || (part.diagnostic === undefined ? frame.diagnostic !== undefined : !shellValue(frame.diagnostic) || !equalValues(frame.diagnostic, part.diagnostic)) ||
            frame.reference !== undefined && !integer(frame.reference) || frame.reference !== parent.reference) return invalid();
          continue;
        }
        if (frame.kind === "unbound") {
          if (part?.kind !== "variable" && part?.kind !== "length" || frame.name !== (part.kind === 'variable' && part.value === '!' && !part.braced ? '$!' : part.value) ||
            part.kind === 'length' && part.value === '!' || ["?", "#", "@", "*", "-", "$"].includes(part.value)) return invalid();
          continue;
        }
        if (frame.kind === 'process-start') {
          if (part?.kind !== 'process' || frame.body !== part.script || frame.mode !== part.mode) return invalid();
          continue;
        }
        const capture = typeof frame.capture === "string" ? descriptions[frame.capture] : undefined;
        if (part?.kind !== "substitution" || (program[part.script]!.backtick && frame.phase !== 'enter'
          ? !integer(frame.body) || units.get(frame.body)?.backtick !== part.script || units.get(frame.body)?.offset !== program[part.script]!.backtick!.offsets[0]
          : frame.body !== part.script) || !["enter", "body", "finish"].includes(String(frame.phase)) ||
          typeof frame.capture !== "string" || !record(capture) || capture.kind !== "capture" || owned.has(frame.capture) ||
          !environment(frame.saved) || !locals(frame.locals) || frame.phase === "enter" && (capture.bytes as number[]).length !== 0) return invalid();
        if (Object.values((frame.saved as Record<string, unknown>).fds as object).includes(frame.capture)) return invalid();
        owned.add(frame.capture);
      }
      continue;
    }
    if (frame.kind === "unwind") {
      if (frame.subshellFailure !== undefined) {
        const failure = frame.subshellFailure, destination = value.frames[Number(frame.target)];
        const outer = destination?.kind === 'subshell' ? program[destination.script]?.lists[destination.list]?.commands[destination.command] : undefined;
        if (!record(failure) || Object.keys(failure).length !== 2 || !integer(failure.status) || failure.status === 0 || failure.status > 255 || typeof failure.invert !== 'boolean' || failure.invert && frame.integerFailure === true ||
          frame.action !== 'exit' || !['arithmetic', 'parameter', 'nounset', 'readonly', 'array', 'failglob'].includes(String(frame.interrupt)) || outer?.kind !== 'subshell' ||
          !subshellInvertsBody(program, value.frames.slice(0, index) as Snapshot['frames'], outer.body) ||
          (frame.initialStatus ?? frame.status) !== (failure.invert ? Number(failure.status === 0) : failure.status)) return invalid();
      }
      const status = record(frame.subshellFailure) ? frame.subshellFailure.status : frame.initialStatus ?? frame.status;
      if (frame.initialStatus !== undefined) {
        const child = value.frames.slice(index + 1).find(entry => (entry.kind === 'subshell' || entry.kind === 'substitution') && record(entry.saved) || entry.kind === 'pipeline' || entry.kind === 'background');
        const exited = child && record(child.saved) ? child.saved.exitTrapFired : value.exitTrapFired;
        if (!integer(frame.initialStatus) || frame.initialStatus > 255 || frame.initialStatus === frame.status || !exited ||
          frame.action !== 'exit' && frame.action !== 'return' || frame.interrupt === 'KILL') return invalid();
      }
      const promptTarget = integer(frame.target) && frame.target < index && value.frames[frame.target]?.kind === 'prompt' && value.frames[frame.target]?.phase === 'expand' &&
        frame.action === 'discard' && ['arithmetic', 'parameter', 'nounset'].includes(String(frame.interrupt));
      if (frame.subscriptFailure !== undefined && (frame.subscriptFailure !== true || frame.interrupt !== 'parameter' || frame.action !== 'exit' || status !== 1 || frame.integerFailure !== undefined ||
        frame.phase === 'before' && (parent?.kind !== 'parameter' || parent.phase !== 'assign' || !shellValue(parent.key) || !(parent.key.length === 0 || typeof parent.key === 'string' && parent.key.startsWith('-'))))) return invalid();
      if (frame.integerFailure !== undefined) {
        const child = value.frames.slice(0, index).some(entry => (entry.kind === 'subshell' && entry.redirecting !== true && entry.externalRedirection !== true || entry.kind === 'substitution') && (entry.phase === 'body' || entry.phase === 'finish'));
        const exit = value.frames[index + 1];
        const cleaned = index === 1 && parent?.kind === 'script' && frame.target === -1 && frame.interrupt === 'nounset' && status === 127 && exit?.kind === 'trap' && exit.signal === 'EXIT';
        if (frame.integerFailure !== true || frame.action !== 'exit' || (frame.interrupt === 'arithmetic' ? status !== 1 : frame.interrupt !== 'nounset' ||
          (child ? status !== 1 : status !== 127 && (status !== 1 || !value.errexit && !value.exitTrapFired))) ||
          frame.phase === 'before' && parent?.kind !== 'integer-value' && !cleaned && root.closing === null) return invalid();
      }
      const compoundReference = integer(frame.reference) && [...compounds.values()].some(entries => entries.has(frame.reference as number));
      const command = integer(frame.command) ? script.lists[frame.list]?.commands[frame.command] : undefined;
      const killed = value.frames.slice(index + 1).some(entry => entry.kind === 'unwind' && entry.interrupt === 'KILL' || entry.kind === 'signal' && entry.signal === 'KILL' || cancelledUnwind(entry));
      const next = value.frames[index + 1];
      const children = record(frame.cleanup) && frame.cleanup.phase === 'children' &&
        (next?.kind === 'signal' && next.signal === 'CHLD' && next.children !== undefined || next?.kind === 'unwind' && (next.action === 'exit' || next.action === 'return'));
      if (index !== value.frames.length - 1 && !killed && !children && next?.kind !== 'coproc-cleanup' && !(next?.kind === "trap" && next.signal === "EXIT" && frame.phase === "before") || !parent || !command || frame.interrupt !== "parameter" && frame.interrupt !== "errexit" && frame.interrupt !== "nounset" && frame.interrupt !== 'nameref' && frame.interrupt !== 'arithmetic' && frame.interrupt !== 'failglob' && frame.interrupt !== 'readonly' && frame.interrupt !== 'debug' && command.kind !== "simple" && !(frame.replacement === true && command.kind === 'subshell') ||
        !["before", "pop"].includes(String(frame.phase)) || !["break", "continue", "exit", "return", "discard"].includes(String(frame.action)) ||
        !shellStatus(frame.status) || !Number.isSafeInteger(frame.target) || frame.interrupt !== null && frame.interrupt !== "syntax" && frame.interrupt !== "parameter" && frame.interrupt !== "errexit" && frame.interrupt !== "nounset" && frame.interrupt !== 'nameref' && frame.interrupt !== 'arithmetic' && frame.interrupt !== 'declaration' && frame.interrupt !== 'readonly' && frame.interrupt !== 'failglob' && frame.interrupt !== 'handler' && frame.interrupt !== 'debug' && frame.interrupt !== 'let' && frame.interrupt !== 'array' && !signal(frame.interrupt)) return invalid();
      if (frame.interrupt === 'syntax' && (frame.action !== 'exit' || frame.status !== 2 || frame.sourceExit !== undefined)) return invalid();
      if (frame.interrupt === 'debug' && (frame.action !== 'return' || status !== (command.kind === 'pipeline' ? 0 : 2) || !['simple', 'conditional', 'arithmetic-command', 'for', 'select', 'case', 'arithmetic-for', 'pipeline'].includes(command.kind))) return invalid();
      if (frame.interrupt === 'array' && (command.kind !== 'simple' || status !== 1 || !['exit', 'discard'].includes(String(frame.action)) ||
        !command.words.some(word => word.array && (word.array.error || !word.array.compound)))) return invalid();
      if (frame.interrupt === 'let' && (command.kind !== 'simple' || frame.action !== 'exit' || status !== 1 && status !== 127)) return invalid();
      if (frame.interrupt === 'STOP' || frame.interrupt === 'CONT') return invalid();
      if (frame.interrupt === 'nameref' && (frame.action !== 'exit' || status !== 1 && (status !== 4 || !integer(frame.target) || !['subshell', 'background'].includes(String(value.frames[frame.target]?.kind))) || command.kind !== 'simple' || !command.words.some(word => word.assignment !== null && (status !== 4 || word.array?.compound)))) return invalid();
      if (frame.interrupt === 'readonly' && (!['exit', 'discard'].includes(String(frame.action)) || status !== 1 || frame.action === 'discard' && !value.frames.slice(0, index).some(entry => entry.kind === 'trap' && entry.phase === 'body'))) return invalid();
      if (frame.interrupt === 'declaration' && (command.kind !== 'simple' || !command.words.some(word => word.array) && !compoundReference || frame.action !== 'exit')) return invalid();
      if (frame.interrupt === 'nounset' && parent?.kind === 'parameter' && (parent.phase === 'error' || parent.phase === 'invalid')) return invalid();
      if (!promptTarget && frame.action === 'discard' && (frame.interrupt !== 'failglob' && frame.interrupt !== 'readonly' && frame.interrupt !== 'parameter' && frame.interrupt !== 'nounset' && frame.interrupt !== 'array' && frame.interrupt !== 'arithmetic' || status !== 1 && !(status === 2 && frame.interrupt === 'parameter') && !(status === 127 && integer(frame.target) && value.frames[frame.target]?.kind === 'simple' && ['nounset', 'parameter', 'arithmetic'].includes(String(frame.interrupt)))) || frame.interrupt === 'failglob' &&
        (frame.action === 'discard' ? status !== 1 : frame.action !== 'exit')) return invalid();
      if (frame.interrupt === "errexit" && frame.action !== "exit") return invalid();
      if (frame.childExit !== undefined && (frame.childExit !== true || frame.action !== 'exit' || frame.interrupt === 'KILL')) return invalid();
      if (frame.sourceExit !== undefined && (frame.sourceExit !== true || frame.action !== 'exit' || frame.target !== -1 || value.frames.slice(0, index).some(entry => entry.kind === 'call'))) return invalid();
      if (frame.interrupt === 'errexit' || (frame.interrupt === 'KILL' || cancelledUnwind(frame)) && frame.cleanup !== undefined) {
        const cleanup = frame.cleanup;
        if (!record(cleanup) || !['children', 'unwind', 'trap'].includes(String(cleanup.phase)) || cleanup.debug !== undefined && cleanup.debug !== true ||
          !fds(cleanup.fds) || !descriptorFlags(cleanup.closeOnExec, cleanup.fds) || !fds(cleanup.saved) || !descriptorFlags(cleanup.savedCloseOnExec, cleanup.saved) || !values(cleanup.positional) ||
          value.frames[index + 1]?.kind === 'trap' && cleanup.phase !== 'trap' ||
          cleanup.phase === 'trap' && index - 1 !== Math.max(0, frame.target as number)) return invalid();
      } else if (frame.cleanup !== undefined) return invalid();
      const promptReference = integer(frame.reference) && [...prompts.values()].some(entries => entries.has(frame.reference as number));
      if (compoundReference) {
        const reference = program[frame.reference as number]!, selected = reference.lists[0]?.commands[0];
        if (frame.interrupt === 'declaration' ? reference.error === undefined || status !== 1 :
          !['arithmetic', 'parameter', 'nounset', 'readonly', 'array', 'failglob'].includes(String(frame.interrupt)) || reference.lists.length !== 1 || reference.lists[0]!.commands.length !== 1 ||
          selected?.kind !== 'simple' || selected.words.length !== 1 || !selected.words[0]!.array?.compound || selected.redirects.length || selected.negate) return invalid();
      }
      if (frame.reference !== undefined && !promptReference && !compoundReference) {
        if (!integer(frame.reference) || frame.interrupt !== 'arithmetic' && frame.interrupt !== 'parameter' && frame.interrupt !== 'nounset' && frame.interrupt !== 'readonly' ||
          ![...sources.values(), ...references.values()].flatMap(entries => [...entries]).includes(frame.reference)) return invalid();
        const reference = program[frame.reference], command = reference?.lists[0]?.commands[0], word = command?.kind === 'simple' ? command.words[0] : undefined;
        const element = word?.array?.elements[0];
        if (reference?.lists.length !== 1 || reference.lists[0]!.commands.length !== 1 || command?.kind !== 'simple' || command.redirects.length || command.words.length !== 1 ||
          !word?.assignment || word.assignment.endsWith('+') || !word.array || word.array.compound || word.array.elements.length !== 1 || !element || element.subscript === null) return invalid();
        const parts = word.array.words[element.value]!.parts;
        if (parts.length !== 1 || parts[0]?.kind !== 'text' || parts[0].value !== '') return invalid();
      }
      if (frame.interrupt === "parameter" || frame.interrupt === "nounset" || frame.interrupt === 'arithmetic' || frame.interrupt === 'readonly') {
        const words = command.redirects.map(redirect => redirect.word);
        if (command.kind === "coproc" || command.kind === "simple" || command.kind === "for" || command.kind === "select" || command.kind === "case" || command.kind === 'conditional') words.push(...command.words ?? []);
        else if (command.kind === 'arithmetic-command') words.push(command.expression);
        else if (command.kind === 'arithmetic-for') words.push(...command.expressions);
        if (integer(frame.reference)) {
          const referenced = program[frame.reference]?.lists[0]?.commands[0];
          if (referenced?.kind === 'simple') words.push(...referenced.words);
        }
        let discardFailure = integer(frame.target) && frame.target < index && value.frames[frame.target]?.kind === 'simple';
        let substitutionSyntax = false;
        let failure = frame.integerFailure === true || frame.reference !== undefined || frame.interrupt === 'readonly' && command.redirects.some(redirect => redirect.variable !== undefined) || (command.kind === 'arithmetic-command' || command.kind === 'arithmetic-for' || command.kind === 'conditional') && frame.interrupt === 'arithmetic';
        while (words.length) {
          const word = words.pop()!;
          if (frame.interrupt === 'readonly' && word.assignment !== null) failure = true;
          if (word.array) { if (frame.interrupt === 'arithmetic') failure = true; words.push(...word.array.words); }
          for (const part of word.parts) {
          if ((part.kind === 'variable' || part.kind === 'length') && frame.interrupt === 'parameter') failure = true;
          if (part.kind === 'bad-substitution' && frame.interrupt === 'parameter') { failure = true; discardFailure = true; substitutionSyntax ||= part.errexitStatus === 2; }
          if ((part.kind === "variable" || part.kind === "length") && frame.interrupt === "nounset" && !["?", "#", "@", "*", "-", "$"].includes(part.value)) failure = true;
          if (part.kind === 'arithmetic' || part.kind === 'arithmetic-subscript') { if (frame.interrupt === 'arithmetic') { failure = true; if (part.kind === 'arithmetic') discardFailure = true; } words.push(part.word); }
          if (part.kind === "parameter") {
            if (frame.interrupt === 'parameter' && !part.subscript) failure = true;
            if (frame.interrupt === 'parameter' && part.operator === ':') discardFailure = true;
            if (part.subscript) { words.push(part.subscript); if (frame.interrupt === 'arithmetic' || frame.interrupt === 'nounset') failure = true; }
            if ((frame.interrupt === "parameter" || frame.interrupt === 'readonly') && (part.indirect || part.operator === "=" || part.length && part.subscript || part.operator === "?" || part.operator === ':' || part.operator === '@invalid')) failure = true;
            if (frame.interrupt === "nounset" && (part.indirect || (part.operator === ':' || part.operator === "#" || part.operator === "##" || part.operator === "%" || part.operator === "%%" ||
              part.operator === '@P' || part.operator === '@Q' || part.operator === '@E' || part.operator === '@U' || part.operator === '@u' || part.operator === '@L' || part.operator === '@a' || part.operator === '@A' || part.operator === '@K' || part.operator === '@k' || part.operator === '@invalid' ||
              part.operator === '^' || part.operator === '^^' || part.operator === ',' || part.operator === ',,' ||
              part.operator === '/' || part.operator === '//' || part.operator === '/#' || part.operator === '/%') &&
              !["?", "#", "@", "*", "-", "$"].includes(part.name))) failure = true;
            words.push(part.word);
          }
        }
        }
        if (!failure || !promptTarget && frame.action !== "exit" && !((frame.interrupt === 'readonly' || (frame.interrupt === 'parameter' || frame.interrupt === 'arithmetic' || frame.interrupt === 'nounset') && discardFailure) && frame.action === 'discard')) return invalid();
        if (frame.interrupt === 'parameter' && status === 2 && !substitutionSyntax) return invalid();
      }
      if (frame.interrupt === null && parent.kind === "simple" && (parent.phase !== "complete" || parent.script !== frame.script ||
        parent.list !== frame.list || parent.command !== frame.command)) return invalid();
      if (frame.replacement !== undefined) {
        const owner = value.frames[scope], target = integer(frame.target) ? value.frames[frame.target] : undefined;
        const outer = target?.kind === 'subshell' ? program[Number(target.script)]?.lists[Number(target.list)]?.commands[Number(target.command)] : undefined;
        const replacedSubshell = outer?.kind === 'subshell' && outer.body === frame.script && target?.phase === 'body' &&
          (command?.kind === 'simple' && !command.redirects.length || (command?.kind === 'simple' || command?.kind === 'subshell') && script.lists.length === 1 && script.lists[0]!.commands.length === 1);
        if (frame.replacement !== true || frame.action !== 'exit' || frame.interrupt !== null || !replacedSubshell && (id === '0' || frame.target !== scope ||
          owner?.kind !== 'background' || !record(owner.substitution) || frame.script !== owner.substitution.body && units.get(frame.script)?.backtick !== owner.substitution.body && ![...functions.keys()].some(body => { const group = program[body]?.functionBody; return group?.kind === 'group' && group.body === frame.script; })) ||
          command?.kind !== 'simple' && !(replacedSubshell && command?.kind === 'subshell') || command.negate || frame.list !== script.lists.length - 1 ||
          frame.command !== script.lists[frame.list]!.commands.length - 1 || script.lists[frame.list]!.background) return invalid();
      }
      const inner = value.frames.slice(0, index).findLastIndex(entry => (entry.kind === "substitution" || entry.kind === "subshell" && !(frame.replacement && entry.externalRedirection)) && (entry.phase === "body" || entry.phase === "finish") || (entry.kind === "pipeline" || entry.kind === "background"));
      const handler = frame.interrupt === 'KILL' ? -1 : value.frames.slice(0, index).findLastIndex(entry => entry.kind === "trap" && entry.signal === "EXIT");
      const cancelled = cancelledUnwind(frame);
      if (frame.interrupt === 'KILL' && (frame.action !== 'exit' || frame.status !== 137 || !cancelled && frame.target !== inner || !sources.get(JSON.stringify('exit 137'))?.has(frame.script) || frame.list !== 0 || frame.command !== 0)) return invalid();
      if (cancelled) continue;
      if ((frame.target as number) < Math.max(inner, handler)) return invalid();
      if (promptTarget) {
        if (value.frames.slice(Number(frame.target) + 1, index).some(entry => entry.kind === 'prompt')) return invalid();
      } else if (frame.action === 'discard') {
        if (!integer(frame.target) || frame.target >= index) return invalid();
        const target = value.frames[frame.target], redirect = value.frames[frame.target - 1];
        if (target.kind === 'simple') {
          if (frame.interrupt !== 'arithmetic' && frame.interrupt !== 'parameter' && frame.interrupt !== 'nounset' || target.script !== frame.script || target.list !== frame.list || target.command !== frame.command ||
            target.phase !== 'dispatch' || redirect?.kind !== 'redirect' || redirect.phase !== 'targets' || redirect.script !== frame.script || redirect.list !== frame.list || redirect.command !== frame.command ||
            !integer(redirect.index) || !command.redirects[redirect.index]) return invalid();
        } else {
          const reader = value.frames.slice(0, index).findLastIndex(entry => (entry.kind === 'eval' || entry.kind === 'source' || entry.kind === 'trap') && entry.phase === 'body');
          if (inner >= 0 || frame.target !== reader + 1 || target.kind !== 'script' || target.list === 0) return invalid();
        }
      } else if (frame.target === handler && handler > inner) {
        if (frame.action !== "exit" && frame.action !== "return") return invalid();
      } else if (frame.target === inner && inner >= 0) {
        if (value.frames[inner].phase !== "body" && value.frames[inner].phase !== "finish" && value.frames[inner].phase !== "leave" &&
          !(['pipeline', 'background'].includes(value.frames[inner].kind) && value.frames[inner].phase === 'close')) return invalid();
      } else if (integer(frame.target) && frame.target < index && value.frames[frame.target].kind === 'eval' && value.frames[frame.target].callback === true) {
        if (frame.action !== 'exit' || frame.interrupt !== 'arithmetic' || frame.status !== 1 || value.frames[frame.target].phase !== 'body') return invalid();
      } else if (frame.action === "exit") {
        if (frame.target !== -1 || inner !== -1) return invalid();
      } else {
        if (!integer(frame.target) || frame.target >= index) return invalid();
        if (frame.target < inner) return invalid();
        const target = value.frames[frame.target] as Record<string, unknown>;
        if (frame.action === "return") {
          if (target.kind !== "call" && target.kind !== "source" || target.phase !== "body" && !(target.kind === 'source' && ['start', 'input', 'parse'].includes(String(target.phase)) && frame.interrupt === 'handler') && !(target.kind === 'call' && target.phase === 'start' && frame.interrupt === 'handler') && !(target.kind === 'call' && target.phase === 'finish' && record(target.returning) && target.returning.handled === true && frame.interrupt === 'handler')) return invalid();
        } else if (target.kind === 'arithmetic-for') {
          if (!['expand', 'evaluate', 'admit', 'body'].includes(String(target.phase))) return invalid();
        } else if (target.kind !== "for" && target.kind !== "select" && target.kind !== "while" && target.kind !== "until" ||
          target.phase !== "body" && target.phase !== "condition" && !(target.kind === 'for' && target.phase === 'assign' && target.debugged === true && frame.interrupt === 'handler')) return invalid();
        if (value.frames.slice(frame.target + 1, index).some(entry => entry.kind === "call" || frame.action === "return" && entry.kind === "source" && ['start', 'input', 'parse', 'body'].includes(String(entry.phase)))) return invalid();
      }
      continue;
    }
    if (frame.kind === 'coproc-cleanup') {
      const job = (value.jobs as Snapshot['jobs']).find(job => job.id === frame.child);
      if (!job?.coprocess?.ready || job.status === null || job.script !== frame.script || job.list !== frame.list || job.command !== frame.command ||
        !['fds', 'array', 'pid', 'finish'].includes(String(frame.phase)) || value.frames.slice(0, index).some(entry => entry.kind === 'coproc-cleanup' && entry.child === frame.child)) return invalid();
      continue;
    }
    if (frame.kind === 'background-start' || frame.kind === 'background') {
      if (frame.kind === 'background' && frame.substitution !== undefined) {
        if (!record(frame.substitution) || !integer(frame.command) || parent?.script !== frame.script || parent.list !== frame.list || parent.command !== frame.command ||
          !['word', 'parameter', 'arithmetic', 'arithmetic-subscript'].includes(String(parent.kind)) || frame.foreground !== undefined) return invalid();
        const command = parent.reference === undefined ? script.lists[frame.list]?.commands[frame.command] : program[Number(parent.reference)]?.lists[0]?.commands[0];
        const part = command && wordAt(command, Number(parent.word), parent.redirect === true, parent.kind === 'word' ? [] : parent.path as number[], parent.element as number | undefined, parent.variant as number | undefined)?.parts[Number(parent.part)];
        if (part?.kind !== 'process' || frame.substitution.body !== part.script || frame.substitution.mode !== part.mode ||
          typeof frame.substitution.pipe !== 'string' || !Object.hasOwn(root.pipes as object, frame.substitution.pipe)) return invalid();
      } else if (frame.kind === 'background' && frame.coprocess !== undefined) {
        if (frame.coprocess !== true || frame.foreground !== undefined || !integer(frame.command) || script.lists[frame.list]?.commands[frame.command]?.kind !== 'coproc' ||
          parent?.script !== frame.script || parent.list !== frame.list || !(parent.kind === 'and-or' && parent.command === frame.command + 1 || parent.kind === 'redirect' && parent.command === frame.command)) return invalid();
      } else if (frame.kind === 'background' && frame.foreground !== undefined) {
        if (frame.foreground !== true || !integer(frame.command) || !['simple', 'subshell', 'pipeline'].includes(String(script.lists[frame.list]?.commands[frame.command]?.kind)) ||
          parent?.script !== frame.script || parent.list !== frame.list ||
          !(parent.kind === 'and-or' && parent.command === frame.command + 1 || parent.kind === 'redirect' && parent.command === frame.command && parent.phase === 'body')) return invalid();
      } else if (!script.lists[frame.list]?.background || frame.command !== 0 || parent?.kind !== 'script' || parent.script !== frame.script || parent.list !== frame.list + 1) return invalid();
      if (frame.kind === 'background' && (!(frame.group === '0' || jobId(frame.group)) || !['body', 'leave', 'close'].includes(String(frame.phase)) || !environment(frame.saved) || !locals(frame.locals) || index > scope)) return invalid();
      continue;
    }
    if (frame.kind === "script") {
      if (frame.warning !== undefined) {
        const warning = frame.warning;
        if (!record(warning) || !script.warnings || !integer(warning.index) || warning.index > script.warnings.length ||
          typeof warning.announced !== 'boolean' || warning.announced && warning.index === script.warnings.length ||
          frame.list > 0 && warning.index !== script.warnings.length || Object.keys(warning).some(key => key !== 'index' && key !== 'announced')) return invalid();
      } else if (frame.list > 0 && script.warnings?.length) return invalid();
      if (frame.list > script.lists.length + Number(script.error !== undefined)) return invalid();
      if (frame.translating !== undefined) {
        const selected = frame.script === 0 ? root.rootTranslation : (root.sources as Snapshot['sources']).find(unit => unit.script === frame.script)?.translation;
        if (!script.translation || frame.list !== 0 || !integer(frame.translating) || !translation(selected) ||
          frame.translating >= Math.max(1, cataloguePaths(selected, () => {}).length) * 2) return invalid();
        if (frame.catalogue !== undefined || frame.opening !== undefined) {
          if (index < scope || frame.translating % 2 !== 0 || !script.translation.message.length || frame.translating / 2 >= cataloguePaths(selected, () => {}).length || frame.catalogue !== undefined && frame.opening !== undefined) return invalid();
          if (frame.opening !== undefined) checkCatalogueOpening(frame.opening, cataloguePaths(selected, () => {})[frame.translating / 2]!, Number(task.umask));
          else checkCatalogue(frame.catalogue);
        }
      } else if (frame.catalogue !== undefined || frame.opening !== undefined) return invalid();
      if (frame.compoundKind !== undefined && (!['indexed', 'associative'].includes(String(frame.compoundKind)) || frame.list !== 0 || frame.warning !== undefined || frame.reading !== undefined ||
        parent?.kind !== 'declaration' && parent?.kind !== 'export' || parent.phase !== 'compound' || parent.compound !== (frame.origin ?? frame.script) || parent.arrayKind !== null && frame.compoundKind !== (parent.kind === 'export' && parent.indexedSet ? 'indexed' : parent.arrayKind))) return invalid();
      const owner = frame.origin ?? frame.script;
      if (!integer(owner)) return invalid();
      if (frame.origin !== undefined) {
        if (!integer(frame.origin) || frame.origin === frame.script) return invalid();
        const original = units.get(frame.origin), current = units.get(frame.script);
        const begin = original?.backtick === undefined ? 0 : program[original.backtick]!.backtick!.offsets[0];
        let translatedFrom: number | undefined = frame.script;
        while (translatedFrom !== undefined && translatedFrom !== frame.origin) translatedFrom = (root.sources as Snapshot['sources']).find(unit => unit.script === translatedFrom)?.translatedFrom;
        if (!original || original.offset !== begin || !current || current.offset === begin && translatedFrom !== frame.origin || current.reference || current.backtick !== original.backtick || !equalValues(original.source, current.source)) return invalid();
      }
      const unit = units.get(frame.script);
      const end = unit?.backtick === undefined ? unit?.source.length : program[unit.backtick]!.backtick!.offsets.at(-1);
      if (frame.reading !== undefined && (frame.reading !== true || frame.list !== script.lists.length || script.next === undefined || end === undefined || script.next >= end)) return invalid();
      if (frame.compoundKind !== undefined) {
        if (!integer(parent?.compound) || !program[parent.compound]!.translation) return invalid();
      } else if (index === 0) {
        if (owner !== 0) return invalid();
      } else {
        if (!parent || !["group", "time", "for", "select", "arithmetic-for", "if", "case", "while", "until", "call", "eval", "source", "trap", "substitution", "subshell", "subshell-body", "pipeline", "pipeline-join", "background"].includes(String(parent.kind))) return invalid();
        const command = program[parent.script as number]!.lists[parent.list as number]!.commands[parent.command as number]!;
        if (parent.kind === 'background') {
          if (parent.phase !== 'body' || (parent.coprocess ? command.kind !== 'coproc' || command.body !== owner : !record(parent.substitution) || (program[Number(parent.substitution.body)]?.backtick ? units.get(owner)?.backtick !== parent.substitution.body : parent.substitution.body !== owner))) return invalid();
        } else if (parent.kind === "call" || parent.kind === "eval" || parent.kind === "source" || parent.kind === "trap" || parent.kind === "substitution") {
          if (parent.phase !== "body" || parent.body !== owner) return invalid();
        } else if (parent.kind === 'pipeline-join' && command.kind === 'pipeline') {
          if (parent.phase !== 'body' || !record(parent.last) || parent.last.phase !== 'body' || command.stages.at(-1) !== frame.script) return invalid();
        } else if (parent.kind === "pipeline" && command.kind === "pipeline") {
          if (parent.phase !== "body" || command.stages[parent.index as number] !== frame.script) return invalid();
        } else if (parent.kind === "case" && command.kind === "case") {
          if (parent.phase !== "body" || command.clauses[parent.clause as number]?.body !== frame.script) return invalid();
        } else if (parent.kind === "if" && command.kind === "if") {
          const branch = command.branches[parent.branch as number];
          const expected = parent.phase === "condition" ? branch?.condition
            : parent.phase === "body" ? branch?.body ?? command.otherwise : undefined;
          if (expected !== frame.script) return invalid();
        } else if ((parent.kind === "while" || parent.kind === "until") && (command.kind === "while" || command.kind === "until")) {
          const expected = parent.phase === "condition" ? command.condition : parent.phase === "body" ? command.body : undefined;
          if (expected !== frame.script) return invalid();
        } else if (parent.kind !== "group" && parent.kind !== "time" && parent.kind !== "for" && parent.kind !== "select" && parent.kind !== "arithmetic-for" && parent.kind !== "subshell" && parent.kind !== "subshell-body" || parent.phase !== "body" ||
          command.kind === "simple" || command.kind === 'conditional' || command.kind === 'arithmetic-command' || command.kind === "if" || command.kind === "case" || command.kind === "pipeline" || command.body !== frame.script) return invalid();
      }
    } else {
      const list = script.lists[frame.list];
      if (!list || !integer(frame.command) || !parent || parent.script !== frame.script) return invalid();
      if (frame.kind === "and-or") {
        if (frame.command === 0 ? frame.errorTrapped !== undefined : typeof frame.errorTrapped !== 'boolean') return invalid();
        const command = list.commands[frame.command - 1];
        if (frame.deferredSignals !== undefined && (!Array.isArray(frame.deferredSignals) || !frame.deferredSignals.length ||
          !frame.deferredSignals.every(signal) || new Set(frame.deferredSignals).size !== frame.deferredSignals.length ||
          frame.command === 0 || !command || !command.redirects.length && !['simple', 'conditional', 'arithmetic-command', 'for', 'select', 'arithmetic-for', 'case'].includes(command.kind))) return invalid();
        if (frame.invertedErrexit !== undefined && (frame.invertedErrexit !== true || frame.command === 0 || !list.commands[frame.command - 1]?.negate || subshellInvertsBody(program, value.frames.slice(0, index) as Snapshot['frames'], Number(frame.script)))) return invalid();
        if (frame.command > list.commands.length || !(parent.kind === 'script' && parent.list === frame.list + 1 ||
          parent.kind === 'background' && parent.list === frame.list && parent.phase === 'body')) return invalid();
      } else {
        if (frame.command >= list.commands.length || parent.list !== frame.list ||
          !(parent.kind === "select" && parent.phase === "input" && frame.kind === "read" && parent.command === frame.command ||
            frame.kind === 'subshell' && frame.externalRedirection === true && (frame.phase === 'enter' || frame.phase === 'start') && parent.kind === 'simple' && parent.phase === 'dispatch' && parent.command === frame.command ||
            parent.kind === "subshell" && parent.phase === "body" && parent.command === frame.command && frame.kind === "redirect" ||
            parent.kind === "and-or" && parent.command === frame.command + 1 || parent.kind === "background" && parent.foreground === true && parent.command === frame.command && parent.phase === "body" || parent.kind === "redirect" && frame.kind !== "redirect" && parent.command === frame.command && ["targets", "apply", "variable", "body"].includes(String(parent.phase)) ||
            parent.kind === 'directory-stack' && parent.phase === 'change' && parent.command === frame.command && frame.kind === 'directory-change' ||
            parent.kind === 'mapfile' && parent.phase === 'callback-body' && parent.command === frame.command && frame.kind === 'eval' && frame.callback === true)) return invalid();
        const command = list.commands[frame.command]!;
        if (frame.kind === 'simple' || frame.kind === 'declaration') {
          if (command.kind !== 'simple' || !values(frame.args)) return invalid();
          const firstArgument = command.words.findIndex(word => word.assignment === null);
          const arrayWords = command.words.map((word, index) => word.array && !word.array.compound && firstArgument >= 0 && index > firstArgument &&
            (frame.kind !== 'simple' || frame.phase !== 'arguments' || index < Number(frame.word)) ? index : -1).filter(index => index >= 0);
          const emptyArrays = frame.emptyArrays ?? [];
          if (!Array.isArray(emptyArrays) || emptyArrays.some((word, index) => !integer(word) || !arrayWords.includes(word) || index > 0 && word <= emptyArrays[index - 1])) return invalid();
          if (arrayWords.length || frame.arrays !== undefined) {
            if (!Array.isArray(frame.arrays)) return invalid();
            let cursor = 0;
            for (const word of arrayWords) {
              const begin = cursor;
              while (record(frame.arrays[cursor]) && frame.arrays[cursor].word === word) cursor++;
              const count = cursor - begin;
              const expanded = frame.arrays[begin]?.expanded;
              // An explicit empty result distinguishes nullglob from missing metadata.
              if (emptyArrays.includes(word) ? count !== 0 : expanded ? expanded !== true || count === 0 : count !== 1) return invalid();
              if (frame.arrays.slice(begin, cursor).some(entry => entry.expanded !== expanded)) return invalid();
            }
            if (cursor !== frame.arrays.length) return invalid();
            let prior = 0;
            for (let index = 0; index < frame.arrays.length; index++) {
              const entry = frame.arrays[index];
              if (!record(entry) || !integer(entry.argument) || entry.argument <= prior || !integer(entry.word) || !shellValue(frame.args[entry.argument])) return invalid();
              const assignment = command.words[entry.word]!.assignment!, append = assignment.endsWith('+');
              const name = append ? assignment.slice(0, -1) : assignment;
              if (entry.expanded) {
                const parsed = expandedElement(frame.args[entry.argument]!, name);
                if (parsed ? !shellValue(entry.key) || !shellValue(entry.value) || entry.append !== parsed.append ||
                  !equalValues(entry.key, parsed.key) || !equalValues(entry.value, parsed.value)
                  : entry.key !== null || entry.value !== null || entry.append !== undefined) return invalid();
              } else if (entry.append !== undefined || !shellValue(entry.key) || !shellValue(entry.value) || !equalValues(frame.args[entry.argument]!,
                joinValues([name, '[', entry.key, append ? ']+=' : ']=', entry.value]))) return invalid();
              prior = entry.argument;
            }
          }
        }

        if (frame.kind === "redirect") {
          if (!command.redirects.length || !["targets", "apply", "variable", "body", "leave", "close", "release"].includes(String(frame.phase)) ||
            !integer(frame.index) || frame.index > command.redirects.length || frame.target !== null && !shellValue(frame.target) ||
            !strings(frame.resources) || typeof frame.admitted !== "boolean" || !frame.admitted && (frame.index !== 0 || frame.resources.length !== 0) ||
            !Array.isArray(frame.undo) || frame.undo.length > 2 * (frame.index + Number(frame.phase === 'variable' || frame.target !== null && ['body', 'leave', 'close', 'release'].includes(String(frame.phase)))) || !frame.undo.every(entry => record(entry) && integer(entry.fd) && typeof entry.closeOnExec === 'boolean' && (!entry.closeOnExec || entry.fd > 2) && typeof entry.execRestore === 'boolean' && (!entry.execRestore || entry.closeOnExec && entry.fd >= 10) &&
              (entry.backup === null || integer(entry.backup) && entry.backup >= 10 && entry.backup !== entry.fd)) ||
            (frame.phase === "apply" || frame.phase === "variable") && (frame.index === command.redirects.length || !shellValue(frame.target)) ||
            !fds(frame.saved) || !descriptorFlags(frame.savedCloseOnExec, frame.saved) || frame.phase === "release" && frame.resources.length === 0) return invalid();
          if (frame.descriptorResolution !== undefined) {
            const resolution = typeof frame.descriptorResolution === 'string' ? (root.descriptorResolutions as Record<string, unknown>)[frame.descriptorResolution] : undefined;
            const redirect = command.redirects[Number(frame.index)];
            if (index < scope || frame.phase !== 'apply' || !frame.admitted || frame.opening !== undefined ||
              typeof frame.descriptorResolution !== 'string' || !record(resolution) || descriptorResolutionOwners.has(frame.descriptorResolution) ||
              !redirect || !['<', '>', '>>', '<>', '>&'].includes(redirect.operator) ||
              !equalValues(resolution.path as Value, indexValue(frame.target as Value, '/') === 0 ? frame.target as Value : joinValues([String(task.cwd), '/', frame.target as Value])) ||
              resolution.exclusive !== (['>', '>&'].includes(redirect.operator) && task.noclobber === true && redirect.operatorSpelling !== '>|')) return invalid();
            descriptorResolutionOwners.add(frame.descriptorResolution);
          }
          if (frame.opening !== undefined) {
            const pending = frame.opening, opening = record(pending) && typeof pending.id === 'string' ? (root.openings as Record<string, unknown>)[pending.id] : undefined;
            const redirect = command.redirects[Number(frame.index)];
            if (index < scope || frame.phase !== 'apply' || !frame.admitted || !record(pending) || typeof pending.id !== 'string' || !record(opening) || openingOwners.has(pending.id) ||
              Object.keys(pending).some(key => !['id', 'fd', 'occupied'].includes(key)) || !integer(pending.fd) || pending.fd > 2147483647 ||
              pending.occupied !== undefined && (!integer(pending.occupied) || pending.occupied > 2147483647) ||
              !redirect || !['<', '>', '>>', '<>', '>&'].includes(redirect.operator) ||
              opening.mode !== (redirect.operator === '<' ? 'r' : redirect.operator === '>>' ? 'a' : redirect.operator === '<>' ? 'rw' : 'w') ||
              !equalValues(opening.path as Value, indexValue(frame.target as Value, '/') === 0 ? frame.target as Value : joinValues([String(task.cwd), '/', frame.target as Value])) ||
              opening.exclusive !== (opening.mode === 'w' && task.noclobber === true && redirect.operatorSpelling !== '>|') ||
              (redirect.variable === undefined ? pending.fd !== redirect.fd : pending.fd < 10) ||
              opening.permissions !== (0o666 & ~Number(task.umask)) ||
              (opening.phase === 'done' && opening.error === null) !== (frame.resources as string[]).includes(pending.id)) return invalid();
            openingOwners.add(pending.id);
          }
          if (frame.selected !== undefined && (!integer(frame.selected) || !command.redirects[frame.index]?.variable || !['apply', 'variable'].includes(String(frame.phase))) ||
            frame.phase === 'variable' && (!integer(frame.selected) || frame.selected < 10)) return invalid();
          if (frame.close !== undefined && (id === '0' || index !== Number(task.scope) + (task.kind === 'background' ? 2 : 3) + Number(parent.kind === 'subshell') || frame.phase !== 'targets' || typeof frame.close !== 'string' ||
            !strings(task.endpoints) || !task.endpoints.includes(frame.close) || Object.values(task.fds as object).includes(frame.close))) return invalid();
          for (const id of frame.resources) {
            const description = descriptions[id];
            if (!record(description) || description.kind !== "file" && description.kind !== "document" || owned.has(id) || Object.values(frame.saved as object).includes(id)) return invalid();
            owned.add(id);
          }
        } else if (frame.kind === 'printf') {
          if (command.kind !== 'simple' || !['format', 'assign', 'write', 'finish'].includes(String(frame.phase)) || frame.prefix !== true ||
            !values(frame.args) || frame.args.length === 0 || !variables(frame.assignments) || !record(frame.env) ||
            Object.entries(frame.env).some(([name, value]) => !['LC_ALL', 'LC_CTYPE', 'LC_NUMERIC', 'LC_TIME', 'LANG', 'TZ'].includes(name) || !shellValue(value)) ||
            !record(frame.limits) || !integer(frame.limits.maxWidth) || frame.limits.maxWidth > 1_000_000 || !integer(frame.limits.maxPrecision) || frame.limits.maxPrecision > 1000 ||
            !record(frame.cursor) || !integer(frame.cursor.offset) || !integer(frame.cursor.argument) || frame.cursor.argument < 1 ||
            !integer(frame.cursor.passStart) || frame.cursor.passStart < 1 || frame.cursor.passStart > frame.cursor.argument ||
            !integer(frame.cursor.count) || frame.cursor.count > Number(root.outputBytes) || frame.cursor.exitCode !== 0 && frame.cursor.exitCode !== 1 || typeof frame.cursor.stopped !== 'boolean' ||
            frame.destination !== null && (!shellValue(frame.destination) || !identifier(frame.destination) && !references.has(JSON.stringify(joinValues([frame.destination, '='])))) ||
            !bytes(frame.output) || !integer(frame.bytes) || frame.bytes > Number(root.outputBytes) || frame.bytes > Number(root.limits && (root.limits as Record<string, unknown>).maxReadBytes) || frame.output.length > frame.bytes ||
            typeof frame.terminated !== 'boolean' || frame.output.includes(0) || !frame.terminated && frame.output.length !== frame.bytes ||
            frame.destination === null && (frame.bytes !== 0 || frame.terminated) || !integer(frame.status) || frame.status > 1) return invalid();
          const format = frame.args[frame.args[0] === '--' ? 1 : 0];
          if (format === undefined || frame.cursor.offset > format.length || frame.cursor.passStart > Math.max(1, frame.args.length) || frame.cursor.argument > Math.max(frame.args.length, frame.cursor.passStart) + 3 * format.length ||
            frame.args[0] !== '--' && indexValue(format, '-') === 0 && format !== '-') return invalid();
          if (frame.target !== null && (!record(frame.target) || !shellValue(frame.target.name) || !shellValue(frame.target.value) || typeof frame.target.count !== 'boolean' ||
            (frame.target.count ? frame.target.value !== String(frame.cursor.count) || !shellValue(frame.args[frame.cursor.argument - 1 + Number(frame.args[0] === '--')]) || !equalValues(frame.target.name, frame.args[frame.cursor.argument - 1 + Number(frame.args[0] === '--')]!) : frame.destination === null || !equalValues(frame.target.name, frame.destination) ||
              !equalValues(frame.target.value, valueFromBytes(Uint8Array.from(frame.output)))))) return invalid();
          if ((frame.phase === 'assign' || frame.phase === 'write') && frame.target === null || frame.phase === 'format' && frame.target !== null ||
            frame.phase === 'write' && (!record(frame.binding) || !frame.binding.ready) || frame.integer !== undefined && frame.phase !== 'write' ||
            frame.binding !== undefined && !['assign', 'write', 'finish'].includes(String(frame.phase))) return invalid();
        } else if (frame.kind === 'unset') {
          if (command.kind !== 'simple' || !['subscript', 'evaluate', 'remove', 'error', 'finish'].includes(String(frame.phase)) || !values(frame.args) ||
            !integer(frame.index) || frame.index > frame.args.length || frame.mode !== null && frame.mode !== 'v' && frame.mode !== 'f' && frame.mode !== 'n' || typeof frame.options !== 'boolean' ||
            !variables(frame.assignments) || !integer(frame.status) || frame.status > 255 || !shellValue(frame.expression)) return invalid();
          if (frame.target !== undefined && (!shellValue(frame.target) || frame.mode === 'n' || frame.mode === 'f')) return invalid();
          if (frame.phase === 'finish') {
            if (frame.index !== frame.args.length || frame.reference !== null || frame.name !== null || frame.key !== null || frame.expression !== '' || frame.evaluation !== null) return invalid();
          } else {
            if (frame.index === frame.args.length || !integer(frame.reference) || typeof frame.name !== 'string' || !storedName(frame.name) ||
              !references.get(JSON.stringify(joinValues([(frame.target ?? frame.args[frame.index]) as Value, '='])))?.has(frame.reference)) return invalid();
            const reference = program[frame.reference], parsed = reference?.lists[0]?.commands[0], word = parsed?.kind === 'simple' ? parsed.words[0] : undefined;
            if (reference?.lists.length !== 1 || reference.lists[0]!.commands.length !== 1 || parsed?.kind !== 'simple' || parsed.redirects.length || parsed.words.length !== 1 ||
              (identifier(frame.name) && word?.assignment !== frame.name) || !word?.array || word.array.compound || word.array.elements.length !== 1 || word.array.elements[0]!.subscript === null ||
              !equalValues(word.array.label, (frame.target ?? frame.args[frame.index]) as Value)) return invalid();
            const parts = word.array.words[word.array.elements[0]!.value]!.parts;
            if (parts.length !== 1 || parts[0]?.kind !== 'text' || parts[0].value !== '') return invalid();
            if (frame.phase === 'remove' ? !shellValue(frame.key) : frame.key !== null) return invalid();
            if (frame.phase === 'subscript' ? frame.evaluation !== null || frame.expression !== '' : frame.evaluation === null ? frame.phase !== 'remove' : false) return invalid();
            if (frame.evaluation !== null) checkArithmetic(frame.evaluation, frame.expression, frame.phase === 'remove' ? 'finish' : String(frame.phase), value.limits.maxArithmeticSteps, value.limits.maxArithmeticDepth, value.arithmeticSteps);
          }
        } else if (frame.kind === 'kill') {
          if (command.kind !== 'simple' || !values(frame.args) || frame.args[0] !== 'kill' || !['select', 'deliver', 'finish'].includes(String(frame.phase)) ||
            !integer(frame.index) || !strings(frame.selected) || !integer(frame.cursor) || frame.status !== 0 && frame.status !== 1 ||
            frame.selected.some(id => id !== '0' && !jobId(id)) || new Set(frame.selected).size !== frame.selected.length) return invalid();
          const options = killOptions(frame.args);
          if ('error' in options || options.start === frame.args.length || frame.index < options.start || frame.index > frame.args.length ||
            (frame.phase === 'finish') !== (frame.index === frame.args.length) ||
            (frame.phase === 'deliver' ? options.list || !frame.selected.length || frame.cursor >= frame.selected.length : frame.selected.length !== 0 || frame.cursor !== 0)) return invalid();
          if (frame.phase === 'deliver') {
            const operand = frame.args[frame.index]!, pid = killNumber(operand);
            if (pid === null ? indexValue(operand, '%') !== 0 : pid > 0 && (frame.selected.length !== 1 || frame.selected[0] !== String(pid))) return invalid();
          }
        } else if (frame.kind === 'signal-list') {
          if (command.kind !== 'simple' || !values(frame.args) || frame.args[0] !== 'trap' && frame.args[0] !== 'kill' || !['write', 'finish'].includes(String(frame.phase)) ||
            !integer(frame.index) || frame.index > signalNames.length || !integer(frame.status) || frame.status > 1 ||
            frame.phase === 'write' && (frame.index === signalNames.length || frame.status !== 0) ||
            frame.phase === 'finish' && (frame.index === 0 || frame.status === 0 && frame.index !== signalNames.length)) return invalid();
          if (frame.args[0] === 'trap') { if (!('list' in trapOptions(frame.args))) return invalid(); }
          else { const options = killOptions(frame.args); if ('error' in options || !options.list || options.start !== frame.args.length) return invalid(); }
        } else if (frame.kind === 'trap-command') {
          if (command.kind !== 'simple' || !values(frame.args) || frame.args[0] !== 'trap' || !['apply', 'finish'].includes(String(frame.phase)) ||
            !integer(frame.index) || frame.action !== null && !shellValue(frame.action) || !integer(frame.status) || frame.status > 1) return invalid();
          let options: ReturnType<typeof trapOptions>;
          try { options = trapOptions(frame.args); } catch { return invalid(); }
          if ('list' in options || 'error' in options || (options.action === null ? frame.action !== null : frame.action === null || !equalValues(options.action, frame.action as Value))) return invalid();
          if (frame.names === null) {
            if (options.start === frame.args.length || frame.index < options.start || frame.index > frame.args.length || (frame.phase === 'finish') !== (frame.index === frame.args.length)) return invalid();
          } else {
            const names = frame.names;
            if (options.action !== null || options.start !== frame.args.length || !strings(names) || !names.length || frame.index > names.length ||
              (frame.phase === 'finish') !== (frame.index === names.length)) return invalid();
            let previous = -1;
            for (const name of names) {
              if (name !== 'DEBUG' && name !== 'RETURN' && name !== 'ERR' && name !== 'EXIT' && !signal(name)) return invalid();
              const number = name === 'EXIT' ? 0 : name === 'DEBUG' ? 65 : name === 'ERR' ? 66 : name === 'RETURN' ? 67 : signalNumbers[name as Signal];
              if (number <= previous) return invalid(); previous = number;
            }
          }
        } else if (frame.kind === 'set') {
          if (command.kind !== 'simple' || !values(frame.args) || frame.args[0] !== 'set' || !['apply', 'finish'].includes(String(frame.phase)) ||
            !integer(frame.index) || !Array.isArray(frame.actions) || !integer(frame.status) || frame.status > 2) return invalid();
          let actions;
          try { actions = parseSet(frame.args, () => {}); } catch { return invalid(); }
          if ('error' in actions || !actions.length || actions.length !== frame.actions.length || frame.index > actions.length ||
            frame.phase === 'apply' && (frame.index === actions.length || frame.status === 2) ||
            frame.phase === 'finish' && (frame.index === 0 || frame.status !== 2 && frame.index !== actions.length)) return invalid();
          for (let index = 0; index < actions.length; index++) {
            const expected = actions[index]!, saved = frame.actions[index];
            if (!record(saved) || saved.kind !== expected.kind) return invalid();
            if (expected.kind === 'status') continue;
            if (expected.kind === 'option' ? !shellValue(saved.name) || !equalValues(expected.name, saved.name) || saved.enabled !== expected.enabled
              : expected.kind === 'listing' ? saved.name !== expected.name || saved.reusable !== expected.reusable
              : !values(saved.values) || saved.values.length !== expected.values.length || !expected.values.every((value, index) => equalValues(value, (saved.values as Value[])[index]!))) return invalid();
          }
          const failed = actions.findIndex(action => action.kind === 'option' && !setOptionNames.some(name => name === action.name));
          if (frame.status === 2 ? failed < 0 || frame.index !== failed + 1 || frame.phase !== 'finish' : failed >= 0 && frame.index > failed) return invalid();
          if (frame.status === 1 && actions[frame.index - 1]?.kind !== 'listing') return invalid();
        } else if (frame.kind === 'alias') {
          if (command.kind !== 'simple' || !values(frame.args) || frame.args[0] !== 'alias' && frame.args[0] !== 'unalias' || !['list', 'apply', 'finish'].includes(String(frame.phase)) ||
            !integer(frame.index) || !record(frame.options) || !integer(frame.status) || frame.status > 1 || !aliases(frame.rows)) return invalid();
          const options = parseAlias(frame.args, () => {}), saved = frame.options;
          if ('error' in options || saved.index !== options.index || saved.print !== options.print || saved.all !== options.all) return invalid();
          const rows = frame.rows as { name: Value; value: Value }[];
          if (rows.length && (frame.args[0] !== 'alias' || !options.print && options.index !== frame.args.length)) return invalid();
          let previous: Uint8Array | undefined;
          for (const row of rows) {
            const bytes = valueBytes(row.name);
            if (previous) {
              let difference = previous.length - bytes.length;
              for (let index = 0; index < Math.min(previous.length, bytes.length); index++) if (previous[index] !== bytes[index]) { difference = previous[index]! - bytes[index]!; break; }
              if (difference >= 0) return invalid();
            }
            previous = bytes;
          }
          if (frame.phase === 'list' ? frame.index >= rows.length : options.all ? frame.index !== options.index : frame.index < options.index || frame.index > frame.args.length ||
            (frame.phase === 'finish') !== (frame.index === frame.args.length)) return invalid();
        } else if (frame.kind === 'enable') {
          if (command.kind !== 'simple' || !values(frame.args) || frame.args[0] !== 'enable' || !['apply', 'finish'].includes(String(frame.phase)) ||
            !integer(frame.index) || !record(frame.options) || !integer(frame.status) || frame.status > 1) return invalid();
          const options = parseEnable(frame.args, () => {}), saved = frame.options;
          if ('error' in options || saved.index !== options.index || saved.disable !== options.disable || saved.all !== options.all || saved.print !== options.print || saved.special !== options.special) return invalid();
          if (frame.names === null) {
            if (options.print || options.index === frame.args.length || frame.index < options.index || frame.index > frame.args.length ||
              (frame.phase === 'finish') !== (frame.index === frame.args.length)) return invalid();
          } else {
            if (!options.print && options.index !== frame.args.length || !Array.isArray(frame.names) || frame.names.length === 0 || frame.index > frame.names.length ||
              (frame.phase === 'finish') !== (frame.index === frame.names.length)) return invalid();
            let previous = '';
            for (const row of frame.names) {
              if (!record(row) || typeof row.name !== 'string' || row.name <= previous || !(builtinNames.has(row.name) || hostedBuiltinNames.has(row.name)) ||
                typeof row.disabled !== 'boolean' || options.special && !specialBuiltinNames.has(row.name) || !options.all && row.disabled !== options.disable) return invalid();
              previous = row.name;
            }
          }
        } else if (frame.kind === 'shopt') {
          if (command.kind !== 'simple' || !values(frame.args) || frame.args[0] !== 'shopt' || !['apply', 'finish'].includes(String(frame.phase)) ||
            !integer(frame.index) || !record(frame.options) || !integer(frame.status) || frame.status > 1) return invalid();
          const options = parseShopt(frame.args, () => {}), saved = frame.options;
          if ('error' in options || !options.names.length || !values(saved.names) || saved.names.length !== options.names.length ||
            !options.names.every((name, index) => equalValues(name, (saved.names as Value[])[index]!)) ||
            saved.named !== options.named || saved.change !== options.change || saved.quiet !== options.quiet || saved.reusable !== options.reusable || saved.setOptions !== options.setOptions ||
            frame.index > options.names.length || (frame.phase === 'finish') !== (frame.index === options.names.length)) return invalid();
        } else if (frame.kind === 'export') {
          if (command.kind !== 'simple' || !values(frame.args) || frame.args[0] !== 'export' || !['apply', 'compound', 'compound-error', 'listing', 'finish'].includes(String(frame.phase)) ||
            !integer(frame.index) || typeof frame.remove !== 'boolean' || typeof frame.functions !== 'boolean' || !variables(frame.assignments) || !integer(frame.status) || frame.status > 1) return invalid();
          if (frame.binding !== undefined && (!['apply', 'compound', 'compound-error'].includes(String(frame.phase)) || frame.names !== null || frame.functions ||
            record(frame.binding) && frame.binding.reference !== null && (frame.args[frame.index] === undefined || indexValue(frame.args[frame.index]!, '=') < 0))) return invalid();
          let start = 1, remove = false, functions = false, indexedSet = false;
          let arrayKind: 'indexed' | 'associative' | null = null;
          for (; start < frame.args.length; start++) {
            const argument = frame.args[start]!;
            if (argument === '--') { start++; break; }
            if (indexValue(argument, '-') !== 0 || argument === '-') break;
            if (typeof argument !== 'string' || ![...argument.slice(1)].every(option => option === 'n' || option === 'p' || option === 'f' || option === 'a' || option === 'A')) return invalid();
            if (argument.includes('n')) remove = true;
            if (argument.includes('f')) functions = true;
            if (argument.includes('a')) { indexedSet = true; arrayKind ??= 'indexed'; }
            if (argument.includes('A')) arrayKind = 'associative';
          }
          if (frame.remove !== remove || frame.functions !== functions || frame.arrayKind !== arrayKind || frame.indexedSet !== (indexedSet ? true : undefined)) return invalid();
          if (frame.names === null) {
            if (start === frame.args.length || frame.index < start || frame.index > frame.args.length || frame.phase === 'listing' ||
              (frame.phase === 'finish') !== (frame.index === frame.args.length)) return invalid();
          } else {
            const names = frame.names;
            if (start !== frame.args.length || !values(names) || !names.length || frame.index > names.length || frame.phase === 'apply' ||
              (frame.phase === 'finish') !== (frame.index === names.length) ||
              !names.every((name, offset) => (functions ? name.length > 0 : identifier(name)) && (offset === 0 || compareValues(name, names[offset - 1]!) > 0))) return invalid();
          }
        } else if (frame.kind === 'declaration') {
          if (command.kind !== 'simple' || !values(frame.args) || !['local', 'declare', 'typeset', 'readonly', 'set'].includes(String(frame.args[0])) || frame.args[0] === 'set' && frame.args.length !== 1 ||
            !['apply', 'function', 'array', 'compound', 'compound-error', 'error', 'listing', 'finish'].includes(String(frame.phase)) || !integer(frame.index) ||
            (frame.names === null ? frame.index < 1 || frame.index > frame.args.length || (frame.phase === 'finish') !== (frame.index === frame.args.length)
              : !listings(frame.names) || frame.index > frame.names.length || !frame.listing || frame.options ||
                !['listing', 'finish'].includes(String(frame.phase)) || (frame.phase === 'finish') !== (frame.index === frame.names.length)) || !integer(frame.word) ||
            frame.arrayKind !== null && frame.arrayKind !== 'indexed' && frame.arrayKind !== 'associative' || typeof frame.local !== 'boolean' || typeof frame.global !== 'boolean' || typeof frame.inherit !== 'boolean' || frame.global && frame.local ||
            typeof frame.options !== 'boolean' || typeof frame.listing !== 'boolean' || frame.phase === 'listing' && frame.names === null || !variables(frame.assignments) || !variables(frame.pending) || !integer(frame.status) || frame.status > 255) return invalid();
          if (frame.listing !== (frame.names !== null) || frame.options) return invalid();
          if (frame.visible !== undefined) {
            const selected = frame.visible, argument = frame.args[frame.index];
            if (!record(selected) || frame.phase !== 'apply' || !frame.global || frame.local || frame.names !== null || argument === undefined ||
              typeof selected.name !== 'string' || !identifier(selected.name)) return invalid();
            const equals = indexValue(argument, '='), append = equals > 0 && sliceValue(argument, equals - 1, equals) === '+';
            if (equals <= 0 || (append ? !shellValue(selected.base) : selected.base !== null) ||
              selected.local !== undefined && (!integer(selected.local) || selected.local >= index || !record(value.frames[selected.local]?.locals) || !Object.hasOwn(value.frames[selected.local]!.locals as object, selected.name))) return invalid();
          }
          let indexedSet = false, indexedUnset = false, associativeUnset = false, global = false, inherit = false, caseSet = 0, caseUnset = 0, traceSet = false, traceUnset = false, exportSet = false, exportUnset = false, integerSet = false, integerUnset = false, readonlySet = frame.args[0] === 'readonly', readonlyUnset = false, namerefSet = false, namerefUnset = false, functionUnset = false, print = false;
          let functionMode: 'body' | 'names' | null = null, arrayKind: 'indexed' | 'associative' | null = null;
          const declarationName = frame.args[0];
          let start = 1;
          for (; start < frame.args.length; start++) {
            const argument = frame.args[start]!;
            if (argument === '--') { start++; break; }
            if (typeof argument !== 'string' || !argument.startsWith('-') && (frame.args[0] === 'readonly' || !argument.startsWith('+')) || argument === '-' || argument === '+') break;
            if (![...argument.slice(1)].every(option => (declarationName === 'readonly' ? 'aAfpn' : argument[0] === '-' ? 'aApgxfFirnItluc' : 'aApgxifFrnItluc').includes(option))) return invalid();
            for (const option of argument.slice(1)) {
              if (option === 'a') { if (argument[0] === '+') indexedUnset = true; else { indexedSet = true; if (arrayKind !== 'associative') arrayKind = 'indexed'; } }
              if (option === 'A') { if (argument[0] === '+') associativeUnset = true; else arrayKind = 'associative'; }
              if (option === 'p' && frame.args[0] !== 'readonly') print = true;
              if (option === 'g' && argument[0] === '-') global = true;
              if (option === 'x') { if (argument[0] === '-') exportSet = true; else exportUnset = true; }
              if (option === 't') { if (argument[0] === '-') traceSet = true; else traceUnset = true; }
              if (option === 'I') inherit = true;
              if (option === 'l' || option === 'u' || option === 'c') { if (argument[0] === '-') caseSet |= option === 'l' ? 1 : option === 'u' ? 2 : 4; else caseUnset |= option === 'l' ? 1 : option === 'u' ? 2 : 4; }
              if (option === 'i') { if (argument[0] === '-') integerSet = true; else integerUnset = true; }
              if (option === 'n') { if (frame.args[0] === 'readonly') readonlyUnset = true; else if (argument[0] === '-') namerefSet = true; else namerefUnset = true; }
              if (option === 'r') { if (argument[0] === '-') readonlySet = true; else readonlyUnset = true; }
              if (option === 'f' || option === 'F') { if (argument[0] === '+') functionUnset = true; else functionMode = option === 'F' || functionMode === 'names' ? 'names' : 'body'; }
            }
          }
          if (frame.caseSet !== caseSet || frame.caseUnset !== caseUnset || frame.traceSet !== traceSet || frame.traceUnset !== traceUnset) return invalid();
          if (functionMode && !print && declarationName !== 'readonly' && start < frame.args.length && (namerefSet || integerSet || arrayKind) &&
            (frame.phase !== 'finish' || frame.status !== 1 || frame.index !== frame.args.length || frame.names !== null)) return invalid();
          if (frame.indexedSet !== (indexedSet ? true : undefined) || frame.indexedUnset !== (indexedUnset ? true : undefined) || frame.associativeUnset !== (associativeUnset ? true : undefined) || frame.functionUnset !== functionUnset || frame.functionMode !== functionMode || frame.arrayKind !== arrayKind ||
            frame.namerefSet !== namerefSet || frame.namerefUnset !== namerefUnset || frame.readonlySet !== readonlySet || frame.readonlyUnset !== readonlyUnset || frame.integerSet !== integerSet || frame.integerUnset !== integerUnset || frame.exportSet !== exportSet || frame.exportUnset !== exportUnset || frame.global !== global || frame.inherit !== inherit || frame.local !== (!global && frame.args[0] !== 'set' && frame.args[0] !== 'readonly' && (frame.args[0] === 'local' || value.frames.slice(0, index).some(entry => entry.kind === 'call')))) return invalid();
          if (frame.names !== null) {
            if (!listings(frame.names)) return invalid();
            const args = frame.args, names = frame.names;
            const outside = frame.args[0] === 'local' && !value.frames.slice(0, index).some(entry => entry.kind === 'call');
            const format = functionMode === 'body' ? print || start === args.length ? 'function-attributes' : 'function' : functionMode === 'names' ? print || start === args.length ? 'function-declaration' : 'function-name' : 'declaration';
            if (outside) { if (names.length || frame.status !== 1) return invalid(); }
            else if (start < args.length) {
              if (names.length !== args.length - start || !names.every((entry, offset) => entry.format === format && equalValues(entry.name, args[start + offset]!))) return invalid();
            } else {
              const bare = !print && !arrayKind && !exportSet && !integerSet && !readonlySet && !namerefSet && !traceSet && !caseSet && !functionMode && frame.args[0] !== 'local';
              let functions = false; let previous: Value = '';
              for (const entry of names) {
                if (entry.format.startsWith('function') ? !entry.name.length : !storedName(variableKey(entry.name)) && (entry.name !== '-' || bare || frame.args[0] !== 'local' && (arrayKind || exportSet || integerSet || integerUnset || readonlySet || namerefSet || traceSet || caseSet))) return invalid();
                if (bare) {
                  if (entry.format === 'function' && !functions) { functions = true; previous = ''; }
                  if (entry.format !== (functions ? 'function' : 'assignment')) return invalid();
                } else if (entry.format !== format) return invalid();
                if (compareValues(entry.name, previous) <= 0) return invalid();
                previous = entry.name;
              }
            }
          } else if (functionMode) {
            if (print || !caseSet && !caseUnset && !traceSet && !traceUnset && !exportSet && !exportUnset && !integerSet && !integerUnset && !readonlySet && !readonlyUnset && !namerefSet && !namerefUnset && !arrayKind && !indexedUnset && !associativeUnset && !functionUnset || start === frame.args.length || frame.index < start || !['function', 'finish'].includes(String(frame.phase))) return invalid();
          } else if (frame.phase === 'function') return invalid();
          const referenced = integer(frame.reference) ? program[frame.reference]?.lists[0]?.commands[0] : undefined;
          const word = frame.reference === undefined ? command.words[frame.word] : referenced?.kind === 'simple' ? referenced.words[0] : undefined;
          const compiled = integer(frame.compound) ? program[frame.compound]?.lists[0]?.commands[0] : undefined;
          const array = word?.array, assignment = (compiled?.kind === 'simple' ? compiled.words[0] : word)?.assignment;
          if (frame.reference !== undefined) {
            const argument = frame.args[frame.index];
            const operand = assignment && argument !== undefined ? expandedElement(argument, assignment) : undefined;
            if (!integer(frame.reference) || frame.args[0] === 'readonly' || !['array', 'error'].includes(String(frame.phase)) || frame.word !== 0 ||
              !operand || !references.get(JSON.stringify(joinValues([assignment!, '[', operand.key, ']='])))?.has(frame.reference) ||
              !array || array.compound || array.elements.length !== 1 || array.elements[0]!.subscript === null ||
              !Array.isArray(frame.arrays) || frame.arrays.some((entry: Record<string, unknown>) => entry.argument === frame.index)) return invalid();
          }
          if ((frame.phase === 'array' || frame.phase === 'error') && (!array || frame.reference === undefined && (!Array.isArray(frame.arrays) || !frame.arrays.some(entry => record(entry) && entry.word === frame.word && entry.argument === frame.index)))) return invalid();
          if (!record(frame.pending) || Object.keys(frame.pending).some(name => frame.phase !== 'array' && frame.phase !== 'compound' || (assignment !== name && assignment !== name + '+'))) return invalid();
        } else if (frame.kind === 'conditional') {
          if (command.kind !== 'conditional' || !['enter', 'expand', 'test', 'reference', 'numeric', 'captures', 'error', 'result'].includes(String(frame.phase)) ||
            !Array.isArray(frame.stack) || frame.stack.length === 0 || frame.stack.length > command.nodes.length ||
            !integer(frame.word) || frame.word >= command.words.length || !values(frame.operands) || !strings(frame.numbers) || frame.numbers.length > 2 ||
            !frame.numbers.every(number) || !integer(frame.status) || frame.status > 2) return invalid();
          for (let index = 0; index < frame.stack.length; index++) {
            const entry: unknown = frame.stack[index];
            if (!record(entry) || !integer(entry.node) || !command.nodes[entry.node] || !['enter', 'left', 'right'].includes(String(entry.phase))) return invalid();
            const node = command.nodes[entry.node]!;
            if (index === 0 && entry.node !== command.root || node.kind === 'test' && (entry.phase !== 'enter' || index !== frame.stack.length - 1) ||
              node.kind === 'not' && entry.phase === 'right') return invalid();
            if (index + 1 < frame.stack.length) {
              const next: unknown = frame.stack[index + 1];
              if (!record(next) || node.kind === 'test' || entry.phase === 'enter' || next.node !== (node.kind === 'not' ? node.operand : entry.phase === 'left' ? node.left : node.right)) return invalid();
            }
          }
          const top = frame.stack.at(-1) as { node: number; phase: string }, node = command.nodes[top.node]!;
          if (frame.predicate !== undefined) {
            const check = typeof frame.predicate === 'string' ? (root.predicateChecks as Record<string, unknown>)[frame.predicate] : undefined;
            if (index < scope || frame.phase !== 'test' || typeof frame.predicate !== 'string' || !record(check) || predicateCheckOwners.has(frame.predicate) ||
              node.kind !== 'test' || check.operator !== node.operator || check.cwd !== task.cwd || JSON.stringify(check.operands) !== JSON.stringify(frame.operands)) return invalid();
            predicateCheckOwners.add(frame.predicate);
          }

          if (frame.binding !== undefined && (node.kind !== 'test' || node.operator !== '-v' || !['reference', 'result'].includes(String(frame.phase)) || !record(frame.binding) || frame.binding.reference === null || frame.phase === 'result' && !frame.binding.ready)) return invalid();
          if (frame.variable !== undefined && (!shellValue(frame.variable) || node.kind !== 'test' || node.operator !== '-v' || !['reference', 'result'].includes(String(frame.phase)))) return invalid();
          if (record(frame.binding) && (!shellValue(frame.variable) || !shellValue(frame.binding.target) || !equalValues(frame.binding.target, frame.operands[0]!))) return invalid();
          if (frame.phase === 'reference' && !record(frame.binding) && !(value.frames[index + 1]?.kind === 'unwind' && value.frames[index + 1]?.interrupt === 'arithmetic' && integer(value.frames[index + 1]?.reference))) return invalid();
          if (frame.regex !== undefined && (node.kind !== 'test' || node.operator !== '=~' || frame.operands.length !== 2 || !regex(frame.regex) || !equalValues(joinValues(frame.regex.map(part => part.value)), frame.operands[1]!))) return invalid();
          if (node.kind === 'test' && node.operator === '=~' && frame.operands.length === 2 && frame.regex === undefined) return invalid();
          if (frame.captures !== undefined && (node.kind !== 'test' || node.operator !== '=~' || !['captures', 'result'].includes(String(frame.phase)) || !values(frame.captures) ||
            frame.status > 1 || (frame.status === 0 ? frame.captures.length === 0 : frame.captures.length !== 0))) return invalid();
          if (frame.phase === 'captures' && frame.captures === undefined || frame.phase === 'result' && node.kind === 'test' && node.operator === '=~' && frame.status < 2 && frame.captures === undefined) return invalid();
          if (frame.phase === 'enter') {
            if (frame.stack.length !== 1 || top.phase !== 'enter' || frame.word !== 0 || frame.status !== 0 || frame.operands.length || frame.numbers.length || frame.evaluation !== null) return invalid();
          } else {
            if (node.kind !== 'test' || frame.operands.length > node.words.length ||
              frame.phase === 'expand' && (frame.operands.length === node.words.length || frame.word !== node.words[frame.operands.length]) ||
              frame.phase !== 'expand' && frame.operands.length !== node.words.length) return invalid();
            const numeric = ['-eq', '-ne', '-lt', '-le', '-gt', '-ge'].includes(node.operator);
            if (!numeric && (frame.numbers.length || frame.evaluation !== null) || frame.phase === 'numeric' && !numeric ||
              (frame.phase === 'expand' || frame.phase === 'test') && (frame.numbers.length || frame.evaluation !== null)) return invalid();
            if (frame.evaluation !== null) {
              if (!numeric || frame.numbers.length >= 2 || !record(frame.evaluation) || !['numeric', 'error', 'result'].includes(String(frame.phase))) return invalid();
              checkArithmetic(frame.evaluation, frame.operands[frame.numbers.length], frame.phase === 'numeric' ? 'evaluate' : 'error',
                value.limits.maxArithmeticSteps, value.limits.maxArithmeticDepth, value.arithmeticSteps as number);
            } else if (frame.phase === 'numeric' || frame.phase === 'error' || numeric && frame.phase === 'result' && frame.numbers.length !== 2) return invalid();
          }
        } else if (frame.kind === "function") {
          if (command.kind !== "function") return invalid();
        } else if (frame.kind === "call") {
          if (frame.replacement !== undefined) {
            const body = integer(frame.body) ? program[frame.body] : undefined, group = body?.functionBody;
            const tail = group?.kind === 'group' ? program[group.body]?.lists.at(-1) : undefined;
            if (frame.replacement !== true || body?.functionBody?.kind !== 'group' || !tail || tail.background || tail.commands.at(-1)?.kind !== 'simple' || tail.commands.at(-1)!.negate ||
              !value.frames.slice(0, index).some(entry => entry.kind === 'background' && record(entry.substitution)) ||
              index > scope && !processTailEnvironment(program, task as unknown as Snapshot['tasks'][string], index) && !functionReplacesCommand(program, task as unknown as Snapshot['tasks'][string], index)) return invalid();
          }
          if (typeof frame.traced !== "boolean") return invalid();
          if (frame.returnTrap !== undefined && (frame.phase === 'enter' || frame.returnTrap !== null && !trap(frame.returnTrap))) return invalid();
          if (frame.errorTrap !== undefined && (frame.phase === 'enter' || frame.errorTrap !== null && !trap(frame.errorTrap))) return invalid();
          if (command.kind !== "simple" || !integer(frame.body) || !shellValue(frame.name) || !functions.has(frame.body) || !equalValues(functions.get(frame.body)!, frame.name) ||
            !["enter", "start", "body", "finish"].includes(String(frame.phase)) || !values(frame.args) || !variables(frame.assignments) ||
            !values(frame.positional) || !locals(frame.locals) ||
            frame.phase === "enter" && Object.keys(frame.locals as object).length !== 0) return invalid();
        } else if (frame.kind === "eval") {
          if (!shellValue(frame.currentCommand)) return invalid();
          if (command.kind !== "simple" || !["enter", "body", "finish"].includes(String(frame.phase)) || !shellValue(frame.source) ||
            !variables(frame.assignments) || !locals(frame.locals) ||
            (frame.phase === "enter" ? frame.body !== null || Object.keys(frame.locals as object).length !== 0
              : frame.body === null ? frame.phase !== "finish" : !integer(frame.body) || !sources.get(JSON.stringify(frame.source))?.has(frame.body))) return invalid();
          if (frame.body !== null && (units.get(Number(frame.body))?.file || units.get(Number(frame.body))?.lineOffset !== command.endLine - 1)) return invalid();
          if (frame.callback !== undefined) {
            if (frame.callback !== true || parent?.kind !== 'mapfile' || parent.phase !== 'callback-body' || parent.callback === null ||
              frame.script !== parent.script || frame.list !== parent.list || frame.command !== parent.command || Object.keys(frame.assignments as object).length || Object.keys(frame.locals as object).length ||
              !equalValues(frame.source as Value, joinValues([parent.callback as Value, ' ', String((Number(parent.origin) + Number(parent.written)) >>> 0), ' ', quoteLiteral(valueFromBytes(Uint8Array.from(parent.bytes as number[])))]))) return invalid();
          } else if (parent?.kind === 'mapfile') return invalid();
        } else if (frame.kind === "source") {
          if (frame.search !== undefined) {
            if (index < scope || frame.phase !== 'read' || !record(frame.search) || Object.keys(frame.search).some(key => !['value', 'index'].includes(key)) ||
              frame.search.value !== null && !shellValue(frame.search.value) || !integer(frame.search.index) || !shellValue(frame.path) ||
              frame.search.index >= sourcePaths(frame.path, frame.search.value as Value | null).length) return invalid();
          }
          if (frame.descriptorResolution !== undefined) {
            const resolution = typeof frame.descriptorResolution === 'string' ? (root.descriptorResolutions as Record<string, unknown>)[frame.descriptorResolution] : undefined;
            if (index < scope || frame.phase !== 'read' || !record(frame.search) || frame.opening !== undefined ||
              typeof frame.descriptorResolution !== 'string' || !record(resolution) || descriptorResolutionOwners.has(frame.descriptorResolution) || resolution.exclusive !== false) return invalid();
            const candidate = sourcePaths(frame.path as Value, frame.search.value as Value | null)[Number(frame.search.index)]!;
            if (!equalValues(resolution.path as Value, indexValue(candidate, '/') === 0 ? candidate : joinValues([String(task.cwd), '/', candidate]))) return invalid();
            descriptorResolutionOwners.add(frame.descriptorResolution);
          }
          if (frame.opening !== undefined && frame.phase !== 'read' && (frame.phase !== 'parse' || !record(frame.stream) || !record(frame.stream.translationRequest))) return invalid();
          if (frame.opening !== undefined && frame.phase === 'read') {
            const pending = frame.opening, opening = record(pending) && typeof pending.id === 'string' ? (root.openings as Record<string, unknown>)[pending.id] : undefined;
            if (!record(frame.search) || !record(pending) || Object.keys(pending).some(key => key !== 'id') || typeof pending.id !== 'string' ||
              !record(opening) || openingOwners.has(pending.id) || opening.mode !== 'r' || opening.exclusive !== false || opening.permissions !== (0o666 & ~Number(task.umask))) return invalid();
            const candidate = sourcePaths(frame.path as Value, frame.search.value as Value | null)[Number(frame.search.index)]!;
            if (!equalValues(opening.path as Value, indexValue(candidate, '/') === 0 ? candidate : joinValues([String(task.cwd), '/', candidate])) ||
              (opening.phase === 'done' && opening.error === null) !== (root.retained as string[]).includes(pending.id)) return invalid();
            openingOwners.add(pending.id);
          }
          if (!shellValue(frame.name) || indexValue(frame.name, "\0") !== -1) return invalid();
          if (frame.body !== null && (units.get(Number(frame.body))?.file !== (frame.stream ? undefined : true) || units.get(Number(frame.body))?.lineOffset !== 0)) return invalid();
          if (frame.loading !== undefined) {
            const loading = frame.loading;
            const description = record(loading) && typeof loading.descriptor === 'string' ? descriptions[loading.descriptor] : undefined;
            if (index < scope || !record(loading) || !record(description) || description.kind !== 'file' || description.mode !== 'r' ||
              !(root.retained as string[]).includes(String(loading.descriptor)) || !bytes(loading.bytes) || loading.bytes.length > Number(root.inputBytes) ||
              description.position !== String(loading.bytes.length) || description.cursor !== 0 || (description.bytes as number[]).length !== 0 ||
              loading.error !== undefined && (typeof loading.error !== 'string' || frame.phase === 'load') ||
              frame.phase !== 'load' && description.read !== undefined || frame.stream !== undefined ||
              !['load', 'close', 'release'].includes(String(frame.phase)) || command.kind !== 'simple' ||
              frame.source !== null || frame.body !== null || frame.positional !== null || !locals(frame.locals) || Object.keys(frame.locals as object).length !== 0 ||
              !shellValue(frame.path) || indexValue(frame.path, '/') !== 0 || indexValue(frame.path, '\0') !== -1 ||
              !values(frame.args) || !variables(frame.assignments)) return invalid();
          } else if (frame.stream !== undefined) {
            const stream = frame.stream;
            const description = record(stream) && typeof stream.descriptor === 'string' ? descriptions[stream.descriptor] : undefined;
            const source = frame.source;
            if (!record(stream) || !record(description) || !['empty', 'input', 'document', 'pipe', 'file'].includes(String(description.kind)) ||
              description.kind === 'pipe' && description.mode === 'w' || description.kind === 'file' && description.mode !== 'r' && description.mode !== 'rw' ||
              !bytes(stream.bytes) || typeof stream.eof !== 'boolean' || !integer(stream.offset) || stream.byteLocale !== null && typeof stream.byteLocale !== 'boolean' || (stream.byteLocale === null ? stream.extglob !== null || stream.disabledBuiltins !== null || stream.aliases !== null || stream.translation !== null : typeof stream.extglob !== 'boolean' || !disabledBuiltins(stream.disabledBuiltins) || !aliases(stream.aliases) || !translation(stream.translation)) ||
              !(typeof source === 'string' || Array.isArray(source) && bytes(source)) || stream.offset !== source.length ||
              stream.origin !== null && (!integer(stream.origin) || !streamOrigins.has(stream.origin)) ||
              !['enter', 'input', 'parse', 'body', 'finish'].includes(String(frame.phase)) || command.kind !== 'simple' ||
              !shellValue(frame.path) || indexValue(frame.path, '/') !== 0 || indexValue(frame.path, '\0') !== -1 || !values(frame.args) ||
              !variables(frame.assignments) || !locals(frame.locals) || frame.positional !== null && !values(frame.positional) || frame.args.length === 0 && frame.positional !== null ||
              frame.phase === 'enter' && (frame.body !== null || stream.origin !== null || stream.offset !== 0 || stream.eof || (stream.bytes as number[]).length || frame.positional !== null || Object.keys(frame.locals as object).length) ||
              frame.phase !== 'enter' && frame.args.length > 0 && frame.positional === null ||
              (stream.origin === null ? frame.body !== null || source.length !== 0 : !integer(frame.body) || !sources.get(JSON.stringify(source))?.has(frame.body) ||
                !equalValues(sliceValue(retainedSources.get(stream.origin as number)!, 0, source.length), source)) ||
              frame.phase === 'body' && (stream.byteLocale === null || frame.body === null || (stream.bytes as number[]).length !== 0) ||
              (frame.phase === 'parse' || frame.phase === 'body') && !stream.eof ||
              frame.phase === 'input' && (stream.eof || stream.byteLocale !== null) ||
              (frame.phase === 'input' || frame.phase === 'parse') && (stream.origin !== null || stream.offset !== 0)) return invalid();
            if (stream.translationRequest !== undefined) {
              const pending = stream.translationRequest;
              if (frame.phase !== 'parse' || !record(pending) || !shellValue(pending.message) || !integer(pending.offset) || !integer(pending.index) || !translation(stream.translation) ||
                pending.index >= Math.max(1, pending.message.length ? cataloguePaths(stream.translation, () => {}).length : 0) * 2) return invalid();
              if (pending.catalogue !== undefined || frame.opening !== undefined) {
                if (index < scope || pending.index % 2 !== 0 || !pending.message.length || pending.index / 2 >= cataloguePaths(stream.translation, () => {}).length || pending.catalogue !== undefined && frame.opening !== undefined) return invalid();
                if (frame.opening !== undefined) checkCatalogueOpening(frame.opening, cataloguePaths(stream.translation, () => {})[pending.index / 2]!, Number(task.umask));
                else checkCatalogue(pending.catalogue);
              }
              const input = [...valueBytes(source as Value), ...(stream.bytes as number[])], parsed: Script[] = [];
              try { parsedWork = 0; parse(input, maxSyntaxDepth, parsed, false, { work, offset: Number(stream.offset), byteLocale: stream.byteLocale as boolean, aliasLocale: stream.byteLocale as boolean,
                extglob: stream.extglob as boolean, disabledBuiltins: stream.disabledBuiltins as string[], aliases: stream.aliases as Snapshot['aliases'], translation: stream.translation }); } catch { return invalid(); }
              if (!parsed[0]?.translation || !equalValues(parsed[0].translation.message, pending.message) || parsed[0].translation.offset !== pending.offset) return invalid();
            }
          } else if (command.kind !== "simple" || !["read", "enter", "start", "body", "finish"].includes(String(frame.phase)) ||
            !shellValue(frame.path) || !values(frame.args) || !variables(frame.assignments) || !locals(frame.locals) ||
            frame.positional !== null && !values(frame.positional) || frame.args.length === 0 && frame.positional !== null ||
            (frame.phase === "read" || frame.phase === "enter") && (frame.body !== null || frame.positional !== null || Object.keys(frame.locals as object).length !== 0) ||
            frame.phase === 'start' && frame.body !== null ||
            (frame.phase === "read" ? frame.source !== null : frame.source === null
              ? frame.phase !== "finish" || frame.body !== null || frame.positional !== null || Object.keys(frame.locals as object).length !== 0
              : !shellValue(frame.source) || indexValue(frame.path, '/') !== 0 || indexValue(frame.path, '\0') !== -1 ||
                frame.phase === "body" && frame.body === null || frame.body !== null && (!integer(frame.body) || !sources.get(JSON.stringify(frame.source))?.has(frame.body)) ||
                frame.phase !== "enter" && frame.args.length > 0 && frame.positional === null)) return invalid();
        } else if (frame.kind === 'directory-change') {
          if (command.kind !== 'simple' || !['prepare', 'resolve', 'commit', 'oldpwd', 'pwd', 'print', 'complete'].includes(String(frame.phase)) ||
            !['cd', 'pushd', 'popd'].includes(String(frame.name)) || !values(frame.args) || !variables(frame.assignments) ||
            !integer(frame.candidate) || !integer(frame.segment) || !strings(frame.parts) || frame.parts.some(part => !part || part === '.' || part === '..' || part.includes('/') || part.includes('\0')) ||
            frame.path !== null && (typeof frame.path !== 'string' || !frame.path.startsWith('/') || frame.path.includes('\0')) || frame.status !== 0 && frame.status !== 1 && frame.status !== 2 ||
            frame.error !== null && (!record(frame.error) || Object.keys(frame.error).some(key => !['code', 'message'].includes(key)) || !isErrnoCode(frame.error.code) || typeof frame.error.message !== 'string')) return invalid();
          if (frame.name !== 'cd' && (parent.kind !== 'directory-stack' || parent.phase !== 'change' || parent.name !== frame.name ||
            JSON.stringify(parent.assignments) !== JSON.stringify(frame.assignments) || frame.args.length !== 2 || frame.args[0] !== '--' || typeof frame.args[1] !== 'string') ||
            frame.name === 'cd' && parent.kind === 'directory-stack') return invalid();
          if (frame.plan === null) {
            if (!['prepare', 'complete'].includes(String(frame.phase)) || frame.candidate !== 0 || frame.segment !== 0 || frame.parts.length || frame.path !== null || frame.error !== null || frame.check !== undefined ||
              (frame.phase === 'prepare' ? frame.status !== 0 : frame.status !== 1 && frame.status !== 2)) return invalid();
          } else {
            const plan = frame.plan;
            if (!record(plan) || Object.keys(plan).some(key => !['physical', 'origin', 'target', 'print', 'candidates'].includes(key)) ||
              typeof plan.physical !== 'boolean' || typeof plan.origin !== 'string' || !plan.origin.startsWith('/') || plan.origin.includes('\0') ||
              typeof plan.target !== 'string' || typeof plan.print !== 'boolean' || !Array.isArray(plan.candidates) || !plan.candidates.length ||
              plan.candidates.some(candidate => !record(candidate) || Object.keys(candidate).some(key => !['path', 'print'].includes(key)) || typeof candidate.path !== 'string' || typeof candidate.print !== 'boolean' ||
                (candidate.print ? !candidate.path.endsWith('/' + plan.target) : candidate.path !== plan.target)) ||
              !plan.candidates.some(candidate => record(candidate) && candidate.path === plan.target) || frame.candidate > plan.candidates.length || frame.phase === 'prepare' ||
              !['oldpwd', 'pwd', 'print', 'complete'].includes(String(frame.phase)) && frame.status !== 0 || (frame.candidate === 0 ? frame.error !== null : frame.error === null)) return invalid();
            if (frame.candidate === plan.candidates.length) {
              if (!['resolve', 'complete'].includes(String(frame.phase)) || frame.path !== null || frame.segment !== 0 || frame.parts.length || frame.check !== undefined || frame.phase === 'complete' && frame.status !== 1) return invalid();
            } else {
              const candidate = plan.candidates[frame.candidate] as { path: string }, raw = candidate.path.startsWith('/') ? candidate.path : plan.origin + '/' + candidate.path;
              const segments = raw.split('/'), parts: string[] = [];
              if (frame.segment > segments.length || plan.physical && (frame.segment !== 0 || frame.parts.length)) return invalid();
              if (!plan.physical) for (const part of segments.slice(0, frame.segment)) { if (part === '..') parts.pop(); else if (part && part !== '.') parts.push(part); }
              if (JSON.stringify(parts) !== JSON.stringify(frame.parts) || (frame.phase === 'resolve' ? frame.path !== null : frame.path === null) ||
                frame.phase !== 'resolve' && !plan.physical && (frame.segment !== segments.length || frame.path !== resolvePath('/', parts.join('/')))) return invalid();
              if (frame.check !== undefined) {
                const check = typeof frame.check === 'string' ? (root.directoryChecks as Record<string, unknown>)[frame.check] : undefined;
                const path = plan.physical ? raw : frame.segment === segments.length ? resolvePath('/', parts.join('/')) : '/' + parts.join('/');
                if (index < scope || frame.phase !== 'resolve' || typeof frame.check !== 'string' || !record(check) || directoryCheckOwners.has(frame.check) || check.path !== path ||
                  !plan.physical && frame.segment < segments.length && segments[frame.segment] !== '..') return invalid();
                directoryCheckOwners.add(frame.check);
              }
            }
          }
          const published = frame.phase === 'oldpwd' || frame.phase === 'pwd' || frame.phase === 'print' || frame.phase === 'complete' && frame.path !== null;
          if (published ? frame.previous !== null && !shellValue(frame.previous) : frame.previous !== undefined) return invalid();
          if ((frame.binding !== undefined || frame.integer !== undefined) && frame.phase !== 'oldpwd' && frame.phase !== 'pwd') return invalid();
        } else if (frame.kind === 'directory-stack') {
          if (command.kind !== 'simple' || !['apply', 'change', 'finish'].includes(String(frame.phase)) ||
            !['pushd', 'popd', 'dirs'].includes(String(frame.name)) || !values(frame.args) || !variables(frame.assignments)) return invalid();
          if (frame.change !== undefined) {
            if (frame.phase === 'apply' || frame.name === 'dirs' || !record(frame.change) || Object.keys(frame.change).some(key => key !== 'stack') ||
              frame.change.stack !== null && (!strings(frame.change.stack) || frame.change.stack.some(path => path.includes('\0')))) return invalid();
          } else if (frame.phase === 'change') return invalid();
        } else if (frame.kind === 'let') {
          if (command.kind !== 'simple' || !['evaluate', 'error', 'next'].includes(String(frame.phase)) || !values(frame.args) || !frame.args.length ||
            !integer(frame.index) || frame.index >= frame.args.length || frame.prefix !== true || !variables(frame.assignments) || frame.status !== 0 && frame.status !== 1) return invalid();
          if (frame.evaluation === null) { if (frame.phase !== 'evaluate') return invalid(); }
          else checkArithmetic(frame.evaluation, frame.args[frame.index]!, frame.phase === 'next' ? 'finish' : String(frame.phase), value.limits.maxArithmeticSteps, value.limits.maxArithmeticDepth, value.arithmeticSteps);
        } else if (frame.kind === 'getopts') {
          if (command.kind !== 'simple' || !['scan', 'index', 'argument', 'destination'].includes(String(frame.phase)) || !shellValue(frame.spec) || !shellValue(frame.name) ||
            !values(frame.input) || typeof frame.reset !== 'boolean' || typeof frame.report !== 'boolean' || frame.status !== 0 && frame.status !== 1 && frame.status !== 2) return invalid();
          if (frame.phase === 'scan') { if (frame.argv0 !== undefined || frame.start !== null || frame.result !== null || frame.status !== 0) return invalid(); }
          else {
            if (!shellValue(frame.argv0) || !getopts(frame.start) || !record(frame.result) || !getopts(frame.result.cursor)) return invalid();
            const result = scanGetopts(frame.start, frame.spec, frame.input, frame.report, frame.argv0, () => {}), saved = frame.result, cursor = frame.result.cursor;
            if (result.kind !== saved.kind || !shellValue(saved.option) || !equalValues(result.option, saved.option) ||
              (result.argument === null ? saved.argument !== null : !shellValue(saved.argument) || !equalValues(result.argument, saved.argument)) ||
              (result.diagnostic === null ? saved.diagnostic !== null : !shellValue(saved.diagnostic) || !equalValues(result.diagnostic, saved.diagnostic)) ||
              result.cursor.index !== cursor.index || (result.cursor.active === null ? cursor.active !== null : cursor.active === null ||
                result.cursor.active.argument !== cursor.active.argument || result.cursor.active.offset !== cursor.active.offset) ||
              frame.status !== Number(result.kind === 'end') && !(frame.phase === 'argument' && (result.kind === 'unknown' || result.kind === 'missing') && (frame.status === 1 || frame.status === 2))) return invalid();
          }
        } else if (frame.kind === 'lookup') {
          if (command.kind !== 'simple' || !values(frame.args) || !['command', 'type'].includes(String(frame.args[0])) || !record(frame.options) ||
            !integer(frame.index) || frame.index >= frame.args.length || frame.status !== 0 && frame.status !== 1 || typeof frame.failed !== 'boolean') return invalid();
          const options = parseResolution(frame.args, () => {});
          const saved = frame.options;
          if (!('mode' in options) || frame.index < options.index || Object.keys(frame.options).length !== Object.keys(options).length ||
            Object.entries(options).some(([key, value]) => saved[key] !== value) ||
            frame.index === options.index && (frame.status !== Number(frame.args[0] === 'command') || frame.failed)) return invalid();
        } else if (frame.kind === 'umask') {
          if (command.kind !== 'simple' || !values(frame.args) || frame.args[0] !== 'umask') return invalid();
        } else if (frame.kind === 'mapfile') {
          if (command.kind !== 'simple' || !['mapfile', 'readarray'].includes(String(frame.builtin)) || typeof frame.name !== 'string' || !identifier(frame.name) ||
            !['enter', 'clear', 'input', 'callback', 'callback-body', 'assign', 'next', 'finish'].includes(String(frame.phase)) ||
            !integer(frame.fd) || frame.fd > 2147483647 || !integer(frame.delimiter) || frame.delimiter > 255 || typeof frame.strip !== 'boolean' || typeof frame.preserve !== 'boolean' ||
            !['count', 'skip', 'origin', 'quantum'].every(key => integer(frame[key]) && Number(frame[key]) <= 4294967295) || frame.quantum === 0 ||
            frame.callback !== null && !shellValue(frame.callback) || !bytes(frame.bytes) || (frame.bytes as number[]).includes(0) ||
            !integer(frame.skipped) || frame.skipped > Number(frame.skip) || !integer(frame.written) || Number(frame.count) > 0 && frame.written > Number(frame.count) ||
            typeof frame.present !== 'boolean' || typeof frame.truncated !== 'boolean' || typeof frame.eof !== 'boolean' || typeof frame.detached !== 'boolean' ||
            !variables(frame.assignments) || !locals(frame.locals) || frame.status !== 0 && frame.status !== 1 || frame.status === 1 && frame.phase !== 'finish' ||
            !frame.present && ((frame.bytes as number[]).length > 0 || frame.truncated) || !frame.preserve && frame.origin !== 0) return invalid();
          if ((frame.phase === 'enter' || frame.phase === 'clear') && frame.detached) return invalid();
          if (frame.phase === 'enter' && (Object.keys(frame.locals as object).length || frame.written || frame.skipped || frame.present || frame.eof)) return invalid();
          if (frame.phase === 'clear' && (frame.written || frame.skipped || frame.present || frame.eof)) return invalid();
          if (['callback', 'callback-body', 'assign', 'next'].includes(String(frame.phase)) && (!frame.present || frame.skipped !== frame.skip)) return invalid();
          if (['callback', 'callback-body'].includes(String(frame.phase)) && (frame.callback === null || (frame.written + 1) % Number(frame.quantum) !== 0)) return invalid();
          if (frame.phase === 'next' && frame.written === 0) return invalid();
          if (frame.phase === 'input' && frame.eof) return invalid();
        } else if (frame.kind === "read") {
          if (frame.probe !== undefined) {
            const probe = frame.probe, description = record(probe) && typeof probe.descriptor === 'string' ? descriptions[probe.descriptor] : undefined;
            if (index < scope || !record(probe) || Object.keys(probe).some(key => !['id', 'descriptor', 'readiness'].includes(key)) || typeof probe.id !== 'string' || !probe.id.length || frame.timeout !== 0 || frame.phase !== 'input' ||
              !record(description) || description.kind !== 'file' || probeOwners.has(probe.id)) return invalid();
            if (probe.readiness === undefined) {
              if (!record(description.probe) || description.probe.id !== probe.id) return invalid();
            } else {
              if (!['ready', 'blocked', 'unknown'].includes(String(probe.readiness)) || fileOperations.has(probe.id)) return invalid();
              fileOperations.add(probe.id); pendingOperations++;
            }
            probeOwners.add(probe.id); ownedDescriptions.add(String(probe.descriptor));
          }
          if (command.kind === 'select' && (parent.kind !== 'select' || parent.phase !== 'input' || frame.fd !== 0 || frame.raw !== false || frame.delimiter !== 10 || frame.count !== null || frame.exact !== false || frame.reply !== true || frame.array !== undefined || !record(frame.assignments) || Object.keys(frame.assignments).length !== 0)) return invalid();
          if (command.kind !== "simple" && command.kind !== "select" || !["input", "assign", "target", "array-clear", "array-write"].includes(String(frame.phase)) ||
            !integer(frame.fd) || frame.fd > 2147483647 || typeof frame.raw !== "boolean" || !integer(frame.delimiter) || frame.delimiter > 255 ||
            frame.count !== null && (!integer(frame.count) || frame.count > 2147483647) || typeof frame.exact !== "boolean" || frame.exact && frame.count === null ||
            !values(frame.names) || !frame.names.length || typeof frame.reply !== "boolean" || frame.reply && (frame.names.length !== 1 || frame.names[0] !== "REPLY") ||
            !shellValue(frame.ifs) || typeof frame.unicode !== "boolean" || !variables(frame.assignments) || !bytes(frame.bytes) ||
            !Array.isArray(frame.protected) || !frame.protected.every((entry, index, array) => integer(entry) && entry < (frame.bytes as number[]).length &&
              (index === 0 || entry > array[index - 1])) ||
            typeof frame.escaped !== "boolean" || !integer(frame.continuation) || frame.continuation > 5 || !integer(frame.characters) ||
            frame.status !== 0 && frame.status !== 1 && frame.status !== 142 || frame.phase === "input" && frame.status !== 0 ||
            frame.timeout !== undefined && (typeof frame.timeout !== 'number' || !Number.isFinite(frame.timeout) || frame.timeout < 0 || frame.timeout > Number.MAX_SAFE_INTEGER) ||
            (typeof frame.timeout === 'number' && frame.timeout > 0 ? typeof frame.deadline !== 'number' || !Number.isFinite(frame.deadline) || frame.deadline < 0 || frame.deadline > Number.MAX_SAFE_INTEGER : frame.deadline !== undefined) ||
            frame.status === 142 && frame.deadline === undefined ||
            frame.timeout === 0 && (frame.phase !== 'input' || (frame.bytes as number[]).length !== 0 || frame.escaped) ||
            frame.raw && (frame.escaped || frame.protected.length !== 0) || frame.continuation > 0 && frame.escaped ||
            frame.count !== null && frame.characters > (frame.count as number)) return invalid();
          if (frame.array !== undefined && (!shellValue(frame.array) || frame.reply || frame.names.length !== 1 || !equalValues(frame.names[0]!, frame.array))) return invalid();
          if (frame.phase === 'array-clear' || frame.phase === 'array-write') {
            if (typeof frame.array !== 'string' || !identifier(frame.array) || !values(frame.values) || !integer(frame.index) ||
              (frame.phase === 'array-clear' ? frame.index !== 0 : frame.index >= frame.values.length) || Object.hasOwn(frame.assignments as object, frame.array)) return invalid();
            const expected = readValues(frame as unknown as ReadOptions & ReadProgress, frame.ifs);
            if (frame.values.length !== expected.length || !frame.values.every((value, index) => equalValues(value, expected[index]!))) return invalid();
          } else if (frame.array === undefined && (frame.phase === 'target' || frame.values !== undefined || frame.index !== undefined)) {
            if (frame.phase !== 'assign' && frame.phase !== 'target' || !values(frame.values) || !integer(frame.index) || frame.index > frame.names.length) return invalid();
            const expected = readValues(frame as unknown as ReadOptions & ReadProgress, frame.ifs);
            if (frame.values.length !== expected.length || !frame.values.every((value, index) => equalValues(value, expected[index]!))) return invalid();
            if (frame.phase === 'target' && (frame.index === frame.names.length || value.frames[index + 1]?.kind !== 'read-target' && value.frames[index + 1]?.kind !== 'unwind')) return invalid();
          } else if (frame.values !== undefined || frame.index !== undefined || frame.phase === 'target') return invalid();
          const input = frame.bytes as number[];
          let continuation = 0, characters = 0;
          const protectedOffsets = new Set(frame.protected);
          for (let offset = 0; offset < input.length; offset++) {
            const byte = input[offset]!;
            if (protectedOffsets.has(offset) && (continuation > 0 || byte === 0)) return invalid();
            if (byte === 0 && !continuation) return invalid();
            if (continuation) continuation = byte === 0 ? 0 : continuation - 1;
            else if (frame.unicode && byte >= 252 && byte <= 253) continuation = 5;
            else if (frame.unicode && byte >= 248 && byte <= 251) continuation = 4;
            else if (frame.unicode && byte >= 240 && byte <= 247) continuation = 3;
            else if (frame.unicode && byte >= 224 && byte <= 239) continuation = 2;
            else if (frame.unicode && byte >= 194 && byte <= 223) continuation = 1;
            if (!continuation) characters++;
          }
          if (characters !== frame.characters || continuation !== frame.continuation) return invalid();
        } else if (frame.kind === 'arithmetic-command') {
          if (command.kind !== 'arithmetic-command' || !['enter', 'body'].includes(String(frame.phase)) || frame.status !== 0 ||
            frame.phase === 'body' && !(value.frames[index + 1]?.kind === 'arithmetic' || value.frames[index + 1]?.kind === 'unwind')) return invalid();
        } else if (frame.kind === 'arithmetic-for') {
          if (command.kind !== 'arithmetic-for' || !['enter', 'expand', 'evaluate', 'admit', 'body'].includes(String(frame.phase)) ||
            !integer(frame.word) || frame.word > 2 || !integer(frame.index) || frame.index > value.iterations || !shellStatus(frame.status) ||
            frame.phase === 'enter' && (frame.word !== 0 || frame.index !== 0 || frame.status !== 0) ||
            frame.word === 0 && (frame.index !== 0 || frame.status !== 0) ||
            (frame.phase === 'admit' || frame.phase === 'body') && frame.word !== 1 || frame.phase === 'body' && frame.index === 0 ||
            frame.phase === 'evaluate' && !(value.frames[index + 1]?.kind === 'arithmetic' || value.frames[index + 1]?.kind === 'unwind')) return invalid();
        } else if (frame.kind === 'foreground-wait') {
          if (!['simple', 'subshell', 'pipeline'].includes(command.kind) || !['wait', 'leave', 'finish'].includes(String(frame.phase)) || !jobId(frame.selected) ||
            !shellStatus(frame.status) || frame.status === -1 || frame.cancelling !== undefined &&
            (frame.cancelling !== true && frame.cancelling !== 'KILL' || frame.phase !== 'wait' || !value.frames.slice(index + 1).some(entry => entry.kind === 'unwind'))) return invalid();
          if (frame.phase === 'wait' ? frame.statuses !== null : !Array.isArray(frame.statuses) || frame.statuses.length !== (command.kind === 'pipeline' ? command.stages.length : 1) || !frame.statuses.every(status => integer(status) && status <= 255)) return invalid();
          if (frame.phase === 'wait') {
            const isolated = value.frames.slice(index + 1).find(entry => ((entry.kind === 'subshell' || entry.kind === 'substitution') &&
              (entry.phase === 'body' || entry.phase === 'finish') || entry.kind === 'background' || entry.kind === 'pipeline') && record(entry.saved));
            const environment = isolated?.saved ?? value;
            if (!record(environment) || !Array.isArray(environment.jobs) || !environment.jobs.some(job => record(job) && job.id === frame.selected &&
              job.controlled === true && job.script === frame.script && job.list === frame.list && job.command === frame.command)) return invalid();
          }
        } else if (frame.kind === 'fg') {
          if (command.kind !== 'simple' || !values(frame.args) || frame.args.length > 1 || !['select', 'resume', 'wait', 'leave', 'finish'].includes(String(frame.phase)) ||
            typeof frame.background !== 'boolean' || typeof frame.resume !== 'boolean' || !shellStatus(frame.status) || frame.status === -1 ||
            (['wait', 'leave', 'finish'].includes(String(frame.phase)) ? frame.index !== 1 : frame.index !== 0) ||
            (['select', 'finish'].includes(String(frame.phase)) ? frame.selected !== null : !jobId(frame.selected)) ||
            ['wait', 'leave'].includes(String(frame.phase)) && frame.background || frame.phase === 'select' && frame.resume ||
            frame.cancelling !== undefined && (frame.cancelling !== true && frame.cancelling !== 'KILL' || frame.phase !== 'wait' ||
              !value.frames.slice(index + 1).some(entry => entry.kind === 'unwind'))) return invalid();
          if (frame.phase === 'wait') {
            const isolated = value.frames.slice(index + 1).find(entry => ((entry.kind === 'subshell' || entry.kind === 'substitution') &&
              (entry.phase === 'body' || entry.phase === 'finish') || entry.kind === 'background' || entry.kind === 'pipeline') && record(entry.saved));
            const environment = isolated?.saved ?? value;
            if (!record(environment) || !Array.isArray(environment.jobs) || !environment.jobs.some(job => record(job) && job.id === frame.selected && job.controlled === true)) return invalid();
          }
        } else if (frame.kind === 'bg') {
          if (command.kind !== 'simple' || !values(frame.args) || !['select', 'resume', 'finish'].includes(String(frame.phase)) ||
            !integer(frame.index) || frame.index > Math.max(1, frame.args.length) || frame.status !== 0 && frame.status !== 1 ||
            (frame.phase === 'finish' ? frame.index !== Math.max(1, frame.args.length) : frame.index >= Math.max(1, frame.args.length)) ||
            (frame.phase === 'resume' ? !jobId(frame.selected) : frame.selected !== null)) return invalid();
        } else if (frame.kind === 'jobs') {
          if (command.kind !== 'simple' || !values(frame.args) || frame.args[0] !== 'jobs' || !['enter', 'apply', 'finish'].includes(String(frame.phase)) ||
            !integer(frame.index) || !record(frame.options) || !integer(frame.status) || frame.status > 1 || !strings(frame.selected) ||
            !frame.selected.every(jobId) || new Set(frame.selected).size !== frame.selected.length || !values(frame.transformed) || !variables(frame.assignments)) return invalid();
          const options = parseJobs(frame.args, () => {}), saved = frame.options;
          if ('error' in options || options.index !== saved.index || options.format !== saved.format || options.state !== saved.state || options.execute !== saved.execute) return invalid();
          const explicit = options.index < frame.args.length, length = options.execute || explicit ? frame.args.length - options.index : frame.selected.length;
          if (frame.index > length || (options.execute || explicit) && frame.selected.length !== 0 ||
            frame.phase === 'enter' && (frame.index !== 0 || frame.selected.length !== 0 || frame.status !== 0) ||
            frame.phase === 'finish' && frame.index !== length ||
            frame.transformed.length !== (options.execute ? frame.index : 0) || options.execute && frame.status !== 0) return invalid();
          for (let cursor = 0; cursor < frame.transformed.length; cursor++) {
            const original = frame.args[options.index + cursor]!, replacement = frame.transformed[cursor]!;
            if (!equalValues(original, replacement) && (indexValue(original, '%') !== 0 || !jobId(replacement))) return invalid();
          }
          const firstArgument = command.words.findIndex(word => word.assignment === null), end = firstArgument < 0 ? command.words.length : firstArgument;
          if (frame.word !== end || Object.keys(frame.assignments as object).some(name => !command.words.slice(0, end).some(word => word.assignment === name || word.assignment === name + '+'))) return invalid();
        } else if (frame.kind === 'wait') {
          if (frame.completed !== undefined) {
            const nested = value.frames.slice(index + 1).find(entry => record(entry.saved) &&
              (entry.kind === 'pipeline' || entry.kind === 'background' || (entry.kind === 'subshell' || entry.kind === 'substitution') && ['body', 'finish'].includes(String(entry.phase))));
            const jobs = nested?.saved && record(nested.saved) ? nested.saved.jobs : value.jobs;
            if (frame.phase !== 'wait' || frame.next !== true || !Array.isArray(frame.selected) || !frame.selected.includes(frame.completed) ||
              !Array.isArray(jobs) || !jobs.some(job => record(job) && job.id === frame.completed && job.status !== null)) return invalid();
          }
          if (command.kind !== 'simple' || !values(frame.args) || !['clear', 'select', 'wait', 'publish', 'publish-target', 'finish'].includes(String(frame.phase)) ||
            !integer(frame.index) || (frame.all ? frame.index >= Number(root.nextTask) : frame.index > frame.args.length) || !strings(frame.selected) || !frame.selected.every(jobId) || new Set(frame.selected).size !== frame.selected.length ||
            !shellStatus(frame.status) || typeof frame.next !== 'boolean' || typeof frame.force !== 'boolean' || typeof frame.all !== 'boolean' || frame.all !== (!frame.next && frame.args.length === 0) ||
            frame.all && frame.selected.length > 1 ||
            frame.variable !== null && !shellValue(frame.variable) || frame.result !== null && (!jobReceipt(frame.result) || !frame.result.notified ||
              (frame.result.inherited === undefined ? frame.result.stopped ? frame.next || frame.all || frame.force : frame.result.status === null || frame.result.status !== frame.status || Object.hasOwn(root.tasks as object, frame.result.id)
                : frame.result.inherited !== true || (frame.status === -1 ? frame.result.status !== null && frame.result.observation !== 'wait-job' : frame.result.status !== frame.status)) || !['publish', 'publish-target', 'finish'].includes(String(frame.phase))) ||
            ['publish', 'publish-target'].includes(String(frame.phase)) && (frame.variable === null || frame.result === null) ||
            frame.phase === 'publish-target' && value.frames[index + 1]?.kind !== 'wait-target' && value.frames[index + 1]?.kind !== 'unwind') return invalid();
          if (frame.status === -1 && (frame.all || frame.next || frame.index === 0 || frame.result !== null && frame.result.inherited !== true)) return invalid();
          if (frame.result !== null) {
            if (frame.result.stopped && frame.result.inherited === undefined) {
              const outcome = stoppedWaitResult(frame.result, frame.args[Number(frame.index) - 1]!);
              if (!outcome.publish || outcome.status !== frame.status) return invalid();
            }
            const pid = !frame.next && Number(frame.index) > 0 ? waitPid(frame.args[Number(frame.index) - 1]!, false) : null;
            const published = frame.result.pid;
            if (frame.result.processes ? published !== (pid === null ? frame.result.processes.at(-1)!.id : String(pid)) || !frame.result.processes.some(process => process.id === published)
              : frame.result.pid !== undefined) return invalid();
          }
          if (frame.status === -1 || frame.result !== null && frame.result.inherited === true) {
            const owner = (value.frames as Record<string, unknown>[]).slice(scope, index).findLast(entry =>
              entry.kind === 'substitution' || entry.kind === 'subshell' || entry.kind === 'background' || entry.kind === 'pipeline');
            if (owner?.kind !== 'substitution' || !record(owner.saved)) return invalid();
            if (frame.result !== null) {
              const origin = [...owner.saved.jobs as Snapshot['jobs'], ...owner.saved.inheritedJobs as Snapshot['inheritedJobs']].find(job => job.id === (frame.result as Snapshot['jobs'][number]).id);
              if (!origin || origin.script !== frame.result.script || origin.list !== frame.result.list || origin.command !== frame.result.command || origin.number !== frame.result.number) return invalid();
            }
          }
          if (frame.result !== null) waitResults.push(frame.result as Snapshot['inheritedJobs'][number] & { inherited?: true });
        } else if (frame.kind === 'time') {
          if (frame.suppressed !== undefined && (frame.suppressed !== true || !['body', 'report'].includes(String(frame.phase)) || !value.frames.slice(index + 1).some(entry => record(entry) && entry.kind === 'unwind' && entry.action === 'exit' && entry.interrupt === null))) return invalid();
          if (command.kind !== 'time' || !['enter', 'start', 'body', 'report', 'finish'].includes(String(frame.phase)) ||
            (frame.phase === 'enter' || frame.phase === 'start' ? frame.startedAt !== null : !integer(frame.startedAt)) ||
            (frame.phase === 'report' || frame.phase === 'finish' ? !integer(frame.elapsed) || !shellStatus(frame.status) : frame.elapsed !== null || frame.status !== null)) return invalid();
        } else if (frame.kind === "group") {
          if (command.kind !== "group" || !["enter", "body", "finish"].includes(String(frame.phase))) return invalid();
        } else if (frame.kind === "subshell-body") {
          const child = value.frames[index - 2];
          if ((command.kind !== "subshell" && (command.kind !== 'simple' || child?.redirectionOnly !== true)) || !["start", "body"].includes(String(frame.phase)) || parent.kind !== "redirect" ||
            child?.kind !== "subshell" || child.phase !== "body" || child.script !== frame.script || child.list !== frame.list || child.command !== frame.command ||
            child.redirectFailure !== undefined || (frame.phase === "start" ? child.redirecting !== true : child.redirecting !== undefined || parent.phase !== "body" || parent.index !== command.redirects.length || parent.target !== null)) return invalid();
        } else if (frame.kind === "subshell") {
          if (frame.replacement !== undefined && (frame.replacement !== true || frame.externalRedirection !== true ||
            index > scope && !processTailEnvironment(program, task as unknown as Snapshot['tasks'][string], index) && !functionReplacesCommand(program, task as unknown as Snapshot['tasks'][string], index))) return invalid();
          if (frame.externalRedirection !== undefined && (frame.externalRedirection !== true || command.kind !== 'simple' || !command.redirects.length || frame.redirectionOnly !== undefined || frame.redirecting !== undefined || frame.redirectFailure !== undefined)) return invalid();
          if (frame.externalRedirection && (frame.phase === 'enter' || frame.phase === 'start')) {
            const redirect = value.frames[index - 2];
            if (parent.kind !== 'simple' || parent.phase !== 'dispatch' || !Array.isArray(parent.args) || !parent.args.length || redirect?.kind !== 'redirect' || redirect.phase !== 'targets' || redirect.index !== 0 ||
              redirect.script !== frame.script || redirect.list !== frame.list || redirect.command !== frame.command || frame.phase === 'start' && redirect.admitted !== true) return invalid();
          }
          if (frame.redirecting !== undefined && (frame.redirecting !== true || !["body", "finish"].includes(String(frame.phase)) || !command.redirects.length)) return invalid();
          if (frame.redirectFailure !== undefined && (frame.redirectFailure !== true || frame.redirecting !== true)) return invalid();
          if (parent.kind === "redirect") return invalid();
          if ((command.kind === 'simple' ? !frame.externalRedirection && (!command.redirects.some(redirect => redirect.variable !== undefined) || frame.redirectionOnly !== true) : command.kind !== 'subshell' || frame.redirectionOnly !== undefined || frame.externalRedirection !== undefined) || !["enter", "start", "body", "finish"].includes(String(frame.phase)) || !locals(frame.locals) ||
            (frame.phase === "enter" ? frame.saved !== null || Object.keys(frame.locals as object).length !== 0 : !environment(frame.saved))) return invalid();
        } else if (frame.kind === 'pipeline-join') {
          if (frame.close !== undefined && index > scope) {
            if (id === '0' || frame.phase !== 'body' || frame.last !== null || typeof frame.close !== 'string' ||
              !strings(task.endpoints) || !task.endpoints.includes(frame.close)) return invalid();
          }
          if (frame.cancelling !== undefined) {
            const cancellation = value.frames.slice(index + 1).findLast(entry => entry.kind === 'unwind');
            if (!cancellation || frame.cancelling !== true && frame.cancelling !== 'KILL' || frame.cancelling === 'KILL' && cancellation.interrupt !== 'KILL') return invalid();
          }
          const last = frame.last;
          if (last !== null && (!record(last) || !['pending', 'body', 'leave', 'done'].includes(String(last.phase)) ||
            Object.keys(last).some(key => !['phase', 'stdin', 'status'].includes(key)) ||
            (last.stdin !== null && (typeof last.stdin !== 'string' || !Object.hasOwn(descriptions, last.stdin))) ||
            (last.phase === 'pending' || last.phase === 'done') && last.stdin !== null ||
            (last.phase === 'pending' || last.phase === 'body' ? last.status !== null : !integer(last.status) || last.status > 255) ||
            (last.phase === 'pending' ? frame.phase !== 'start' : frame.phase !== 'body'))) return invalid();
          const parentStage = record(last) && last.phase !== 'pending';
          if (command.kind !== 'pipeline' || !['enter', 'start', 'body'].includes(String(frame.phase)) ||
            !integer(frame.index) || frame.index > command.stages.length || !shellStatus(frame.status) ||
            !Array.isArray(frame.stages) || frame.stages.length !== frame.index - Number(parentStage) || !strings(frame.pipes) ||
            (frame.phase === 'enter' ? frame.last !== null || frame.pipefail !== null || frame.index !== 0 || frame.pipes.length !== 0
              : typeof frame.pipefail !== 'boolean' || frame.pipes.length !== command.stages.length - 1) ||
            (frame.phase === 'body' ? frame.index !== command.stages.length : frame.index === command.stages.length)) return invalid();
          for (const [stageIndex, stage] of frame.stages.entries()) {
            if (!record(stage) || typeof stage.id !== 'string' || !decimal(stage.id) || Number(stage.id) >= Number(root.nextTask) ||
              stage.status !== null && (!integer(stage.status) || stage.status > 255) || index >= scope && ownedTasks.has(stage.id)) return invalid();
            if (index < scope) continue;
            ownedTasks.add(stage.id);
            const child = (root.tasks as Record<string, unknown>)[stage.id];
            if (stage.status === null) {
              if (!record(child) || child.parent !== id || child.scope !== index || !Array.isArray(child.frames) || !record(child.frames[index]) ||
                child.frames[index].kind !== 'pipeline' || child.frames[index].index !== stageIndex || child.frames[index].script !== frame.script ||
                child.frames[index].list !== frame.list || child.frames[index].command !== frame.command) return invalid();
            } else if (child !== undefined) return invalid();
          }
          if (index < scope) continue;
          for (const [pipeIndex, pipe] of frame.pipes.entries()) {
            for (const mode of ['r', 'w']) {
              const endpoint = pipe + ':' + mode;
              const description = descriptions[endpoint];
              if (!record(description) || description.kind !== 'pipe' || description.mode !== mode || owned.has(endpoint)) return invalid();
              owned.add(endpoint);
              if (index >= scope && !frame.cancelling && (mode === 'r' ? pipeIndex + 1 : pipeIndex) >= frame.index) endpoints.set(endpoint, (endpoints.get(endpoint) ?? 0) + 1);
            }
          }
        } else if (frame.kind === 'pipeline') {
          if (command.kind !== 'pipeline' || !(frame.group === '0' || jobId(frame.group)) || !['body', 'leave', 'close'].includes(String(frame.phase)) || !locals(frame.locals) ||
            !integer(frame.index) || frame.index >= command.stages.length || !environment(frame.saved) ||
            (frame.index === 0 ? frame.input !== null : typeof frame.input !== 'string') ||
            (frame.index === command.stages.length - 1 ? frame.output !== null : typeof frame.output !== 'string')) return invalid();
          if (frame.expanding !== undefined) {
            const body = value.frames[index + 3 + Number(record(value.frames[index + 3]) && value.frames[index + 3].kind === 'redirect')];
            if (frame.expanding !== true || frame.phase !== 'body' || program[command.stages[Number(frame.index)]!]!.lists[0]?.commands[0]?.kind !== 'simple' ||
              record(body) && body.kind === 'simple' && (!['arguments', 'assignments', 'dispatch'].includes(String(body.phase)) || body.invocation !== undefined)) return invalid();
          }
          for (const [endpoint, mode] of [[frame.input, 'r'], [frame.output, 'w']]) {
            if (endpoint === null) continue;
            const description = typeof endpoint === 'string' ? descriptions[endpoint] : undefined;
            if (!record(description) || description.kind !== 'pipe' || description.mode !== mode) return invalid();
          }
        } else if (frame.kind === "while" || frame.kind === "until") {
          if (command.kind !== frame.kind || !["enter", "test", "condition", "iterate", "body"].includes(String(frame.phase)) ||
            !integer(frame.index) || !shellStatus(frame.status) || frame.phase === "body" && frame.index === 0 ||
            frame.phase === "enter" && (frame.index !== 0 || frame.status !== 0)) return invalid();
        } else if (frame.kind === "case") {
          if (command.kind !== "case" || !["subject", "patterns", "expand", "match", "select", "body", "finish"].includes(String(frame.phase)) ||
            !integer(frame.word) || frame.word >= command.words.length || !integer(frame.clause) || frame.clause > command.clauses.length ||
            !integer(frame.pattern) || !shellStatus(frame.status) || !shellValue(frame.subject) || !shellValue(frame.value) ||
            frame.phase === "subject" && (frame.word !== 0 || frame.clause !== 0 || frame.pattern !== 0 || frame.subject !== "" || frame.value !== "" || frame.status !== 0) ||
            frame.clause === command.clauses.length && !["subject", "patterns", "finish"].includes(String(frame.phase)) ||
            frame.clause < command.clauses.length && (frame.pattern > command.clauses[frame.clause]!.patterns.length ||
              ["expand", "match", "select", "body"].includes(String(frame.phase)) && command.clauses[frame.clause]!.patterns[frame.pattern] !== frame.word)) return invalid();
        } else if (frame.kind === "if") {
          if (command.kind !== "if" || !["test", "condition", "body"].includes(String(frame.phase)) || !integer(frame.branch) ||
            frame.branch > command.branches.length || frame.branch === command.branches.length && (frame.phase !== "body" || command.otherwise === null)) return invalid();
        } else if (frame.kind === "select") {
          if (command.kind === 'select' && !identifier(command.name) && frame.phase !== 'expand') return invalid();
          if (command.kind !== "select" || !["expand", "words", "prompt-value", "columns", "next", "menu", "menu-write", "prompt", "input-start", "input", "reply", "choose", "assign", "body", "eof", "finish"].includes(String(frame.phase)) ||
            !integer(frame.word) || frame.word > (command.words?.length ?? 0) || !values(frame.values) || !integer(frame.index) || frame.index > value.iterations ||
            !values(frame.rows) || frame.rows.length > frame.values.length || typeof frame.showMenu !== 'boolean' || frame.rows.reduce((sum, row) => sum + row.length, 0) > value.patternSteps || !integer(frame.menu) || frame.menu > frame.rows.length || !shellStatus(frame.status) || !shellValue(frame.reply) || !shellValue(frame.prompt) || frame.selected !== null && !shellValue(frame.selected)) return invalid();
          if (frame.phase === 'expand' && (frame.word !== 0 || frame.values.length !== 0 || frame.status !== 0) ||
            ['expand', 'words'].includes(String(frame.phase)) && (frame.index !== 0 || frame.menu !== 0 || frame.rows.length !== 0 || !frame.showMenu || frame.reply !== '' || frame.prompt !== '' || frame.selected !== null) ||
            !['expand', 'words'].includes(String(frame.phase)) && frame.word !== (command.words?.length ?? 0) ||
            frame.phase === 'menu-write' && frame.menu === frame.rows.length ||
            ['input', 'reply', 'choose', 'assign', 'body', 'eof', 'next'].includes(String(frame.phase)) && frame.index === 0 ||
            ['assign', 'body'].includes(String(frame.phase)) && (frame.selected === null || !equalValues(frame.selected, selectValue(frame.reply, frame.values)))) return invalid();
          if (frame.phase === 'input' && value.frames[index + 1]?.kind !== 'read' && value.frames[index + 1]?.kind !== 'unwind' && value.frames[index + 1]?.kind !== 'signal') return invalid();
        } else if (frame.kind === 'coproc') {
          if (command.kind !== 'coproc' || !['expand', 'name', 'start', 'array', 'read', 'write', 'pid', 'finish'].includes(String(frame.phase)) || !shellValue(frame.name)) return invalid();
          if (frame.phase === 'expand' && frame.name !== 'COPROC' || (['expand', 'name', 'start'].includes(String(frame.phase)) ? frame.child !== null : !jobId(frame.child))) return invalid();
          if (['start', 'array', 'read', 'write', 'pid', 'finish'].includes(String(frame.phase)) && (typeof frame.name !== 'string' || !identifier(frame.name))) return invalid();
          if (['array', 'read', 'write', 'pid', 'finish'].includes(String(frame.phase))) {
            const isolated = value.frames.slice(index + 1).find(entry => record(entry.saved) &&
              ((entry.kind === 'subshell' || entry.kind === 'substitution') && (entry.phase === 'body' || entry.phase === 'finish') || entry.kind === 'background' || entry.kind === 'pipeline'));
            const jobs = (isolated ? (isolated.saved as Record<string, unknown>).jobs : value.jobs) as Snapshot['jobs'];
            const job = jobs.find(job => job.id === frame.child);
            if (!job?.coprocess || job.coprocess.ready || job.coprocess.name !== frame.name || job.script !== frame.script || job.list !== frame.list || job.command !== frame.command) return invalid();
          }
        } else if (frame.kind === "for") {
          if (command.kind === 'for' && !identifier(command.name) && frame.phase !== 'expand') return invalid();
          if (command.kind !== "for" || !["expand", "words", "iterate", "assign", "body"].includes(String(frame.phase)) ||
            !integer(frame.word) || frame.word > (command.words?.length ?? 0) || frame.phase === "words" && command.words === null ||
            !values(frame.values) || !integer(frame.index) || frame.index > frame.values.length || !shellStatus(frame.status) ||
            frame.phase === "expand" && (frame.index !== 0 || frame.word !== 0 || frame.values.length !== 0 || frame.status !== 0) ||
            frame.phase === "assign" && frame.index === frame.values.length || frame.phase === "body" && frame.index === 0) return invalid();
        } else {
          if (frame.kind !== "simple" || command.kind !== "simple" ||
            !["arguments", "assignments", "dispatch", "resolve", "execute", "invoke", "complete"].includes(String(frame.phase)) || !values(frame.args) || !variables(frame.assignments) ||
            !integer(frame.word) || frame.word > command.words.length ||
            frame.substitutionStatus !== null && (!integer(frame.substitutionStatus) || frame.substitutionStatus > 255)) return invalid();
          if (frame.resolution !== undefined && (!['command', 'builtin'].includes(String(frame.resolution)) || ['arguments', 'assignments', 'dispatch'].includes(String(frame.phase)))) return invalid();
          if (frame.phase === 'invoke' ? typeof frame.external !== 'boolean' || frame.exec !== undefined && !frame.external : frame.external !== undefined) return invalid();
          if (frame.phase === 'execute' && frame.args[0] !== 'exec') return invalid();
          if (frame.replacement !== undefined && (frame.replacement !== true || frame.debugged !== true ||
            !value.frames.slice(0, index).some(entry => entry.kind === 'background' && record(entry.substitution)) ||
            index > scope && !processTailEnvironment(program, task as unknown as Snapshot['tasks'][string], index))) return invalid();
          if (frame.replacementScope !== undefined && (!integer(frame.replacementScope) || frame.debugged !== true ||
            subshellTailScope(program, value.frames as Snapshot['frames'], index) !== frame.replacementScope)) return invalid();
          const taskScope = value.frames[scope];
          const first = scope + (task.kind === 'background' ? taskScope?.kind === 'background' && taskScope.foreground === true ? 1 : 2 : 3);
          const outer = value.frames[first];
          const replacementScope = integer(frame.replacementScope) ? value.frames[frame.replacementScope] : undefined;
          const replaced = replacementScope?.kind === 'subshell' ? program[Number(replacementScope.script)]?.lists[Number(replacementScope.list)]?.commands[Number(replacementScope.command)] : undefined;
          const subshellCommand = outer?.kind === 'subshell' && program[Number(outer.script)]?.lists[Number(outer.list)]?.commands.length === 1 && subshellReplacesCommand(program,
            program[Number(outer.script)]?.lists[Number(outer.list)]?.commands[Number(outer.command)], replaced ?? command);
          const wholeCommand = frame.external === true && id !== '0' &&
            (processReplacesCommand(program, task as unknown as Snapshot['tasks'][string], index) || functionReplacesCommand(program, task as unknown as Snapshot['tasks'][string], index) ||
              subshellCommand || (task.kind === 'pipeline' || taskScope?.kind === 'background' && taskScope.foreground === true || list.commands.length === 1) &&
              index === first + Number(parent.kind === 'redirect'));
          if (frame.close !== undefined && (frame.phase !== 'execute' && !(frame.phase === 'invoke' && (record(frame.exec) || wholeCommand) && record(frame.invocation) && frame.invocation.started === false) ||
            id === '0' || typeof frame.close !== 'string' || !strings(task.endpoints) || !task.endpoints.includes(frame.close) ||
            frame.phase === 'execute' && Object.values(task.fds as object).includes(frame.close))) return invalid();
          let invoked = 0;
          if (frame.exec !== undefined) {
            if (frame.args[0] !== 'exec' || frame.phase !== 'invoke' || !record(frame.exec) || !traps(frame.exec.traps) || typeof frame.exec.exitTrapFired !== 'boolean') return invalid();
            const options = parseExec(frame.args, () => {});
            if ('error' in options || options.index === frame.args.length || options.index !== frame.exec.index || options.clear !== frame.exec.clear ||
              !shellValue(frame.exec.argv0) || !equalValues(options.argv0!, frame.exec.argv0)) return invalid();
            invoked = options.index;
          }
          if (frame.phase === 'invoke') {
            const invocation = frame.invocation, name = frame.args[invoked];
            if (typeof name !== 'string' || frame.external === false && !hostedBuiltinNames.has(name) || !record(invocation) || typeof invocation.id !== 'string' || invocation.id.length !== 36 ||
              invocation.id.split('-').map(part => part.length).join(',') !== '8,4,4,4,12' ||
              [...invocation.id].some(character => character !== '-' && !'0123456789abcdef'.includes(character)) ||
              ownedInvocations.has(invocation.id) || !record(invocation.checkpoint) || !Array.isArray(invocation.announced) ||
              !invocation.announced.every(integer) || new Set(invocation.announced).size !== invocation.announced.length) return invalid();
            ownedInvocations.add(invocation.id);
            const context = invocation.context;
            if (!record(context) || !integer(context.umask) || context.umask > 0o777 || typeof context.cwd !== 'string' || !context.cwd.startsWith('/') || context.cwd.includes('\0') ||
              !Array.isArray(context.env) || !context.env.every(entry => record(entry) && Object.keys(entry).length === 2 && shellValue(entry.name) && indexValue(entry.name, '=') < 0 && indexValue(entry.name, '\0') < 0 && shellValue(entry.value)) || !fds(context.fds) ||
              frame.close !== undefined && Object.values(context.fds).includes(String(frame.close))) return invalid();
            const receipt = invocation.checkpoint;
            if (!integer(receipt.issued) || !integer(receipt.completed) || !Array.isArray(receipt.requests) || receipt.issued - receipt.completed !== receipt.requests.length ||
              !Array.isArray(receipt.handles) || receipt.handles.length > receipt.completed) return invalid();
            if (typeof invocation.started !== 'boolean' || !invocation.started && (receipt.issued !== 0 || invocation.announced.length !== 0 || receipt.handles.length !== 0)) return invalid();
            const handles = new Map<number, { fd: number; mode: string }>();
            for (const handle of receipt.handles) {
              if (!record(handle) || !integer(handle.id) || handle.id >= receipt.issued || handles.has(handle.id) || !integer(handle.fd) || !['r', 'w', 'rw'].includes(String(handle.mode))) return invalid();
              const description = descriptions[context.fds[String(handle.fd)]!];
              if (!record(description) || description.kind !== 'pipe') return invalid();
              handles.set(handle.id, { fd: handle.fd, mode: String(handle.mode) }); pendingOperations++;
              for (const mode of handle.mode === 'rw' ? ['r', 'w'] : [handle.mode]) {
                const endpoint = String(description.pipe) + ':' + mode;
                endpoints.set(endpoint, (endpoints.get(endpoint) ?? 0) + 1);
              }
            }
            const ids = new Set<number>();
            const closing = new Map<number, number>();
            for (const request of receipt.requests) {
              if (!record(request) || !integer(request.id) || request.id >= receipt.issued || ids.has(request.id) || handles.has(request.id)) return invalid();
              ids.add(request.id); if (request.kind !== 'close') pendingOperations++;
              const handle = integer(request.handle) ? handles.get(request.handle) : undefined;
              if (request.handle !== undefined && (!handle || !integer(request.handle) || request.handle >= request.id || request.fd !== undefined)) return invalid();
              if (request.kind === 'write') {
                if (handle ? handle.mode === 'r' : !integer(request.fd)) return invalid();
                if (!bytes(request.bytes) || !integer(request.offset) || request.offset > (request.bytes as number[]).length ||
                  typeof request.charged !== 'boolean' || !request.charged && request.offset !== 0) return invalid();
                const descriptor = context.fds[String(handle?.fd ?? request.fd)], description = descriptions[descriptor!];
                if (record(description) && description.kind === 'file') {
                  const owner = String(invocation.id) + ':' + request.id;
                  if (writeOwners.has(owner)) return invalid();
                  writeOwners.set(owner, { descriptor: descriptor!, bytes: request.bytes as number[], offset: request.offset as number, ready: request.charged === true });
                }
                pendingBytes += (request.bytes as number[]).length;
              } else if (request.kind === 'read') {
                if (handle ? handle.mode === 'w' || !integer(request.size) : (request.fd !== undefined || request.size !== undefined) && (!integer(request.fd) || !integer(request.size))) return invalid();
              } else if (request.kind === 'open') {
                if (!integer(request.fd) || request.handle !== undefined || !['r', 'w', 'rw'].includes(String(request.mode))) return invalid();
                const description = descriptions[context.fds[String(request.fd)]!];
                if (!record(description) || description.kind !== 'pipe') return invalid();
              } else if (request.kind === 'close') {
                if (!handle || !integer(request.handle) || closing.has(request.handle)) return invalid();
                closing.set(request.handle, request.id);
              } else return invalid();
            }
            if (receipt.requests.some(request => (request.kind === 'read' || request.kind === 'write') &&
              closing.has(request.handle) && request.id > closing.get(request.handle)!)) return invalid();
            if (invocation.announced.some(id => !ids.has(id))) return invalid();
          } else if (frame.invocation !== undefined) return invalid();
          const firstArgument = command.words.findIndex(word => word.assignment === null);
          const end = firstArgument < 0 ? command.words.length : firstArgument;
          if (frame.phase === 'arguments' ? frame.word < end || Object.keys(frame.assignments as object).length !== 0 || frame.word === end && frame.args.length !== 0
            : frame.phase === 'assignments' ? frame.word > end : frame.word !== end) return invalid();
          const assignmentEnd = Number(frame.word) + (frame.phase === 'assignments' && command.words[Number(frame.word)]?.array ? 1 : 0);
          const targets = frame.assignmentTargets, frames = value.frames;
          if (targets !== undefined && (!Array.isArray(targets) || targets.length > assignmentEnd || targets.some((target, index) =>
            !record(target) || !integer(target.word) || target.word >= assignmentEnd || typeof target.name !== 'string' || !storedName(target.name) ||
            command.words[target.word]?.assignment === null || target.local !== undefined && (!integer(target.local) || !record(frames[target.local]?.locals) || !Object.hasOwn(frames[target.local]!.locals as object, target.name)) || index > 0 && target.word <= targets[index - 1].word))) return invalid();
          if (frame.phase !== 'arguments' && Object.keys(frame.assignments as object).some(name =>
            !command.words.slice(0, assignmentEnd).some(word => word.assignment === name || word.assignment === name + '+') &&
            !(targets as { name: string }[] | undefined)?.some(target => target.name === name))) return invalid();
        }
      }
    }
  }
  if (calls.filter(frame => frame.kind === 'source' ? frame.phase !== 'read' : frame.phase !== 'enter').length >
    Math.min(Number(value.limits.maxCallDepth ?? Infinity), limits.maxCallDepth ?? Infinity)) return invalid();
  }
  const jobOwners = new Map<string, Snapshot['jobs'][number]>();
  const checkInheritedJobs = (environment: Record<string, unknown>, origin: Snapshot['jobs']): void => {
    const inherited = environment.inheritedJobs as Snapshot['inheritedJobs'];
    if (inherited.length !== origin.length) return invalid();
    for (const job of inherited) {
      const original = origin.find(candidate => candidate.id === job.id);
      if (!original || job.script !== original.script || job.list !== original.list || job.command !== original.command || job.number !== original.number || job.controlled !== original.controlled || !original.listed && job.listed ||
        job.observation === undefined && job.status !== null && (job.status !== original.status || job.completed !== original.completed)) return invalid();
      if (job.processes?.some((process, index) => process.id !== original.processes?.[index]?.id || process.status !== null && process.status !== original.processes?.[index]?.status)) return invalid();
    }
  };
  for (const [owner, task] of [['0', root], ...taskEntries] as [string, Record<string, unknown>][]) {
    const environments: Record<string, unknown>[] = [task];
    const scope = task === root ? -1 : Number(task.scope);
    let inheritedOrigin: Snapshot['jobs'] = [];
    for (const entry of (task.frames as Record<string, unknown>[]).slice(scope + 1)) {
      if ((entry.kind === 'subshell' || entry.kind === 'substitution') && (entry.phase === 'body' || entry.phase === 'finish') && entry.saved !== null) {
        const saved = entry.saved as Record<string, unknown>;
        checkInheritedJobs(saved, inheritedOrigin);
        inheritedOrigin = entry.kind === 'substitution' ? [...saved.inheritedJobs as Snapshot['jobs'], ...saved.jobs as Snapshot['jobs']] : [];
        environments.push(saved);
      }
    }
    checkInheritedJobs(task, inheritedOrigin);
    const ownerFrames = (task.frames as Snapshot['frames']).slice(scope + 1);
    for (const environment of environments) for (const job of environment.jobs as Snapshot['jobs']) {
      if (job.coprocess && !job.coprocess.ready && !ownerFrames.some(frame => frame.kind === 'coproc' && frame.child === job.id)) return invalid();
      if (jobOwners.has(job.id)) return invalid();
      jobOwners.set(job.id, job);
      if (job.lastpipe) {
        const parent = owner === '0' ? root : (root.tasks as Record<string, unknown>)[owner];
        if (!record(parent) || !Array.isArray(parent.frames)) return invalid();
        const join = (parent.frames as Snapshot['frames']).slice(owner === '0' ? 0 : Number(parent.scope) + 1)
          .find(frame => frame.kind === 'pipeline-join' && frame.last && frame.stages[0]?.id === job.id) ??
          (root.detachedPipelines as Snapshot['detachedPipelines']).find(entry => entry.owner === owner && entry.frame.stages[0]?.id === job.id)?.frame;
        if (job.status === null && !join || join && (join.kind !== 'pipeline-join' || !join.last || join.script !== job.script || join.list !== job.list || join.command !== job.command ||
          join.stages.length !== job.processes!.length || join.stages.some((stage, index) => stage.id !== job.processes![index]!.id || stage.status !== job.processes![index]!.status))) return invalid();
        if (job.status === null ? job.processes!.every(process => process.status !== null) : job.processes!.some(process => process.status === null)) return invalid();
        for (const [index, process] of job.processes!.entries()) {
          const task = (root.tasks as Record<string, unknown>)[process.id];
          if (process.status === null ? !record(task) || task.kind !== 'pipeline' || task.parent !== owner || !Array.isArray(task.frames) : task !== undefined) return invalid();
          if (record(task)) {
            const frame = (task.frames as Snapshot['frames'])[Number(task.scope)];
            if (frame?.kind !== 'pipeline' || frame.script !== job.script || frame.list !== job.list || frame.command !== job.command || frame.index !== index ||
              process.stopped !== task.stopped || process.signal && (!['leave', 'close'].includes(frame.phase) || task.status !== 128 + signalNumbers[process.signal])) return invalid();
          } else if (process.stopped !== undefined) return invalid();
        }
        const stopped = job.processes!.every(process => process.status !== null || process.stopped) ? job.processes!.find(process => process.stopped)?.stopped : undefined;
        if (job.stopped?.signal !== stopped) return invalid();
        continue;
      }
      const task = (root.tasks as Record<string, unknown>)[job.id];
      if (job.status === null ? !record(task) || task.kind !== 'background' || task.parent !== owner : task !== undefined) return invalid();
      if (record(task)) {
        for (const process of job.processes ?? []) {
          const stage = (root.tasks as Record<string, unknown>)[process.id];
          if (process.stopped !== (record(stage) ? stage.stopped : undefined)) return invalid();
          if (process.signal && process.status === null) {
            const scope = record(stage) && Array.isArray(stage.frames) ? stage.frames[Number(stage.scope)] : undefined;
            if (!record(stage) || !record(scope) || scope.kind !== 'pipeline' || !['leave', 'close'].includes(String(scope.phase)) || stage.status !== 128 + signalNumbers[process.signal]) return invalid();
          }
        }
        const stopped = task.stopped ?? (job.processes?.every(process => process.status !== null || process.stopped) ? job.processes.find(process => process.stopped)?.stopped : undefined);
        if (job.stopped?.signal !== stopped) return invalid();
        const frame = (task.frames as Record<string, unknown>[])[Number(task.scope)];
        if (frame?.script !== job.script || frame.list !== job.list || (frame.foreground || frame.substitution || frame.coprocess ? frame.command : undefined) !== job.command || (record(frame.substitution) ? frame.substitution.body : undefined) !== job.substitution || !record(frame.saved) || (frame.substitution ? false : frame.saved.jobControl) !== job.controlled) return invalid();
        if (job.processes) {
          const join = (task.frames as Snapshot['frames']).slice(Number(task.scope) + 1).find(frame => frame.kind === 'pipeline-join' && frame.script === job.script && frame.list === job.list && frame.command === (job.command ?? 0));
          if (join?.kind === 'pipeline-join' && job.processes.some((process, index) => process.status !== (join.stages[index]?.status ?? null) || join.stages[index] && process.id !== join.stages[index]!.id)) return invalid();
          if (!join && (task.frames as Snapshot['frames']).slice(Number(task.scope) + 1).some(frame => frame.kind === 'and-or' && frame.command === 0) && job.processes.some(process => process.status !== null)) return invalid();
        }
      }
      else if (job.processes?.some(process => process.status === null)) return invalid();
    }
  }
  const processIds = new Set<string>();
  for (const job of jobOwners.values()) for (const process of job.processes ?? []) {
    if (jobOwners.has(process.id) && !(job.lastpipe && process.id === job.id) || processIds.has(process.id)) return invalid();
    processIds.add(process.id);
  }
  for (const result of waitResults) {
    const retained = jobOwners.get(result.id);
    if (result.inherited ? !retained || (['script', 'list', 'command', 'number', 'controlled'] as const).some(key => result[key] !== retained[key])
      : retained && (result.stopped ? ['script', 'list', 'command', 'number', 'controlled'] as const : ['script', 'list', 'command', 'number', 'controlled', 'status', 'completed'] as const).some(key => result[key] !== retained[key])) return invalid();
    if (retained && result.processes?.some((process, index) => process.id !== retained.processes?.[index]?.id || !result.inherited && !result.stopped && process.status !== retained.processes?.[index]?.status)) return invalid();
  }
  for (const [id, description] of Object.entries(descriptions)) if (record(description) && description.kind === 'file' && record(description.write)) {
    const pending = description.write, owner = writeOwners.get(String(pending.owner));
    if (owner && (owner.descriptor !== id || !owner.ready || owner.offset + (pending.bytes as number[]).length > owner.bytes.length ||
      !(pending.bytes as number[]).every((byte, index) => byte === owner.bytes[owner.offset + index]))) return invalid();
  }
  if (Object.keys(root.predicateChecks as object).some(id => !predicateCheckOwners.has(id))) return invalid();
  if (Object.keys(root.directoryChecks as object).some(id => !directoryCheckOwners.has(id))) return invalid();
  if (Object.keys(root.globStats as object).some(id => !globStatOwners.has(id)) || Object.keys(root.descriptorResolutions as object).some(id => !descriptorResolutionOwners.has(id))) return invalid();
  if (Object.keys(root.openings as object).some(id => !openingOwners.has(id)) || Object.keys(root.directoryOpenings as object).some(id => !directoryOpeningOwners.has(id))) return invalid();
  if (taskEntries.some(([id]) => !ownedTasks.has(id)) || pendingBytes !== root.pendingBytes || pendingOperations !== root.pendingOperations) return invalid();
  for (const [id, pipe] of Object.entries(root.pipes as Record<string, { readers: number; writers: number }>)) {
    if (pipe.readers !== (endpoints.get(id + ':r') ?? 0) || pipe.writers !== (endpoints.get(id + ':w') ?? 0)) return invalid();
  }
  for (const [id, description] of Object.entries(descriptions)) {
    if (record(description) && description.kind === 'pipe' && description.mode === 'rw' && ownedDescriptions.has(String(description.pipe) + ':r') && ownedDescriptions.has(String(description.pipe) + ':w')) ownedDescriptions.add(id);
    if (record(description) && (description.kind === "file" || description.kind === "capture" || description.kind === "pipe" || description.kind === "document") && !ownedDescriptions.has(id)) return invalid();
  }
  const state = value as unknown as Snapshot;
  const referencedFiles = descriptorReferences(state), closingFiles = new Set(state.retained.filter(id => !referencedFiles.has(id)));
  for (const task of [state, ...Object.values(state.tasks)]) for (const frame of task.frames.slice(('scope' in task ? task.scope : -1) + 1)) {
    if (frame.kind === 'redirect' && frame.phase === 'release') closingFiles.add(frame.resources.at(-1)!);
    if (frame.kind === 'source' && frame.phase === 'release' && frame.loading) closingFiles.add(frame.loading.descriptor);
    if (frame.kind === 'prompt' && frame.loading?.phase === 'release') closingFiles.add(frame.loading.descriptor);
    if (frame.kind === 'script' && frame.catalogue?.phase === 'release') closingFiles.add(frame.catalogue.descriptor);
    if (frame.kind === 'source' && frame.stream?.translationRequest?.catalogue?.phase === 'release') closingFiles.add(frame.stream.translationRequest.catalogue.descriptor);
  }
  for (const [id, description] of Object.entries(state.descriptions)) if (description.kind === 'file' && description.close !== undefined && !closingFiles.has(id)) return invalid();
  for (const [id, task] of Object.entries(state.tasks)) for (const frame of task.frames.slice(task.scope + 1)) {
    if (frame.kind === 'pipeline-join' && frame.close !== undefined) {
      const job = jobOwners.get(id);
      if (!job?.processes || job.lastpipe || job.script !== frame.script || job.list !== frame.list || (job.command ?? 0) !== frame.command) return invalid();
    }
    if ((frame.kind === 'simple' || frame.kind === 'redirect') && frame.close !== undefined) {
      const fds = frame.kind === 'simple' && frame.phase === 'invoke' ? frame.invocation!.context.fds : task.fds;
      if (pipeEndpoints(state, Object.values(fds)).has(frame.close)) return invalid();
    }
  }
  if (state.closing !== null && descriptorReferences(state).has(state.closing)) return invalid();
  if (state.closingEndpoint !== null) {
    const entry = state.retainedEndpoints[state.closingEndpoint]!;
    if (taskDescriptorReferences(state, entry.owner).has(entry.descriptor)) return invalid();
  }
  for (const name of ["maxCommands", "maxOutputBytes", "maxSyntaxDepth", "maxLoopIterations", "maxCallDepth", "maxInputBytes", "maxPipelineBytes", "maxHereDocumentBytes", "maxPatternSteps", "maxReadBytes", "maxArithmeticSteps", "maxArithmeticDepth", "maxGlobEntries", "maxGlobBytes", "maxTasks", "maxJobs", "maxPendingBytes", "maxPendingOperations"] as const) {
    const requested = limits[name];
    const saved = state.limits[name];
    if (requested !== undefined) state.limits[name] = saved === undefined ? requested : Math.min(requested, saved);
  }
  if (Object.values(state.descriptions).some(description => description.kind === "input" && description.position > state.inputBytes) ||
    state.limits.maxCommands !== undefined && state.commands > state.limits.maxCommands ||
    state.limits.maxLoopIterations !== undefined && state.iterations > state.limits.maxLoopIterations ||
    state.limits.maxOutputBytes !== undefined && state.outputBytes > state.limits.maxOutputBytes ||
    state.arithmeticSteps > state.limits.maxArithmeticSteps! ||
    state.globEntries > state.limits.maxGlobEntries! || state.globBytes > state.limits.maxGlobBytes! ||
    state.limits.maxInputBytes !== undefined && state.inputBytes > state.limits.maxInputBytes ||
    state.patternSteps > state.limits.maxPatternSteps! ||
    [state, ...Object.values(state.tasks)].some(task => task.frames.some(frame => frame.kind === 'printf' && frame.bytes > state.limits.maxReadBytes!) || task.frames.reduce((sum, frame) => sum + (frame.kind === 'printf' ? frame.output.length : frame.kind === "read" || frame.kind === 'mapfile' ? frame.bytes.length : frame.kind === 'source' && frame.stream ? frame.stream.bytes.length : 0), 0) > state.limits.maxReadBytes!) ||
    Object.keys(state.tasks).length > state.limits.maxTasks! || state.pendingBytes > state.limits.maxPendingBytes! || state.pendingOperations > state.limits.maxPendingOperations! ||
    Object.values(state.descriptions).reduce((sum, description) => sum + (description.kind === "document" ? description.bytes.length : 0), 0) > state.limits.maxHereDocumentBytes! ||
    state.outputBytes < state.stdout.length + state.stderr.length + Object.values(state.descriptions).reduce((sum, description) => sum + (description.kind === "capture" ? description.bytes.length : 0), 0)) return invalid();
  return state;
}
