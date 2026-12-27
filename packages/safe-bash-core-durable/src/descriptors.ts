import type { Snapshot } from './machine.js';
import type { Command, Script } from './parse.js';
import type { Value } from './value.js';

/** A sole external command replaces these explicit subshells without a waiting shell. */
export function subshellReplacesCommand(program: Script[], outer: Command | undefined, command: Command): boolean {
  while (outer?.kind === 'subshell') {
    if (outer === command) return true;
    const body = program[outer.body];
    if (!body || body.lists.length !== 1 || body.lists[0]!.background || body.lists[0]!.commands.length !== 1) return false;
    outer = body.lists[0]!.commands[0];
    if (outer === command) return !command.negate;
    // A nested inversion needs a waiting shell; the outer job already owns its status.
    if (outer?.negate) return false;
  }
  return false;
}

/** Direct terminal commands select their replaced subshell before DEBUG. */
export function subshellTailScope(program: Script[], frames: Snapshot['frames'], index: number): number | null {
  const frame = frames[index], script = frames[index - 2], list = frames[index - 1];
  if (frame?.kind !== 'simple' && frame?.kind !== 'subshell' || script?.kind !== 'script' || list?.kind !== 'and-or' || frame.script !== script.script || list.script !== script.script || frame.list !== list.list) return null;
  const scope = index - (frames[index - 3]?.kind === 'subshell-body' ? 5 : 3), owner = frames[scope];
  if (owner?.kind !== 'subshell' || owner.phase !== 'body' || owner.externalRedirection || owner.redirectionOnly) return null;
  const outer = program[owner.script]?.lists[owner.list]?.commands[owner.command];
  const body = program[frame.script], commands = body?.lists[frame.list], command = commands?.commands[frame.command];
  if (outer?.kind !== 'subshell' || outer.body !== frame.script || !body || !commands || command?.kind !== 'simple' && command?.kind !== 'subshell' || command.negate ||
    command.kind === 'simple' && command.redirects.length && !(frame.kind === 'subshell' && frame.externalRedirection && body.lists.length === 1 && commands.commands.length === 1) ||
    script.list !== body.lists.length || frame.list !== body.lists.length - 1 || frame.command !== commands.commands.length - 1 || commands.background ||
    command.kind === 'subshell' && (body.lists.length !== 1 || commands.commands.length !== 1)) return null;
  return scope;
}

/** A sole explicit subshell body defers inversion until shell completion. */
export function subshellInvertsBody(program: Script[], frames: Snapshot['frames'], script: number): boolean {
  const body = program[script];
  if (body?.lists.length !== 1 || body.lists[0]!.background || body.lists[0]!.commands.length !== 1 || !body.lists[0]!.commands[0]!.negate) return false;
  return frames.some(frame => {
    if (frame.kind !== 'subshell' || frame.phase !== 'body' || frame.externalRedirection || frame.redirectionOnly) return false;
    const command = program[frame.script]?.lists[frame.list]?.commands[frame.command];
    return command?.kind === 'subshell' && command.body === script;
  });
}

/** Environment selected by a final direct process-substitution command. */
export function processTailEnvironment(program: Script[], task: Snapshot['tasks'][string], index: number): Pick<Snapshot, 'traps'> | null {
  const scope = task.frames[task.scope], script = task.frames[task.scope + 1], list = task.frames[task.scope + 2], frame = task.frames[index];
  const externalScope = frame?.kind === 'subshell' && frame.externalRedirection;
  if (scope?.kind !== 'background' || !scope.substitution || script?.kind !== 'script' || list?.kind !== 'and-or' || frame?.kind !== 'simple' && frame?.kind !== 'call' && !externalScope ||
    frame.script !== script.script || list.script !== script.script || frame.list !== list.list) return null;
  const wrapper = task.frames[task.scope + 3];
  const redirected = wrapper?.kind === 'subshell' && wrapper.externalRedirection ? wrapper.saved : null;
  if (index !== task.scope + (externalScope ? frame.phase === 'enter' || frame.phase === 'start' ? 5 : 3 : redirected ? 5 : wrapper?.kind === 'redirect' ? 4 : 3) || !externalScope && redirected && task.frames[index - 1]?.kind !== 'redirect') return null;
  const body = program[script.script]!, commands = body.lists[frame.list]!, command = commands.commands[frame.command]!;
  const end = program[scope.substitution.body]?.backtick?.offsets.at(-1);
  if (body.error || body.next !== undefined && (end === undefined || body.next < end) || script.list !== body.lists.length ||
    frame.list !== body.lists.length - 1 || commands.background || frame.command !== commands.commands.length - 1 || command.negate) return null;
  return redirected ?? task;
}

/** The final direct command of a process substitution can replace its shell. */
export function processReplacesCommand(program: Script[], task: Snapshot['tasks'][string], index: number): boolean {
  const frame = task.frames[index];
  return frame?.kind === 'simple' && frame.replacement === true && processTailEnvironment(program, task, index) !== null;
}

export function processTrapsAllowReplacement(traps: Snapshot['traps']): boolean {
  return !Object.entries(traps).some(([name, trap]) => name === 'EXIT' || name === 'ERR' || name !== 'DEBUG' && name !== 'RETURN' && trap.source.length > 0);
}

/** A function's terminal replacement is selected before its body can install traps. */
export function functionReplacesCommand(program: Script[], task: Snapshot['tasks'][string], index: number): boolean {
  const callIndex = task.frames.findLastIndex((frame, position) => position < index && position > task.scope && frame.kind === 'call');
  const call = task.frames[callIndex], frame = task.frames[index];
  if (call?.kind !== 'call' || !call.replacement) return false;
  const group = program[call.body]?.functionBody;
  if (group?.kind !== 'group') return false;
  const base = callIndex + (group.body === call.body ? 0 : 4), script = task.frames[base + 1], list = task.frames[base + 2];
  if (base !== callIndex && (task.frames[base]?.kind !== 'group' || task.frames[base]?.script !== call.body || task.frames[base - 1]?.kind !== 'redirect')) return false;
  const externalScope = frame?.kind === 'subshell' && frame.externalRedirection;
  if (script?.kind !== 'script' || list?.kind !== 'and-or' || frame?.kind !== 'simple' && frame?.kind !== 'call' && !externalScope ||
    frame.script !== group.body || script.script !== group.body || list.script !== group.body || list.list !== frame.list) return false;
  const wrapper = task.frames[base + 3];
  const redirected = wrapper?.kind === 'subshell' && wrapper.externalRedirection;
  if (index !== base + (externalScope ? frame.phase === 'enter' || frame.phase === 'start' ? 5 : 3 : redirected ? 5 : wrapper?.kind === 'redirect' ? 4 : 3) || !externalScope && redirected && task.frames[index - 1]?.kind !== 'redirect') return false;
  const body = program[group.body]!, commands = body.lists[frame.list]!;
  return script.list === body.lists.length && frame.list === body.lists.length - 1 && frame.command === commands.commands.length - 1 &&
    !commands.background && !commands.commands[frame.command]!.negate;
}

/** Descriptor index in a resolved shell pseudo-path. */
export function descriptorPath(path: Value): number | null {
  if (path === '/dev/stdin') return 0;
  if (path === '/dev/stdout') return 1;
  if (path === '/dev/stderr') return 2;
  const suffix = typeof path === 'string' && path.startsWith('/dev/fd/') ? path.slice(8) : '';
  return suffix.length && [...suffix].every(character => character >= '0' && character <= '9') ? Number(suffix) : null;
}

/** Canonical reader/writer endpoints referenced by descriptor bindings. */
export function pipeEndpoints(state: Snapshot, descriptors: Iterable<string>): Set<string> {
  const endpoints = new Set<string>();
  for (const id of descriptors) {
    const description = state.descriptions[id];
    if (description?.kind !== 'pipe') continue;
    if (description.mode !== 'w') endpoints.add(description.pipe + ':r');
    if (description.mode !== 'r') endpoints.add(description.pipe + ':w');
  }
  return endpoints;
}

/** Every table that can still supply a descriptor to an executing shell frame. */
export function descriptorReferences(state: Snapshot): Set<string> {
  const references = new Set<string>();
  const table = (fds: Record<string, string>): void => { for (const id of Object.values(fds)) references.add(id); };
  for (const [id, opening] of Object.entries(state.openings)) {
    if (opening.descriptor !== null) references.add(opening.descriptor);
    if (opening.phase === 'done' && opening.error === null) references.add(id);
  }
  for (const task of [state, ...Object.values(state.tasks)]) {
    table(task.fds);
    for (const frame of task.frames) {
      if (frame.kind === 'pipeline-join' && frame.last?.stdin) references.add(frame.last.stdin);
      else if (frame.kind === 'redirect') table(frame.saved);
      else if ((frame.kind === 'subshell' || frame.kind === 'substitution' || frame.kind === 'pipeline' || frame.kind === 'background') && frame.saved) table(frame.saved.fds);
      else if (frame.kind === 'unwind' && frame.cleanup) { table(frame.cleanup.fds); table(frame.cleanup.saved); }
      else if (frame.kind === 'simple' && frame.invocation) table(frame.invocation.context.fds);
      else if (frame.kind === 'source') { if (frame.stream) references.add(frame.stream.descriptor); if (frame.loading) references.add(frame.loading.descriptor); if (frame.stream?.translationRequest?.catalogue) references.add(frame.stream.translationRequest.catalogue.descriptor); }
      else if (frame.kind === 'script' && frame.catalogue) references.add(frame.catalogue.descriptor);
      else if (frame.kind === 'prompt' && frame.loading) references.add(frame.loading.descriptor);
      else if (frame.kind === 'read' && frame.probe) references.add(frame.probe.descriptor);
    }
    for (const write of task.writes) references.add(write.descriptor);
  }
  for (const endpoint of pipeEndpoints(state, references)) references.add(endpoint);
  return references;
}

/** References owned by one running task, excluding copied ancestor frames. */
export function taskDescriptorReferences(state: Snapshot, owner: string): Set<string> {
  const task = owner === '0' ? state : state.tasks[owner];
  const references = new Set<string>();
  if (!task) return references;
  const table = (fds: Record<string, string>): void => { for (const id of Object.values(fds)) references.add(id); };
  table(task.fds);
  for (const frame of task.frames.slice(('scope' in task ? task.scope : -1) + 1)) {
    if ((frame.kind === 'source' || frame.kind === 'redirect' || frame.kind === 'prompt' || frame.kind === 'script') && frame.opening) {
      const opening = state.openings[frame.opening.id];
      if (opening?.descriptor) references.add(opening.descriptor);
      if (opening?.phase === 'done' && opening.error === null) references.add(frame.opening.id);
    }
    if (frame.kind === 'pipeline-join' && frame.last?.stdin) references.add(frame.last.stdin);
    else if (frame.kind === 'redirect') {
      table(frame.saved);
    }
    else if ((frame.kind === 'subshell' || frame.kind === 'substitution') && frame.saved) table(frame.saved.fds);
    else if (frame.kind === 'simple' && frame.invocation) table(frame.invocation.context.fds);
    else if (frame.kind === 'source') { if (frame.stream) references.add(frame.stream.descriptor); if (frame.loading) references.add(frame.loading.descriptor); if (frame.stream?.translationRequest?.catalogue) references.add(frame.stream.translationRequest.catalogue.descriptor); }
    else if (frame.kind === 'script' && frame.catalogue) references.add(frame.catalogue.descriptor);
    else if (frame.kind === 'prompt' && frame.loading) references.add(frame.loading.descriptor);
    else if (frame.kind === 'read' && frame.probe) references.add(frame.probe.descriptor);
    else if (frame.kind === 'unwind' && frame.cleanup) { table(frame.cleanup.saved); table(frame.cleanup.fds); }
  }
  for (const write of task.writes) references.add(write.descriptor);
  for (const endpoint of pipeEndpoints(state, references)) references.add(endpoint);
  return references;
}
