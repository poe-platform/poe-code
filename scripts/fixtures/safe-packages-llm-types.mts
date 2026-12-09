import { iterateFuseDirectory } from '@poe-platform/safe-fs/core';
import { Shell, createMemoryFuseFileSystem, llmCommands, createLlmCommands, createOpenAiProvider, createElevenLabsProvider, type LlmCommandsOptions, type LlmProvider, type LlmRequest } from "@poe-platform/safe-bash";
import { llmCommands as subpathPlugin, createLlmCommands as subpathCommands, createLlmService, type LlmService, type LlmStreamEvent, type LlmEmbeddingResponse, type LlmServiceRequest } from "@poe-platform/safe-bash/commands/llm";
import { createOpenAiProvider as openAi, createElevenLabsProvider as elevenLabs, type OpenAiProviderOptions, type ElevenLabsProviderOptions, type LlmProviderLimits } from "@poe-platform/safe-bash/commands/llm/providers";
import { createLlmUrlSource, getLlmAttachmentUrlId, type LlmInputSource, type LlmSourceAttachment } from "@poe-platform/safe-bash/commands/llm";
import { prepareSqliteAttachments, withSqlEmbeddingEntries, withLlmCollections, type LlmCollectionCatalog, type LlmCollection } from "@poe-platform/safe-bash/commands/llm/collections";

const catalogReceipt = withLlmCollections({ fs: createMemoryFuseFileSystem(), path: "/embeddings.db",
  signal: new AbortController().signal, maxFileBytes: 1048576, maxIndexBytes: 1048576,
  maxOpenFiles: 8, now: () => new Date() }, async (catalog: LlmCollectionCatalog): Promise<LlmCollection> => {
  return catalog.collection("documents", { model: "embed" });
});
void catalogReceipt;

const provider: LlmProvider = {
  name: "injected", models: [{ id: "text", aliases: ["short"] }],
  async *complete(request: LlmRequest) { yield request.prompt; },
};
const options = { providers: [provider], defaultModel: "short", replace: false } satisfies LlmCommandsOptions;
const service: LlmService = createLlmService(options);
const request: LlmServiceRequest = { prompt: "hello", attachments: [], options: { temperature: 0.5, store: false, user: null }, signal: new AbortController().signal };
void service.complete(request);
const events: AsyncIterable<LlmStreamEvent> = service.stream({ ...request, messages: [{ role: "user", content: "previous" }], schema: { type: "object" }, maxOutputBytes: 1024 });
const embeddings: Promise<LlmEmbeddingResponse> = service.embed({ inputs: ["one"], options: {}, signal: request.signal });
const version: 1 = service.version;
void [events, embeddings, version];
const input: LlmInputSource = createLlmUrlSource({ url: "https://example.test/input", fetch: globalThis.fetch, signal: request.signal, maxBytes: 1024, admitBytes(bytes: number) { void bytes; } });
const attachment: LlmSourceAttachment = { mimeType: "application/pdf", source: input, id: await getLlmAttachmentUrlId("https://example.test/input", request.signal) };
if (service.streamSources) {
  const streamed: AsyncIterable<LlmStreamEvent> = service.streamSources({ options: request.options, signal: request.signal, prompt: input, attachments: [attachment], messages: [{ role: "user", content: input }] });
  void streamed;
}
if (service.embedSources) {
  const streamedEmbedding: Promise<LlmEmbeddingResponse> = service.embedSources({ inputs: [input], binary: false, options: {}, signal: request.signal });
  void streamedEmbedding;
}
const plugin: typeof llmCommands = subpathPlugin;
const commands: typeof createLlmCommands = subpathCommands;
const openAiFactory: typeof createOpenAiProvider = openAi;
const elevenLabsFactory: typeof createElevenLabsProvider = elevenLabs;
const limits: Partial<LlmProviderLimits> = { maxResponseBytes: 1024 };
const transport: OpenAiProviderOptions["transport"] = async () => { throw new Error("No network in the type fixture"); };
const openAiOptions: OpenAiProviderOptions = { transport, apiKey: "injected", models: [{ id: "chat", endpoint: "chat" }], limits };
const elevenLabsOptions: ElevenLabsProviderOptions = { transport, apiKey: "injected", models: [{ id: "voice", endpoint: "tts", defaultVoiceId: "voice-id", outputType: "audio/mpeg" }], limits };
const providers: readonly LlmProvider[] = [openAiFactory(openAiOptions), elevenLabsFactory(elevenLabsOptions)];
const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(plugin(options));
void [shell, commands(options), providers];

import type { createS3FuseFileSystem } from "@poe-platform/safe-fs/fs/s3";
declare const remoteFiles: ReturnType<typeof createS3FuseFileSystem>;
const remoteDirectory: AsyncIterable<{readonly name:Uint8Array;readonly type:string;readonly nextOffset:bigint}> = iterateFuseDirectory(remoteFiles, "/", {signal:new AbortController().signal});
void remoteDirectory;

void withSqlEmbeddingEntries({fs:createMemoryFuseFileSystem(),path:'/embeddings.db',directory:'/',signal:new AbortController().signal,
 sql:'SELECT id,content FROM source.posts',attachments:[{alias:'source',path:'/posts.db'}],maxFileBytes:1048576,maxIndexBytes:1048576,maxOpenFiles:16,
 prefix:'post:',prepend:'Document: ',admit(bytes:number){void bytes;}},async entries=>{for await(const entry of entries){const id:string=entry.id;void id;await entry.input.dispose();}});

void prepareSqliteAttachments({fs:createMemoryFuseFileSystem(),path:"/embeddings.db",directory:"/",signal:new AbortController().signal,maxFileBytes:8388608,maxIndexBytes:1048576,maxOpenFiles:16,attachments:[{alias:"source",path:"/source.db"}]});
