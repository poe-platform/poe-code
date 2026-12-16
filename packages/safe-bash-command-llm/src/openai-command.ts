import type { CommandContext } from 'safe-bash-contracts';
import { createLlmConfiguration } from './configuration.js';
import { loadLlmHelp } from './help-text.js';
import { referenceJson } from './reference-json.js';
import { waitForSource } from './request-source.js';

export async function openAiCommand(
  context: CommandContext, tokens: readonly string[], emit: (text: string) => Promise<void>,
  diagnostic: (text: string) => Promise<void>, step: () => Promise<void>,
  admit: (size: number) => void, maxConfigurationBytes?: number,
): Promise<number> {
  const fail = async (message: string, models = false): Promise<number> => {
    const command = models ? 'llm openai models' : 'llm openai';
    await diagnostic(`Usage: ${command} ${models ? '[OPTIONS]' : '[OPTIONS] COMMAND [ARGS]...'}\nTry '${command} -h' for help.\n\nError: ${message}\n`);
    return 2;
  };
  if (!tokens.length || tokens[0] === '--help' || tokens[0] === '-h') {
    await emit(await loadLlmHelp('openai'));
    return tokens.length ? 0 : 2;
  }
  if (tokens[0] !== 'models') return fail(tokens[0]!.startsWith('-') ? `No such option: ${tokens[0]}` : `No such command '${tokens[0]}'.`);
  let json = false, key: string | undefined, help = false, ended = false;
  const operands: string[] = [];
  for (let index = 1; index < tokens.length; index++) {
    await step();
    const token = tokens[index]!;
    if (ended) operands.push(token);
    else if (token === '--') ended = true;
    else if (token === '--help' || token === '-h') help = true;
    else if (token === '--json') json = true;
    else if (token === '--key') {
      key = tokens[++index];
      if (key === undefined) return fail("Option '--key' requires an argument.", true);
    } else if (token.startsWith('--key=')) key = token.slice(6);
    else if (token.startsWith('-')) return fail(`No such option: ${token}`, true);
    else operands.push(token);
  }
  if (help) { await emit(await loadLlmHelp('openai-models')); return 0; }
  if (operands.length) return fail(`Got unexpected extra argument${operands.length === 1 ? '' : 's'} (${operands.join(' ')})`, true);
  const fetch = context.capabilities?.fetch;
  if (!fetch) throw new Error('Error: OpenAI model listing requires host-provided fetch');
  const configuration = createLlmConfiguration(context, maxConfigurationBytes, { admitBytes: admit });
  const apiKey = key === undefined ? (await configuration.keys()).openai ?? context.env.OPENAI_API_KEY : await configuration.resolveKey(key);
  const { signal } = context;
  let response: Response | undefined, reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let closed = false, cancellation: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closed = true;
    if (!response) return Promise.resolve();
    return cancellation ??= Promise.resolve().then(() => reader ? reader.cancel() : response!.body?.cancel());
  };
  const abort = (): void => { void close().catch(() => undefined); };
  signal.addEventListener('abort', abort, { once: true });
  let text = '';
  try {
    await waitForSource(() => fetch('https://api.openai.com/v1/models', {
      method: 'GET', redirect: 'manual', signal,
      headers: { Authorization: `Bearer ${apiKey ?? 'None'}` },
    }).then(value => {
      response = value;
      if (closed || signal.aborted) void close().catch(() => undefined);
      return value;
    }), signal);
    signal.throwIfAborted();
    reader = response!.body?.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    while (reader) {
      await step();
      const chunk = await waitForSource(() => reader!.read(), signal);
      if (chunk.done) break;
      admit(chunk.value.byteLength);
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
    if (response!.status !== 200) throw new Error(`Error: Error ${response!.status} from OpenAI API: ${text}`);
  } finally {
    signal.removeEventListener('abort', abort);
    const cleanup = close();
    if (signal.aborted) void cleanup.catch(() => undefined);
    else await cleanup;
    reader?.releaseLock();
  }
  const data: unknown = (JSON.parse(text) as { data?: unknown }).data;
  if (!Array.isArray(data)) throw new Error('Error: OpenAI response must contain a data array');
  if (json) {
    const decoder = new TextDecoder();
    for await (const bytes of referenceJson(data, signal, 4)) await emit(decoder.decode(bytes));
    await emit('\n');
    return 0;
  }
  const rows = [['id', 'owned_by', 'created']];
  const widths = [2, 8, 7];
  for (const model of data) {
    await step();
    if (!model || typeof model.id !== 'string' || typeof model.owned_by !== 'string' || typeof model.created !== 'number') throw new Error('Error: Invalid OpenAI model metadata');
    const iso = new Date(model.created * 1000).toISOString();
    const created = iso.endsWith('.000Z') ? iso.slice(0, -5) + '+00:00' : iso.slice(0, -1) + '000+00:00';
    const row = [model.id, model.owned_by, created];
    for (let index = 0; index < row.length; index++) widths[index] = Math.max(widths[index]!, Array.from(row[index]!).length);
    rows.push(row);
  }
  for (const row of rows) {
    await step();
    await emit(row.map((value, index) => value + ' '.repeat(widths[index]! - Array.from(value).length)).join('    ') + '\n');
  }
  return 0;
}
