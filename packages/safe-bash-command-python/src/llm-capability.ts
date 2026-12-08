import {openFuseFile} from '@poe-code/safe-fs/runtime-core';
import type { HttpTransport } from "safe-bash-network-engine/types";
import type { CommandContext } from "safe-bash-contracts";
import type { LlmService, LlmServiceModel, LlmServiceRequest, LlmServiceSourceRequest } from "safe-bash-command-llm/service";
import type { LlmOption, LlmInputSource, LlmTool, LlmToolCall, LlmMessage } from "safe-bash-command-llm/types";
import { parseLlmSchemaDsl, createLlmInputBudget, selectLlmModelByQuery, getLlmModelAliases, createLlmConfiguration, createLlmTemplateStore, evaluateLlmTemplate, findExtractedRange, llmTemplateUsesInput, validateLlmTemplateParameters, type LlmTemplateLoader } from 'safe-bash-command-llm';
import { sniffMimeType } from "safe-bash-command-llm/mime";
import { pathOf } from "safe-bash-io-engine/internal";
import type { PythonHostCapability, PythonHostValue } from './host-capabilities.js';
import { createPythonLlmInputs } from './llm-inputs.js';

function record(value: PythonHostValue): {readonly [key:string]:PythonHostValue} {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Expected a structured Python LLM request');
  return value as {readonly [key:string]:PythonHostValue};
}

type PythonLlmContext = Pick<CommandContext, 'fs' | 'cwd' | 'inputBudget'> & Partial<Pick<CommandContext, 'env' | 'capabilities'>> & { readonly fetch?: typeof globalThis.fetch | undefined };

function configurationContext(context: PythonLlmContext, payload: {readonly [key:string]:PythonHostValue}, signal: AbortSignal): Parameters<typeof createLlmTemplateStore>[0] {
  const cwd = payload.cwd === undefined ? context.cwd : payload.cwd;
  if (typeof cwd !== 'string' || !cwd.startsWith('/') || cwd.includes('\0')) throw new TypeError('LLM configuration cwd must be an absolute canonical path');
  const env = {...context.env};
  if (payload.configuration_env !== undefined) {
    for (const [key,value] of Object.entries(record(payload.configuration_env))) {
      if (!['HOME','XDG_CONFIG_HOME','LLM_USER_PATH'].includes(key) || value !== null && typeof value !== 'string') throw new TypeError('Unsupported LLM configuration environment');
      if (value === null) delete env[key];
      else env[key] = value as string;
    }
  }
  return {fs:context.fs,cwd,env,signal,...(context.capabilities ? {capabilities:context.capabilities} : {}),...(context.fetch ? {fetch:context.fetch} : {})};
}

/** Count the wire representation before retaining/serializing host metadata. */
function jsonBytes(value: PythonHostValue, limit: number, failure = 'Python LLM serialized response limit exceeded', countUnlimited = false): number {
  if (limit === Infinity && !countUnlimited) return 0;
  let bytes = 0;
  const ancestors = new Set<object>();
  const add = (size: number): void => {
    if (size > limit - bytes) throw new RangeError(failure);
    bytes += size;
  };
  const string = (text: string): void => {
    add(2);
    if (text.length > limit - bytes) throw new RangeError(failure);
    for (let i = 0; i < text.length; i++) {
      const point = text.codePointAt(i)!;
      if (point > 65535) { add(4); i++; }
      else if (point === 34 || point === 92) add(2);
      else if (point < 32) add([8, 9, 10, 12, 13].includes(point) ? 2 : 6);
      else if (point >= 0xd800 && point <= 0xdfff) add(6);
      else add(point < 128 ? 1 : point < 2048 ? 2 : 3);
    }
  };
  const visit = (item: PythonHostValue): void => {
    if (typeof item === 'string') { string(item); return; }
    if (item === null || typeof item === 'boolean' || typeof item === 'number' && Number.isFinite(item)) {
      add(JSON.stringify(item).length); return;
    }
    if (!item || typeof item !== 'object' || ancestors.has(item)) throw new TypeError('Python LLM response must contain acyclic data');
    ancestors.add(item);
    add(2);
    let entries = 0;
    if (Array.isArray(item)) {
      if (item.length > limit - bytes) throw new RangeError(failure);
      for (let i = 0; i < item.length; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(item, String(i));
        if (!descriptor || !('value' in descriptor)) throw new TypeError('Python LLM response must contain data');
        if (entries++) add(1);
        visit(descriptor.value);
      }
    } else {
      for (const key in item) {
        if (!Object.hasOwn(item, key)) continue;
        const descriptor = Object.getOwnPropertyDescriptor(item, key)!;
        if (!('value' in descriptor)) throw new TypeError('Python LLM response must contain data');
        if (entries++) add(1);
        string(key); add(1); visit(descriptor.value);
      }
    }
    ancestors.delete(item);
  };
  visit(value);
  return bytes;
}

function* textFragments(text: string, limit: number): Generator<string> {
  let start = 0, bytes = 0;
  for (let i = 0; i < text.length;) {
    const point = text.codePointAt(i)!;
    const width = point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
    if (width > limit) throw new RangeError('Python LLM stream chunk limit cannot fit a Unicode scalar');
    if (width > limit - bytes) { yield text.slice(start, i); start = i; bytes = 0; }
    bytes += width;
    i += point > 65535 ? 2 : 1;
  }
  if (start < text.length || !text.length) yield text.slice(start);
}

export interface PythonLlmCapabilityOptions {
  /** Explicit host-authorized GET/HEAD transport; no ambient network fallback. */
  readonly attachmentTransport?: HttpTransport;
  readonly maxInputBytes?: number;
  readonly maxBufferedInputBytes?: number;
  readonly maxStreamChunkBytes?: number;
  /** Bounds collected results and text retained by genuine Python Response objects. */
  readonly maxBufferedResponseBytes?: number;
  readonly maxBufferedEvents?: number;
  readonly maxMetadataBytes?: number;
  readonly templateLoaders?: ReadonlyMap<string, LlmTemplateLoader>;
  readonly maxRemoteTemplateBytes?: number;
}

/** Reuses the invocation's authorized service; Python receives only model data. */
export function createPythonLlmCapability(context: PythonLlmContext, service: LlmService, options: PythonLlmCapabilityOptions = {}): PythonHostCapability {
  const inputLimits = {maxInputBytes:options.maxInputBytes ?? Infinity,maxBufferedInputBytes:options.maxBufferedInputBytes ?? Infinity};
  createLlmInputBudget(inputLimits, context.inputBudget);
  const stagedInputs = createPythonLlmInputs(context.fs, Math.min(inputLimits.maxInputBytes, context.inputBudget?.maxBytes ?? Infinity), options.attachmentTransport);
  const chunkBytes = options.maxStreamChunkBytes ?? 16384;
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1) throw new RangeError('Invalid Python LLM stream chunk limit');
  const bufferedLimit = options.maxBufferedResponseBytes ?? Infinity;
  const bufferedInputLimit = options.maxBufferedInputBytes ?? Infinity;
  const eventLimit = options.maxBufferedEvents ?? bufferedLimit;
  const metadataLimit = options.maxMetadataBytes ?? bufferedLimit;
  const maxRemoteBytes = options.maxRemoteTemplateBytes ?? (context.inputBudget?.maxBytes === Infinity ? undefined : context.inputBudget?.maxBytes) ?? 1_048_576;
  if (!Number.isSafeInteger(maxRemoteBytes) || maxRemoteBytes < 1) throw new RangeError('Invalid Python LLM remote template limit');
  const templateLoaderOptions = {maxRemoteBytes:Math.min(maxRemoteBytes,bufferedInputLimit),...(options.templateLoaders ? {loaders:options.templateLoaders} : {})};
  for (const limit of [bufferedInputLimit, bufferedLimit, eventLimit, metadataLimit]) {
    if (limit !== Infinity && (!Number.isSafeInteger(limit) || limit < 1)) throw new RangeError('Invalid Python LLM host limit');
  }
  const prepare = async (value: PythonHostValue, signal: AbortSignal): Promise<(LlmServiceRequest | LlmServiceSourceRequest) & {readonly extract?: 'first' | 'last'}> => {
    const input = createLlmInputBudget(inputLimits, context.inputBudget);
    input.admit(jsonBytes(value, input.remaining(true), 'Python LLM buffered input byte limit exceeded', true), true);
    const admission = { admitText: input.admitText, get maxBytes() { return input.remaining(true); }, admitBytes(size: number) { input.admit(size, true); } };
    const requestLoaders = {...templateLoaderOptions, get maxBytes() { return input.remaining(true); }, admitBytes: admission.admitBytes};
    let payload = record(value);
    const timeout = payload.timeout;
    if (timeout !== undefined && timeout !== null) {
      if (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout <= 0 || timeout * 1000 > 2147483647) throw new RangeError('Invalid LLM timeout');
      signal = AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, Math.ceil(timeout * 1000)))]);
    }
    signal.throwIfAborted();
    const requestContext = configurationContext(context,payload,signal);
    const configuration = createLlmConfiguration(requestContext, undefined, admission);
    if (payload.key !== undefined && payload.key !== null && (typeof payload.key !== 'string' || !payload.key || payload.key.includes('\0'))) throw new TypeError('Invalid LLM key');
    const key = typeof payload.key === 'string' ? await configuration.resolveKey(payload.key) : undefined;
    if (payload.conversation !== undefined && payload.conversation !== null) throw new TypeError('The shared LLM service does not yet support persisted conversation');
    const parameters: Record<string,string> = {};
    for (const [key,item] of Object.entries(record(payload.parameters ?? {}))) {
      if (typeof item !== 'string') throw new TypeError('Template parameters must be strings');
      parameters[key] = item;
    }
    if (payload.template !== undefined && payload.template !== null) {
      if (typeof payload.template !== 'string') throw new TypeError('Template name must be a string');
      const stored = await createLlmTemplateStore(requestContext,requestLoaders).load(payload.template);
      validateLlmTemplateParameters(stored,parameters);
      const input = payload.prompt ?? '';
      if (typeof input !== 'string') throw new TypeError('Invalid LLM text input');
      const usesInput = llmTemplateUsesInput(stored);
      const evaluated = evaluateLlmTemplate(stored,usesInput ? input : '',parameters, admission.admitText);
      const inputs = payload.attachments ?? [];
      if (!Array.isArray(inputs)) throw new TypeError('Expected canonical LLM attachments');
      if (evaluated.prompt && !usesInput && input) admission.admitBytes(1);
      payload = {...payload,
        prompt:evaluated.prompt ? !usesInput && input ? `${evaluated.prompt}\n${input}` : evaluated.prompt : input,
        ...(payload.system === undefined && evaluated.system !== undefined ? {system:evaluated.system} : {}),
        ...(payload.model == null && stored.model !== undefined ? {model:stored.model} : {}),
        options:{...stored.options,...record(payload.options ?? {})},
        ...(payload.schema === undefined && stored.schema_object !== undefined ? {schema:stored.schema_object as PythonHostValue} : {}),
        attachments:[...(stored.attachments ?? []).map(path => ({path})),
          ...inputs.filter(input => record(input).mimeType === undefined),
          ...(stored.attachment_types ?? []).map(item => ({path:item.value,mimeType:item.type})),
          ...inputs.filter(input => record(input).mimeType !== undefined)],
        ...(payload.extract === undefined && payload.extract_last === undefined && (stored.extract_last || stored.extract) ? (stored.extract_last ? {extract_last:true} : {extract:true}) : {}),
      };
    } else if (Object.keys(parameters).length) throw new TypeError('Template parameters require a named template');
    const selected = payload.model ?? await configuration.defaultModel();
    if (selected !== undefined && typeof selected !== 'string') throw new TypeError('Model must be a string');
    const identity = selected === undefined ? undefined : await configuration.resolveAlias(selected);
    if (payload.async !== undefined && typeof payload.async !== 'boolean') throw new TypeError('Invalid LLM async option');
    const mode = payload.async === true ? {async: true} : {};
    const {model} = service.resolve(identity, mode);
    payload = {...payload,model:model.id,options:{...await configuration.modelOptions(model.id),...record(payload.options ?? {})}};
    jsonBytes(payload,bufferedInputLimit,'Python LLM buffered input byte limit exceeded');
    signal.throwIfAborted();
    if (payload.extract !== undefined && typeof payload.extract !== 'boolean' || payload.extract_last !== undefined && typeof payload.extract_last !== 'boolean') throw new TypeError('Invalid LLM extract option');
    if (payload.stream !== undefined && typeof payload.stream !== 'boolean') throw new TypeError('Invalid LLM stream option');
    const extract:'first'|'last'|undefined = payload.extract_last ? 'last' : payload.extract ? 'first' : undefined;
    const stream = extract ? false : typeof payload.stream === 'boolean' ? payload.stream : true;
    const limit = payload.max_response_bytes;
    if (limit !== undefined && limit !== null && (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 0)) throw new RangeError('Invalid LLM response limit');
    const attachmentGroups: {mimeType:string;source:LlmInputSource}[][] = [];
    const sources: LlmInputSource[] = [];
    const inputLimit = input.remaining();
    const prefixBytes = input.totalBytes;
    let admitted = 0, consumed = 0;
    const admit = (size: number): void => {
      if (!Number.isSafeInteger(size) || size < 0 || size > inputLimit - admitted) throw new RangeError('LLM input byte limit exceeded');
      admitted += size;
      context.inputBudget?.check(prefixBytes + admitted);
    };
    const consume = (size: number): void => {
      if (size > inputLimit - consumed) throw new RangeError('LLM input byte limit exceeded');
      consumed += size;
      context.inputBudget?.check(prefixBytes + consumed);
    };
    const textSource = (text: string): LlmInputSource => {
      if (typeof text !== 'string') throw new TypeError('Invalid LLM text input');
      // Materialized text was admitted with the serialized request controls.
      const controller = new AbortController();
      const bytes = (async function* () {
        for (const fragment of textFragments(text, 16384)) {
          signal.throwIfAborted(); controller.signal.throwIfAborted();
          const chunk = new TextEncoder().encode(fragment);
          yield chunk;
        }
      })();
      const source = {bytes, async dispose() { controller.abort(); await bytes.return(); }};
      sources.push(source);
      return source;
    };
    const fileSource = async (value: PythonHostValue, sniff = false): Promise<{source:LlmInputSource;mimeType?:string}> => {
      const input = record(value);
      if (Object.keys(input).some(key => key !== 'path' && (key !== 'mimeType' || !sniff))) throw new TypeError('Invalid LLM file source');
      if (typeof input.path !== 'string' || !input.path || input.path.includes('\0') || input.path.includes('://')) throw new TypeError('LLM source requires a canonical filesystem path');
      if (input.mimeType !== undefined && typeof input.mimeType !== 'string') throw new TypeError('Invalid attachment MIME type');
      const path = pathOf(requestContext, input.path);
      const handle = await openFuseFile(context.fs,path,{flag:'r',signal});
      const controller = new AbortController();
      const readSignal = AbortSignal.any([signal, controller.signal]);
      let closing: Promise<void> | undefined;
      const source: LlmInputSource = {bytes:(async function* () {
        for (let offset = 0;;) {
          readSignal.throwIfAborted();
          const chunk = await context.fs.read(handle.ino,handle.fh,BigInt(offset), Math.min(16384, inputLimit - consumed + 1), {signal:readSignal});
          readSignal.throwIfAborted();
          if (!chunk.byteLength) break;
          consume(chunk.byteLength);
          offset += chunk.byteLength;
          yield chunk;
        }
      })(), dispose() { controller.abort(); return closing ??= handle.release(); }};
      sources.push(source);
      const stat = await context.fs.getattr(handle.ino,handle.fh,{signal});
      if(stat.size>BigInt(Number.MAX_SAFE_INTEGER))throw new RangeError('LLM input byte limit exceeded');
      const size=Number(stat.size);
      admit(size);
      let mimeType = input.mimeType as string | undefined;
      if (sniff && mimeType === undefined) {
        const remaining = inputLimit - (admitted - size);
        const prefix = await context.fs.read(handle.ino,handle.fh,0n, Math.min(4096, remaining + 1), {signal});
        if (prefix.byteLength > remaining) throw new RangeError('LLM input byte limit exceeded');
        mimeType = sniffMimeType(path, prefix);
      }
      signal.throwIfAborted();
      return {source,...(mimeType === undefined ? {} : {mimeType})};
    };
    const inputSource = async (value: PythonHostValue): Promise<LlmInputSource> => {
      if (typeof value === 'string') return textSource(value);
      const input = record(value);
      if (!Object.hasOwn(input, 'spool')) return (await fileSource(value)).source;
      if (Object.keys(input).length !== 1) throw new TypeError('Invalid Python LLM input handle');
      const retained = stagedInputs.source(input.spool!, signal);
      sources.push(retained);
      admit(retained.size);
      return {bytes:(async function* () {
        for await (const chunk of retained.bytes) { consume(chunk.byteLength); yield chunk; }
      })(), dispose:retained.dispose};
    };
    if (payload.tools !== undefined && !Array.isArray(payload.tools)) throw new TypeError('Invalid LLM tools');
    // Shared-service validation owns declarative schemas and model admission.
    const tools = payload.tools as unknown as readonly LlmTool[] | undefined;
    const messages = payload.messages === undefined ? undefined : (() => {
      if (!Array.isArray(payload.messages)) throw new TypeError('Invalid LLM messages');
      return payload.messages.map(value => {
        const message = record(value);
        if (!['system','user','assistant','tool'].includes(message.role as string) || message.content === undefined) throw new TypeError('Invalid LLM message');
        return {role:message.role as LlmMessage['role'],content:message.content,attachments:message.attachments ?? [],
          ...(message.toolCalls === undefined ? {} : {toolCalls:message.toolCalls as unknown as readonly LlmToolCall[]}),
          ...(message.toolCallId === undefined ? {} : {toolCallId:message.toolCallId as string})};
      });
    })();
    if ((tools?.length || messages?.some(message => message.role === 'tool' || message.toolCalls?.length)) && !model.capabilities?.includes('tools')) throw new Error(`Model ${model.id} does not support tools`);
    const inputGroups = [payload.attachments ?? [], ...messages?.map(message => message.attachments) ?? []];
    for (const group of inputGroups) if (!Array.isArray(group)) throw new TypeError('Expected canonical LLM attachments');
    const sourceInputs = inputGroups.some(group => (group as readonly PythonHostValue[]).length > 0)
      || typeof (payload.prompt ?? '') !== 'string'
      || payload.system !== undefined && typeof payload.system !== 'string'
      || messages?.some(message => typeof message.content !== 'string');
    try {
      if (sourceInputs) {
        if (!service.streamSources) throw new TypeError('Shared LLM service does not support streamed inputs');
        const {model,provider} = service.resolve(payload.model == null ? undefined : payload.model as string, mode);
        if (!provider.completeSources || model.inputSources === false) throw new Error(`Model ${model.id} does not support streamed inputs`);
        for (const inputs of inputGroups) {
          const attachments: {mimeType:string;source:LlmInputSource}[] = [];
          attachmentGroups.push(attachments);
          for (const input of inputs as readonly PythonHostValue[]) {
            const attachment = record(input);
            if (attachment.content !== undefined) {
              const content = attachment.content;
              if (!Array.isArray(content) || !content.every(byte => typeof byte === 'number' && Number.isInteger(byte) && byte >= 0 && byte <= 255)) throw new TypeError('Invalid inline attachment bytes');
              if (attachment.path !== undefined || attachment.url !== undefined || attachment.spool !== undefined) throw new TypeError('Invalid inline attachment location');
              if (attachment.mimeType !== undefined && typeof attachment.mimeType !== 'string') throw new TypeError('Invalid attachment MIME type');
              if (content.length > inputLimit - admitted) throw new RangeError('LLM input byte limit exceeded');
              admitted += content.length;
              context.inputBudget?.check(prefixBytes + admitted);
              const bytes = Uint8Array.from(content as number[]);
              const controller = new AbortController();
              const source: LlmInputSource = {bytes:(async function* () {
                for (let offset = 0; offset < bytes.length; offset += 16384) {
                  signal.throwIfAborted();
                  controller.signal.throwIfAborted();
                  const chunk = bytes.subarray(offset, offset + 16384);
                  if (chunk.byteLength > inputLimit - consumed) throw new RangeError('LLM input byte limit exceeded');
                  consumed += chunk.byteLength;
                  context.inputBudget?.check(prefixBytes + consumed);
                  yield chunk;
                }
              })(), async dispose() { controller.abort(); }};
              sources.push(source);
              attachments.push({mimeType:attachment.mimeType as string | undefined ?? sniffMimeType('', bytes.subarray(0,4096)),source});
              continue;
            }
            if (Object.hasOwn(attachment,'spool')) {
              if (Object.keys(attachment).some(key => key !== 'spool' && key !== 'mimeType') || typeof attachment.mimeType !== 'string') throw new TypeError('Invalid Python LLM attachment input');
              attachments.push({mimeType:attachment.mimeType,source:await inputSource({spool:attachment.spool!})});
            } else {
              const {source,mimeType} = await fileSource(input, true);
              attachments.push({mimeType:mimeType!,source});
            }
          }
        }
        const prompt = await inputSource(payload.prompt ?? '');
        const system = payload.system === undefined ? undefined : await inputSource(payload.system);
        const history: LlmMessage<LlmInputSource, {mimeType:string;source:LlmInputSource}>[] = [];
        for (const message of messages ?? []) {
          history.push({...message,content:await inputSource(message.content),attachments:attachmentGroups[history.length + 1]!});
        }
        return {
          ...mode, prompt,
          ...(payload.model == null ? {} : {model:payload.model as string}),
          ...(system === undefined ? {} : {system}),
          ...(messages === undefined ? {} : {messages:history}),
          ...(tools === undefined ? {} : {tools}),
          ...(payload.schema === undefined ? {} : {schema:record(payload.schema)}),
          options:record(payload.options ?? {}) as Readonly<Record<string,LlmOption>>,
          attachments:attachmentGroups[0]!, signal, stream, ...(key === undefined ? {} : {key}), ...(extract ? {extract} : {}), ...(limit == null ? {} : {maxOutputBytes:limit as number}),
        };
      }
    } catch (error) {
      await Promise.allSettled(sources.map(source => source.dispose()));
      throw error;
    }
    return {
      ...mode, prompt:payload.prompt === undefined ? '' : payload.prompt as string,
      ...(payload.model == null ? {} : {model:payload.model as string}),
      ...(payload.system === undefined ? {} : {system:payload.system as string}),
      ...(messages === undefined ? {} : {messages:messages.map(({attachments:_ignoredAttachments,...message}) => ({...message,content:message.content as string}))}),
      ...(tools === undefined ? {} : {tools}),
      ...(payload.schema === undefined ? {} : {schema:record(payload.schema)}),
      options:record(payload.options ?? {}) as Readonly<Record<string,LlmOption>>,
      attachments:[], signal, stream, ...(key === undefined ? {} : {key}), ...(extract ? {extract} : {}), ...(limit == null ? {} : {maxOutputBytes:limit as number}),
    };
  };
  const responses = async function* (value:PythonHostValue, signal:AbortSignal, ceiling = Infinity) {
    const prepared = await prepare(value, signal);
    const request = {...prepared, maxOutputBytes:Math.min(prepared.maxOutputBytes ?? Infinity, ceiling)};
    if (typeof request.prompt === 'string') {
      for await (const event of service.stream(request as LlmServiceRequest)) yield {event,signal:request.signal};
      return;
    }
    const streamed = request as LlmServiceSourceRequest;
    try { for await (const event of service.streamSources!(streamed)) yield {event,signal:request.signal}; }
    finally {
      await Promise.allSettled([streamed.prompt, ...streamed.system ? [streamed.system] : [], ...streamed.messages?.flatMap(message => [message.content, ...message.attachments?.map(attachment => attachment.source) ?? []]) ?? [], ...streamed.attachments.map(attachment => attachment.source)].filter(source => source !== undefined).map(source => source.dispose()));
    }
  };
  const events = async function* (value:PythonHostValue, {signal}:{readonly signal:AbortSignal}):AsyncGenerator<PythonHostValue> {
    const retained = record(value).retain_response;
    if (retained !== undefined && typeof retained !== 'boolean') throw new TypeError('Invalid Python LLM retained response mode');
    let received = 0;
    const admit = ():void => {
      if (retained && ++received > eventLimit) throw new RangeError('Python LLM buffered event limit exceeded');
    };
    for await (const {event,signal:operationSignal} of responses(value,signal,retained ? bufferedLimit : Infinity)) {
      if (event.type === 'bytes') {
        if (!event.data.length) admit();
        for (let offset = 0; offset < event.data.length; offset += chunkBytes) {
          operationSignal.throwIfAborted();
          admit();
          yield {type:'bytes',data:Array.from(event.data.subarray(offset,offset + chunkBytes))};
        }
      }
      else if (event.type === 'text') {
        for (const text of textFragments(event.text, chunkBytes)) {
          operationSignal.throwIfAborted();
          admit();
          yield {type:'text', text};
        }
      } else {
        admit();
        jsonBytes(event.response as unknown as PythonHostValue, metadataLimit);
        yield event as unknown as PythonHostValue;
      }
    }
  };
  return {
    close:stagedInputs.close,
    async call(value, {signal}) {
      signal.throwIfAborted();
      const operation = record(value);
      const payload = record(operation.payload ?? {});
      jsonBytes(payload,bufferedInputLimit,'Python LLM buffered input byte limit exceeded');
      if (operation.operation === 'schema_dsl') {
        if (typeof payload.schema !== 'string' || typeof payload.multi !== 'boolean') throw new TypeError('Invalid schema DSL input');
        const result = parseLlmSchemaDsl(payload.schema, payload.multi);
        jsonBytes(result as PythonHostValue,bufferedLimit);
        return result as PythonHostValue;
      }
      if (operation.operation === 'attachment_head' || operation.operation === 'input_url') {
        return stagedInputs.remote(payload.url, operation.operation === 'attachment_head' ? 'HEAD' : 'GET', configurationContext(context,payload,signal).cwd, signal);
      }
      if (operation.operation === 'input_open') return stagedInputs.open(configurationContext(context,payload,signal).cwd,signal);
      if (operation.operation === 'input_write') { await stagedInputs.write(payload.id,payload.bytes,signal); return null; }
      if (operation.operation === 'input_close') { await stagedInputs.release(payload.id); return null; }
      if (operation.operation === 'attachment_type') {
        const prefix = payload.prefix;
        if (typeof payload.path !== 'string' || !Array.isArray(prefix) || prefix.length > 4096
          || prefix.some(byte => typeof byte !== 'number' || !Number.isInteger(byte) || byte < 0 || byte > 255)) {
          throw new TypeError('Invalid bounded attachment prefix');
        }
        const result = sniffMimeType(payload.path, Uint8Array.from(prefix as number[]));
        jsonBytes(result,bufferedLimit);
        return result;
      }
      if (operation.operation === 'resolve_model') {
        const configuration = createLlmConfiguration(configurationContext(context,payload,signal));
        const selected = payload.model ?? await configuration.defaultModel();
        if (selected !== undefined && typeof selected !== 'string') throw new TypeError('Model must be a string');
        const identity = selected === undefined ? undefined : await configuration.resolveAlias(selected);
        const resolved = service.resolve(identity).model.id;
        jsonBytes(resolved,bufferedLimit);
        return resolved;
      }
      if (operation.operation === 'select_model') {
        const queries = payload.queries;
        if (!Array.isArray(queries) || !queries.length || queries.some(query => typeof query !== 'string')) throw new TypeError('Model queries must be a nonempty array of strings');
        const configuration = createLlmConfiguration(configurationContext(context,payload,signal));
        const selected = await selectLlmModelByQuery(service.models,queries as string[],await configuration.aliases(),signal);
        jsonBytes(selected.model.id,bufferedLimit);
        return selected.model.id;
      }
      if (operation.operation === 'models') {
        const configuration = createLlmConfiguration(configurationContext(context,payload,signal));
        const aliases = await configuration.aliases();
        const describe = (entry: LlmServiceModel) => ({
          id:entry.model.id,aliases:getLlmModelAliases(entry,aliases),capabilities:[...entry.model.capabilities ?? []],
          metadata:{...(entry.model.canStream === undefined ? {} : {canStream: entry.model.canStream}), ...(entry.model.options === undefined ? {} : {options:Object.fromEntries(Object.entries(entry.model.options).map(([name, option]) => [name, {
            type:option.type,
            ...(option.minimum === undefined ? {} : {minimum:option.minimum}),
            ...(option.maximum === undefined ? {} : {maximum:option.maximum}),
            ...(option.nullable === undefined ? {} : {nullable:option.nullable}),
            ...(option.description === undefined ? {} : {description:option.description}),
          }]))}),provider:entry.provider.name,attachmentTypes:[...entry.model.attachmentTypes ?? []],outputType:entry.model.outputType ?? 'text/plain'},
        });
        const models = service.models.map(entry => ({...describe(entry),
          ...(entry.model.asyncModel === undefined ? {} : {asyncModel: describe(service.resolve(entry.model.id, {async: true}))}),
        }));
        jsonBytes(models,bufferedLimit);
        return models;
      }
      if (operation.operation === 'default_model') {
        const configuration = createLlmConfiguration(configurationContext(context,payload,signal));
        if (typeof payload.filename !== 'string') throw new TypeError('Default filename must be a string');
        if (payload.action === 'get') {
          const value = await configuration.defaultModel(payload.filename) ?? null;
          jsonBytes(value,bufferedLimit);
          return value;
        }
        if (payload.action !== 'set' || (payload.model !== null && typeof payload.model !== 'string')) {
          throw new TypeError('Invalid default model mutation');
        }
        if (payload.model === null && await configuration.defaultModel(payload.filename) === undefined) return {missing:true};
        await configuration.setDefaultModel(payload.model,payload.filename);
        return null;
      }
      if (operation.operation === 'configure') {
        const configuration = createLlmConfiguration(configurationContext(context,payload,signal));
        const required = (name:string):string => {
          const value = payload[name];
          if (typeof value !== 'string' || !value || value.includes('\0')) throw new TypeError(`Configuration ${name} must be a nonempty string`);
          return value;
        };
        const model = async ():Promise<string> => service.resolve(await configuration.resolveAlias(required('model'))).model.id;
        switch (payload.action) {
          case 'set_default_model': await configuration.setDefaultModel(await model()); break;
          case 'set_alias': await configuration.setAlias(required('name'),await model()); break;
          case 'remove_alias': await configuration.removeAlias(required('name')); break;
          case 'set_model_option': {
            if (typeof payload.value !== 'string') throw new TypeError('Configuration value must be a string');
            await configuration.setModelOption(await model(),required('name'),payload.value); break;
          }
          case 'clear_model_option':
            await configuration.clearModelOption(await model(),payload.name === undefined ? undefined : required('name')); break;
          default: throw new TypeError('Unsupported configuration action');
        }
        return null;
      }
      if (operation.operation === 'configuration') {
        const configuration = createLlmConfiguration(configurationContext(context,payload,signal));
        const result = {default_model:await configuration.defaultModel() ?? null,aliases:await configuration.aliases(),model_options:await configuration.allModelOptions()};
        jsonBytes(result,bufferedLimit);
        return result;
      }
      if (operation.operation === 'embed') {
        for (const name of Object.keys(payload)) {
          if (!['inputs','model','options','key','timeout','max_response_bytes','cwd','configuration_env'].includes(name)) {
            throw new TypeError(`Unsupported embedding field: ${name}`);
          }
        }
        const prepared = await prepare(payload,signal);
        const result = await service.embed({model:prepared.model!,inputs:payload.inputs as readonly string[],options:prepared.options,signal:prepared.signal,...(prepared.key === undefined ? {} : {key:prepared.key})});
        prepared.signal.throwIfAborted();
        const {vectors: ignoredVectors, ...metadata} = result;
        jsonBytes(metadata as unknown as PythonHostValue,metadataLimit);
        jsonBytes(result as unknown as PythonHostValue,Math.min(bufferedLimit,prepared.maxOutputBytes ?? Infinity));
        return result as unknown as PythonHostValue;
      }
      if (operation.operation !== 'complete') throw new TypeError('Unsupported Python LLM operation');
      let text = '', textBytes = 0, dataBytes = 0, received = 0;
      const data:number[] = [];
      let response: Record<string,PythonHostValue> = {};
      let envelopeBytes = jsonBytes({text:'', data:[]}, bufferedLimit);
      const admit = (size: number): void => {
        if (size > bufferedLimit - envelopeBytes - textBytes - dataBytes) throw new RangeError('Python LLM buffered response limit exceeded');
      };
      let extract:'first'|'last'|undefined = payload.extract_last ? 'last' : payload.extract ? 'first' : undefined;
      for await (const {event,signal:operationSignal} of (async function* () { const prepared = await prepare(payload, signal); extract = prepared.extract; const request = {...prepared, maxOutputBytes:Math.min(prepared.maxOutputBytes ?? Infinity, bufferedLimit)}; if (typeof request.prompt === 'string') { for await (const event of service.stream(request as LlmServiceRequest)) yield {event,signal:request.signal,extract}; return; } const streamed = request as LlmServiceSourceRequest; try { for await (const event of service.streamSources!(streamed)) yield {event,signal:request.signal,extract}; } finally { await Promise.allSettled([streamed.prompt, ...streamed.system ? [streamed.system] : [], ...streamed.messages?.flatMap(message => [message.content, ...message.attachments?.map(attachment => attachment.source) ?? []]) ?? [], ...streamed.attachments.map(attachment => attachment.source)].filter(source => source !== undefined).map(source => source.dispose())); } })()) {
        operationSignal.throwIfAborted();
        if (++received > eventLimit) throw new RangeError('Python LLM buffered event limit exceeded');
        if (event.type === 'text') {
          const size = bufferedLimit === Infinity || !event.text ? 0 : jsonBytes(event.text, bufferedLimit - envelopeBytes - textBytes - dataBytes + 2) - 2;
          admit(size);
          textBytes += size;
          if (event.text) text += event.text;
        } else if (event.type === 'bytes') {
          let size = 0;
          if (bufferedLimit !== Infinity) for (let i = 0; i < event.data.length; i++) {
            size += String(event.data[i]!).length + (data.length || i ? 1 : 0);
            admit(size);
          }
          dataBytes += size;
          for (const byte of event.data) data.push(byte);
        } else {
          jsonBytes(event.response as unknown as PythonHostValue, metadataLimit);
          const details = record(event.response as unknown as PythonHostValue);
          const size = jsonBytes({...details, text:'', data:[]}, bufferedLimit);
          if (size > bufferedLimit - textBytes - dataBytes) throw new RangeError('Python LLM buffered response limit exceeded');
          envelopeBytes = size;
          response = {...details};
        }
      }
      if (extract && text) { const bytes = new TextEncoder().encode(text); const range = await findExtractedRange({size:bytes.byteLength,async read(position,maxBytes) { return bytes.subarray(position,position + maxBytes); }}, extract === 'last', signal); if (range && range.end > range.start) text = new TextDecoder().decode(bytes.subarray(range.start,range.end)); }
      return {...response,text,data};
    },
    stream:events,
  };
}
