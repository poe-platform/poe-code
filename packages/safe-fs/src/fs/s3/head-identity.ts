import type { S3HeadOutput, S3ObjectInput } from "./transport.js";

interface OwnedHead {
  readonly domain: object;
  readonly node: object;
  readonly isolated: true;
}

const queryKey = Symbol("s3-head-query");
type QueryInput = S3ObjectInput & { readonly [queryKey]?: object };
const queries = new WeakMap<object, S3ObjectInput>();
const providerHeads = new WeakMap<S3HeadOutput, { query: S3ObjectInput; identity: OwnedHead }>();
const acceptedHeads = new WeakMap<S3HeadOutput, { query: S3ObjectInput; identity: OwnedHead }>();
const incarnations = new WeakMap<object, object>();

/** Only the owned backing store can bind an unchanged result to a live query. */
export function recordOwnedS3Head(output: S3HeadOutput, input: S3ObjectInput, storage: object, incarnation: object): void {
  const token = (input as QueryInput)[queryKey];
  const query = token && queries.get(token);
  if (query && query.Bucket === input.Bucket && query.Key === input.Key) {
    let node = incarnations.get(incarnation);
    if (!node) { node = Object.freeze({}); incarnations.set(incarnation, node); }
    providerHeads.set(output, { query, identity: { domain: storage, node, isolated: true } });
  }
}

export async function queryS3Head(input: S3ObjectInput, action: (query: S3ObjectInput) => Promise<S3HeadOutput>): Promise<S3HeadOutput> {
  const token = Object.freeze({});
  const query = Object.freeze({ ...input });
  const forwarded: QueryInput = { ...query, [queryKey]: token };
  queries.set(token, query);
  try {
    const output = await action(forwarded);
    acceptedHeads.delete(output);
    const proof = providerHeads.get(output);
    if (proof?.query === query) acceptedHeads.set(output, proof);
    return output;
  } finally { queries.delete(token); }
}

export function ownedS3HeadIdentity(metadata: S3HeadOutput, key: string): OwnedHead | undefined {
  const proof = acceptedHeads.get(metadata);
  return proof?.query.Key === key ? proof.identity : undefined;
}
