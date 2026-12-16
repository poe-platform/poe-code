import {expect, it, vi} from 'vitest';
import {createClient} from './client.js';
import {validateCallbackResult} from './callback-result.js';
import {validateWire} from './wire-validation.js';
import type {CanonicalCallbackResult, Operation} from './wire.generated.js';

const result: CanonicalCallbackResult = {type:'CanonicalCallbackResult',callbackId:'callback',operationId:'operation',state:'applied'};
const error = {category:'filesystem' as const,code:'EIO',message:'Partial write',phase:'accepted' as const};

it.each([
 [{operation:'open',path:[47,255]}, {opened:{handle:'handle',object:'object'}}],
 [{operation:'create',path:[47,255],flag:'wx'}, {opened:{handle:'handle',object:'object'},creation:'created'}],
 [{operation:'stat',handle:'handle'}, {stat:{type:'file',size:'9007199254740993',mtimeNs:'-1'}}],
 [{operation:'read',handle:'handle',position:'0',maxBytes:4,channelId:4}, {acknowledgedBytes:'3'}],
 [{operation:'write',handle:'handle',position:'9007199254740993',length:'4',channelId:4}, {acknowledgedBytes:'2',state:'failed',error}],
 [{operation:'append',handle:'handle',length:'4',channelId:4}, {acknowledgedBytes:'4'}],
 [{operation:'readdir',path:[47],maxEntries:1}, {entries:[{name:[255],type:'fifo'}]}],
 [{operation:'rename',source:[47,255],destination:[47,254]}, {moved:false}],
 [{operation:'close',handle:'handle'}, {}],
] as const)('validates canonical receipts without losing bytes or precision: %j', (operation, fields) => {
 expect(() => validateCallbackResult(operation as Operation, {...result,...fields} as CanonicalCallbackResult)).not.toThrow();
});

it.each([
 [{operation:'open',path:[47]}, {}],
 [{operation:'create',path:[47],flag:'wx'}, {opened:{handle:'handle',object:'object'}}],
 [{operation:'stat',handle:'handle'}, {stat:{type:'file',size:1}}],
 [{operation:'read',handle:'handle',position:'0',maxBytes:4,channelId:4}, {acknowledgedBytes:'5'}],
 [{operation:'append',handle:'handle',length:'4',channelId:4}, {acknowledgedBytes:'5',state:'failed',error}],
 [{operation:'readdir',path:[47],maxEntries:0}, {entries:[{name:[255],type:'file'}]}],
 [{operation:'close',handle:'handle'}, {opened:{handle:'handle',object:'object'}}],
 [{operation:'close',handle:'handle'}, {state:'failed'}],
 [{operation:'close',handle:'handle'}, {state:'unknown',error}],
 [{operation:'close',handle:'handle'}, {error}],
 [{operation:'close',handle:'handle'}, {type:'CallbackResult'}],
] as const)('rejects invalid canonical receipts: %j', (operation, fields) => {
 expect(() => validateCallbackResult(operation as Operation, {...result,...fields} as CanonicalCallbackResult)).toThrow();
});

it.each(['CallbackResult','CanonicalCallbackResult'] as const)('sends and receives %s on the authenticated callback route', async type => {
 const receipt = {...result,type};
 const fetch = vi.fn(async () => Response.json(receipt,{headers:{'Execution-Epoch':'epoch'}}));
 const client = createClient({baseUrl:'https://media.test',token:async () => 'secret',fetch});
 await expect(client.answerCallback({sessionId:'session',epoch:'epoch'},'job',receipt,'key')).resolves.toEqual(receipt);
 const [url, init] = fetch.mock.calls[0]! as unknown as [URL, RequestInit];
 expect(url.pathname).toBe('/v1/sessions/session/jobs/job/callbacks/callback/result');
 expect(init.method).toBe('POST');
 expect(JSON.parse(String(init.body))).toEqual(receipt);
 expect(new Headers(init.headers).get('Execution-Epoch')).toBe('epoch');
 expect(new Headers(init.headers).get('Authorization')).toBe('Bearer secret');
});

it('rejects a legacy acknowledgement for a canonical response', async () => {
 const client = createClient({baseUrl:'https://media.test',token:async () => 'secret',fetch:async () => Response.json({...result,type:'CallbackResult'},{headers:{'Execution-Epoch':'epoch'}})});
 await expect(client.answerCallback({sessionId:'session',epoch:'epoch'},'job',result,'key')).rejects.toThrow();
});

it('accepts explicit canonical creation grants', () => {
 expect(() => validateWire('Grant',{grantId:'create',operations:['create'],maxBytes:'4',maxOperations:1,expiresAt:'2999-01-01T00:00:00Z'})).not.toThrow();
});
