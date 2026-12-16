import {expect, it, vi} from 'vitest';
import {createClient, type BinaryFrame} from '@poe-code/remote-execution';
import type {ChannelOpen, Control} from '@poe-code/remote-execution/wire';
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs';
import {CommandRegistry, toByteSource, type CommandContext} from 'safe-bash-contracts';
import {createRemoteMediaCommands, mediaFrontendContract, type RemoteMediaOptions} from './remote.js';

vi.mock('@poe-code/remote-execution', () => ({createClient: vi.fn()}));

const channel: ChannelOpen = {type:'ChannelOpen',channelId:4,correlationId:'1',direction:'read',resourceId:'input',seekable:false};
const encode = new TextEncoder();
function fixture(options: Partial<RemoteMediaOptions> = {}, controls: Control[] = [channel], beforeControl?: (control: Control) => Promise<void>) {
  const frames: BinaryFrame[] = [];
  const stdout = vi.fn(async (_bytes: Uint8Array) => {});
  const closeSession = vi.fn(async () => {});
  const cancelJob = vi.fn(async () => ({cleanup:'complete'}));
  const attach = vi.fn(async (_identity, _job, request) => ({laneId:request.direction,maxFrameBytes:2,floorSequence:'1',nextSequence:'5'}));
  const client = {
    capabilities:async () => ({builds:[{digest:'build',...mediaFrontendContract,executables:{ffmpeg:'build'}}],features:['byte-argv','live-files'],limits:{maxArgvBytes:4096,maxHandles:2}}),
    openSession:async () => ({sessionId:'session',epoch:'epoch'}),submitJob:async () => ({jobId:'job'}),attach,
    async resumeStream(_cursor: unknown, _limits: unknown, consume: (frame: BinaryFrame) => Promise<void>) {
      for (const control of controls) {
        await beforeControl?.(control);
        await consume({kind:'control',channelId:0,sequence:1n,offset:0n,correlationId:1n,payload:encode.encode(JSON.stringify(control))});
      }
      await consume({kind:'data',channelId:2,sequence:2n,offset:0n,correlationId:0n,payload:Uint8Array.of(0,255)});
    },
    sendFrames:vi.fn(async (_identity, _job, _lane, sent: BinaryFrame[]) => {
      for (const frame of sent) {
        const opened = controls.find((control): control is ChannelOpen => control.type === 'ChannelOpen' && control.direction === 'read' && control.channelId === frame.channelId);
        // The service binds input bytes to the requested channel correlation.
        expect(frame.correlationId).toBe(opened ? BigInt(opened.correlationId) : 0n);
      }
      frames.push(...sent);
    }),
    waitJob:vi.fn(async () => ({outputComplete:true,cleanup:'complete',outcome:{kind:'exited',exitCode:7}})),
    cancelJob,closeSession,
  };
  vi.mocked(createClient).mockReturnValue(client as unknown as ReturnType<typeof createClient>);
  const plugin = createRemoteMediaCommands({service:'https://media.test',authToken:'secret',buildDigest:'build',resource:{namespaceId:'work',logicalRoot:'/',rights:['read'],grantId:'grant',profile:'live'},stdin:{kind:'blob',blobId:'empty',seekable:true},...options});
  const commands = new CommandRegistry();
  plugin.setup({commands,use() {},registerFileSystem() {}});
  const controller = new AbortController();
  const context: CommandContext = {command:'ffmpeg',args:['-version'],cwd:'/',env:{},fs:createMemoryFuseFileSystem(),signal:controller.signal,stdin:toByteSource('xy'),stdout:{write:stdout},stderr:{async write() {}}};
  return {run:() => commands.get('ffmpeg')!.execute(context),context,controller,frames,stdout,...client};
}

it('uploads a late input alongside stdin on one ordered lane and preserves output, status and cleanup', async () => {
  const read = vi.fn<NonNullable<CommandContext['stdinInput']>['read']>()
    .mockResolvedValueOnce({done:false,value:Uint8Array.of(1,255)})
    .mockResolvedValueOnce({done:false,value:Uint8Array.of(2)})
    .mockResolvedValueOnce({done:true,value:undefined});
  const bind = vi.fn(async () => ({read}));
  const f = fixture({stdin:{kind:'stream',seekable:false},onInputChannel:bind});
  await expect(f.run()).resolves.toEqual({exitCode:7});
  expect(bind).toHaveBeenCalledExactlyOnceWith(channel,f.context);
  expect(read).toHaveBeenCalledWith(2,expect.any(AbortSignal));
  expect(f.attach.mock.calls.map(call => call[2].direction).sort()).toEqual(['input','output']);
  expect(f.frames.map(frame => frame.sequence)).toEqual(f.frames.map((_,index) => BigInt(index + 5)));
  expect(f.frames.filter(frame => frame.channelId === 4).map(({kind,offset,payload}) => ({kind,offset,payload:[...payload]}))).toEqual([
    {kind:'data',offset:0n,payload:[1,255]}, {kind:'data',offset:2n,payload:[2]}, {kind:'end',offset:3n,payload:[]},
  ]);
  expect(f.frames.filter(frame => frame.channelId === 1).map(frame => frame.kind)).toEqual(['data','end']);
  expect(f.stdout).toHaveBeenCalledExactlyOnceWith(Uint8Array.of(0,255));
  expect(f.cancelJob).toHaveBeenCalledOnce();
  expect(f.closeSession).toHaveBeenCalledOnce();
});

it('opens an input lane for a dynamic channel even when stdin is a blob', async () => {
  const f = fixture({onInputChannel:async () => ({read:async () => ({done:true,value:undefined})})});
  await expect(f.run()).resolves.toEqual({exitCode:7});
  expect(f.frames.map(({channelId,kind}) => ({channelId,kind}))).toEqual([{channelId:4,kind:'end'}]);
});

it.each([
  [{...channel,seekable:true}], [{...channel,channelId:1}], [{...channel,channelId:4.5}],
  [channel,channel], [channel,{...channel,channelId:5},{...channel,channelId:6}],
].map(controls => ({controls})))('rejects unstreamable, duplicate or excess input channels: %j', async ({controls}) => {
  const f = fixture({onInputChannel:async () => ({read:async () => ({done:true,value:undefined})})}, controls);
  await expect(f.run()).rejects.toThrow();
  expect(f.waitJob).not.toHaveBeenCalled();
  expect(f.closeSession).toHaveBeenCalledOnce();
});

it('requires an explicit input binding rather than forwarding ChannelOpen to callback replies', async () => {
  const onControl = vi.fn(async () => {});
  const f = fixture({onControl});
  await expect(f.run()).rejects.toThrow('Remote input channel requires an explicit host stream binding');
  expect(onControl).not.toHaveBeenCalled();
  expect(f.closeSession).toHaveBeenCalledOnce();
});

it('rejects oversized host reads before sending bytes', async () => {
  const f = fixture({onInputChannel:async () => ({read:async () => ({done:false,value:Uint8Array.of(1,2,3)})})});
  await expect(f.run()).rejects.toThrow('Invalid input channel read size');
  expect(f.frames).toEqual([]);
  expect(f.closeSession).toHaveBeenCalledOnce();
});

it('aborts and drains a dynamic reader when the native process exits', async () => {
  let retired = false;
  let markStarted!: () => void;
  const started = new Promise<void>(resolve => {markStarted = resolve;});
  const f = fixture({onInputChannel:async () => ({read:async (_count,signal) => {
    try {
      markStarted();
      signal.throwIfAborted();
      await new Promise((_,reject) => signal.addEventListener('abort',() => reject(signal.reason),{once:true}));
      return {done:true,value:undefined};
    } finally {retired = true;}
  }})},[channel,{type:'JobState',job:{processOutcome:{kind:'exited',exitCode:7}}} as Control],async control => {
    if (control.type === 'JobState') await started;
  });
  await expect(f.run()).resolves.toEqual({exitCode:7});
  expect(retired).toBe(true);
  expect(f.frames).toEqual([]);
  expect(f.closeSession).toHaveBeenCalledOnce();
});


it('keeps dynamic output channels working beside input channels', async () => {
  const sink = {write:vi.fn(async () => {})};
  const onOutputChannel = vi.fn(async () => sink);
  const f = fixture({onOutputChannel,onInputChannel:async () => ({read:async () => ({done:true,value:undefined})})},[{...channel,channelId:5,direction:'write'},channel]);
  await expect(f.run()).resolves.toEqual({exitCode:7});
  expect(onOutputChannel).toHaveBeenCalledExactlyOnceWith({...channel,channelId:5,direction:'write'},f.context);
  expect(f.frames.map(frame => frame.kind)).toEqual(['end']);
});

it('reports an input write receipt failure and cleans up without waiting for job status', async () => {
  const failure = new Error('Input receipt failed');
  const f = fixture({onInputChannel:async () => ({read:async () => ({done:true,value:undefined})})});
  f.sendFrames.mockRejectedValueOnce(failure);
  await expect(f.run()).rejects.toBe(failure);
  expect(f.waitJob).not.toHaveBeenCalled();
  expect(f.closeSession).toHaveBeenCalledOnce();
});

it('drains a pending reader on caller cancellation and keeps the cancellation reason', async () => {
  let markStarted!: () => void;
  const started = new Promise<void>(resolve => {markStarted = resolve;});
  const failure = new Error('Caller canceled');
  let retired = false;
  const f = fixture({onInputChannel:async () => ({read:async (_count,signal) => {
    markStarted();
    try {
      await new Promise((_,reject) => signal.addEventListener('abort',() => reject(signal.reason),{once:true}));
      return {done:true,value:undefined};
    } finally {retired = true;}
  }})});
  const running = f.run();
  await started;
  f.controller.abort(failure);
  await expect(running).rejects.toBe(failure);
  expect(retired).toBe(true);
  expect(f.closeSession).toHaveBeenCalledOnce();
});
