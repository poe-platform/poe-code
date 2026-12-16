import {expect, it, vi} from 'vitest';
import {createClient, type BinaryFrame, type SessionIdentity} from '@poe-code/remote-execution';
import type {Callback, CallbackResult, CanonicalCallback, CanonicalCallbackResult, Control, Grant} from '@poe-code/remote-execution/wire';
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs';
import {CommandRegistry, toByteSource, type CommandContext} from 'safe-bash-contracts';
import {createRemoteMediaCommands, mediaFrontendContract, type RemoteMediaControlContext} from './remote.js';

vi.mock('@poe-code/remote-execution', () => ({createClient:vi.fn()}));

const canonical: CanonicalCallback = {
 type:'CanonicalCallback',callbackId:'callback',operationId:'operation',correlationId:'1',
 epoch:'epoch',namespaceId:'work',grantId:'grant',owner:{kind:'job',id:'job'},
 expiresAt:'2999-01-01T00:00:00Z',operation:{operation:'stat',handle:'handle'},
};
const result: CanonicalCallbackResult = {type:'CanonicalCallbackResult',callbackId:'callback',operationId:'operation',state:'applied',stat:{type:'file',size:'9007199254740993'}};

function fixture(control: Control, receipt: CallbackResult | CanonicalCallbackResult, handle?: (remote: RemoteMediaControlContext) => Promise<void>, operations: Grant['operations'] = ['stat']) {
 const session = {sessionId:'session',epoch:'epoch'};
 const stdout = vi.fn(async (_bytes: Uint8Array) => {});
 const answerCallback = vi.fn(async (_session: SessionIdentity, _job: string, result: CallbackResult | CanonicalCallbackResult) => result);
 const cancelJob = vi.fn(async () => ({cleanup:'complete'}));
 const closeSession = vi.fn(async () => {});
 const client = {
  capabilities:async () => ({builds:[{digest:'build',...mediaFrontendContract,executables:{ffmpeg:'build'}}],features:['byte-argv','live-files'],limits:{maxArgvBytes:4096,maxHandles:4}}),
  openSession:async () => session, submitJob:async () => ({jobId:'job'}),
  attach:async () => ({laneId:'output',maxFrameBytes:4096,floorSequence:'1'}),
  async resumeStream(_cursor: unknown, _limits: unknown, consume: (frame: BinaryFrame) => Promise<void>) {
   await consume({kind:'control',channelId:0,sequence:1n,offset:0n,correlationId:1n,payload:new TextEncoder().encode(JSON.stringify(control))});
   await consume({kind:'data',channelId:2,sequence:2n,offset:0n,correlationId:0n,payload:Uint8Array.of(0,255)});
  },
  waitJob:async () => ({outputComplete:true,cleanup:'complete',outcome:{kind:'exited',exitCode:7}}),
  answerCallback,cancelJob,closeSession,
 };
 vi.mocked(createClient).mockReturnValue(client as unknown as ReturnType<typeof createClient>);
 const plugin = createRemoteMediaCommands({
  service:'https://media.test',authToken:'secret',buildDigest:'build',
  resource:{namespaceId:'work',logicalRoot:'/',rights:['read'],grantId:'grant',profile:'live'},
  grants:[{grantId:'grant',operations,maxBytes:'1024',maxOperations:4,expiresAt:canonical.expiresAt}],
  stdin:{kind:'blob',blobId:'empty',seekable:true},
  async onControl(_control, _context, remote) {
   if (handle) await handle(remote);
   else expect(await remote.respond(receipt)).toEqual(receipt);
  },
 });
 const commands = new CommandRegistry();
 plugin.setup({commands,use() {},registerFileSystem() {}});
 const context: CommandContext = {command:'ffmpeg',args:['-version'],cwd:'/',env:{},fs:createMemoryFuseFileSystem(),signal:new AbortController().signal,stdin:toByteSource(''),stdout:{write:stdout},stderr:{async write() {}}};
 return {run:() => commands.get('ffmpeg')!.execute(context),answerCallback,cancelJob,closeSession,stdout,session};
}

it.each(['canonical','legacy'] as const)('responds to the admitted %s callback and retains output, exit status, and cleanup', async kind => {
 const callback: CanonicalCallback | Callback = kind === 'canonical' ? canonical : {...canonical,type:'Callback',operation:{op:'stat',handleId:'handle'}};
 const receipt: CanonicalCallbackResult | CallbackResult = kind === 'canonical' ? result : {type:'CallbackResult',callbackId:'callback',operationId:'operation',state:'applied',stat:{type:'file',size:1,mode:0,mtimeMs:0,atimeMs:0,ctimeMs:0}};
 const f = fixture(callback,receipt);
 await expect(f.run()).resolves.toEqual({exitCode:7});
 expect(f.answerCallback).toHaveBeenCalledWith(f.session,'job',receipt,expect.any(String),expect.any(AbortSignal));
 expect(f.stdout).toHaveBeenCalledExactlyOnceWith(Uint8Array.of(0,255));
 expect(f.cancelJob).toHaveBeenCalledOnce();
 expect(f.closeSession).toHaveBeenCalledOnce();
});

it.each([
 {epoch:'other'}, {namespaceId:'other'}, {owner:{kind:'job',id:'other'}},
 {owner:{kind:'materialization',id:'job'}}, {expiresAt:'2000-01-01T00:00:00Z'},
 {grantId:'other'}, {operation:{operation:'close',handle:'handle'}},
] as const)('refuses canonical callbacks outside the invocation authority: %j', async fields => {
 const f = fixture({...canonical,...fields}, result);
 await expect(f.run()).rejects.toThrow('Unauthorized remote callback response');
 expect(f.answerCallback).not.toHaveBeenCalled();
 expect(f.stdout).not.toHaveBeenCalled();
 expect(f.closeSession).toHaveBeenCalledOnce();
});

it.each([{callbackId:'other'},{operationId:'other'},{type:'CallbackResult'}] as const)('refuses a response for another callback or protocol: %j', async fields => {
 const f = fixture(canonical,{...result,...fields} as CanonicalCallbackResult);
 await expect(f.run()).rejects.toThrow();
 expect(f.answerCallback).not.toHaveBeenCalled();
 expect(f.closeSession).toHaveBeenCalledOnce();
});

it('rejects mismatched acknowledgement identities and retires the session', async () => {
 const f = fixture(canonical,result);
 f.answerCallback.mockResolvedValue({...result,operationId:'other'});
 await expect(f.run()).rejects.toThrow('Remote callback acknowledgement belongs to another operation');
 expect(f.closeSession).toHaveBeenCalledOnce();
});

it('retires callback response authority when the invocation finishes', async () => {
 let retained!: RemoteMediaControlContext;
 const f = fixture(canonical,result,async remote => {retained = remote; await remote.respond(result);});
 await f.run();
 await expect(retained.respond(result)).rejects.toThrow('Media invocation finalized');
 expect(f.answerCallback).toHaveBeenCalledOnce();
});

it('answers canonical creation only with an explicit create grant', async () => {
 const callback: CanonicalCallback = {...canonical,operation:{operation:'create',path:[47,255],flag:'wx'}};
 const receipt: CanonicalCallbackResult = {type:'CanonicalCallbackResult',callbackId:'callback',operationId:'operation',state:'applied',opened:{handle:'new',object:'object'},creation:'created'};
 const denied = fixture(callback,receipt,undefined,['open']);
 await expect(denied.run()).rejects.toThrow('Unauthorized remote callback response');
 expect(denied.answerCallback).not.toHaveBeenCalled();
 const admitted = fixture(callback,receipt,undefined,['create']);
 await expect(admitted.run()).resolves.toEqual({exitCode:7});
 expect(admitted.answerCallback).toHaveBeenCalledWith(admitted.session,'job',receipt,expect.any(String),expect.any(AbortSignal));
});
