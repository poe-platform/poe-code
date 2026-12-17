/** An explicit compatibility failure, rendered as Python usage status 2. */
export class PythonInvocationError extends Error {
  constructor(message: string) { super(message); this.name = 'PythonInvocationError'; }
}

/** Extract native initialization flags without consuming script/module arguments. */
export function parsePythonInvocation(args: readonly string[], env: Readonly<Record<string, string>>): {
  readonly module: {readonly name: string; readonly args: readonly string[]} | undefined;
  readonly startupArgs: string[];
  readonly env: Record<string, string>;
} {
  const startupArgs: string[] = [];
  let informational = false;
  let module: {name: string; args: readonly string[]} | undefined;
  scan: for (let index = 0; index < args.length; index++) {
    const option = args[index]!;
    if (option === '--' || option === '-' || !option.startsWith('-')) break;
    if (['--help', '--help-all', '--help-env', '--help-xoptions'].includes(option)) { informational = true; break; }
    if (option === '--version') { informational = true; continue; }
    if (option.startsWith('--')) throw new PythonInvocationError('unsupported option ' + option);
    for (let offset = 1; offset < option.length; offset++) {
      const flag = option[offset]!;
      if (flag === 'h' || flag === '?') { informational = true; break scan; }
      if (flag === 'V') { informational = true; continue; }
      if ('cmWX'.includes(flag)) {
        const operand = option.slice(offset + 1) || args[++index];
        if (operand === undefined) throw new PythonInvocationError('argument expected for -' + flag);
        if (flag === 'm' && !informational) module = {name: operand, args: args.slice(index + 1)};
        if (flag === 'c' || flag === 'm') break scan;
        // CPython owns -X names, values, and build-specific support.
        if (flag === 'X') startupArgs.push('-X', operand);
        // Warning-as-error can prevent Pyodide bootstrap; apply -W after bootstrap.
        break;
      }
      // -x applies to guest input, never the bootstrap command.
      if (flag === 'x') continue;
      if (!'BEPOusISbdvqR'.includes(flag)) throw new PythonInvocationError('unsupported option -' + flag);
      startupArgs.push('-' + flag);
    }
  }
  if (!informational && !startupArgs.includes('-E') && !startupArgs.includes('-I')) {
    if (env.PYTHONINSPECT) throw new PythonInvocationError('PYTHONINSPECT requires an interactive terminal, which the shell does not expose');
  }
  const runtimeEnv = { ...env };
  // These paths belong to the canonical filesystem, mounted after bootstrap.
  delete runtimeEnv.PYTHONPATH;
  delete runtimeEnv.PYTHONHOME;
  delete runtimeEnv.PYTHONWARNINGS;
  // Pyodide otherwise supplies PYTHONINSPECT=1, including with a -c operand.
  runtimeEnv.PYTHONINSPECT = '';
  // Without a command Pyodide initializes CPython in inspect mode.
  startupArgs.push('-c', '');
  return { startupArgs, env: runtimeEnv, module };
}
