import type { S3HeadOutput, S3ObjectInput } from "./transport.js";

interface OwnedHead {
  readonly domain: object;
  readonly node: string;
  readonly isolated: true;
}

const queryKey = Symbol("s3-head-query");
type QueryInput = S3ObjectInput & { readonly [queryKey]?: object };
const queries = new WeakMap<object, S3ObjectInput>();
const providerHeads = new WeakMap<S3HeadOutput, { query: S3ObjectInput; identity: OwnedHead }>();
const acceptedHeads = new WeakMap<S3HeadOutput, OwnedHead>();

/** Only the owned backing store can bind an unchanged result to a live query. */
export function recordOwnedS3Head(output: S3HeadOutput, input: S3ObjectInput, storage: object): void {
  const token = (input as QueryInput)[queryKey];
  const query = token && queries.get(token);
  if (query && query.Bucket === input.Bucket && query.Key === input.Key) {
    providerHeads.set(output, { query, identity: { domain: storage, node: input.Key, isolated: true } });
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
    if (proof?.query === query) acceptedHeads.set(output, proof.identity);
    return output;
  } finally { queries.delete(token); }
}

export function ownedS3HeadIdentity(metadata: S3HeadOutput, key: string): OwnedHead | undefined {
  const identity = acceptedHeads.get(metadata);
  return identity?.node === key ? identity : undefined;
}
