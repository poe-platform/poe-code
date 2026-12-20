import type {
  MediaProbePacket, MediaProbeFrame, MediaProbeStream, MediaProbeSourceStream,
  MediaProbeResult, MediaProbeRecords, MediaProbeSourceRecords
} from "@poe-code/mp4-ast";

// Filesystem nanoseconds can exceed the exact integer range of media tick numbers.
export type ProbePacket = Omit<MediaProbePacket, "pts" | "dts"> & {
  readonly pts?: number | bigint;
  readonly dts?: number | bigint;
};
export type ProbeFrame = Omit<MediaProbeFrame, "pts" | "pkt_dts" | "best_effort_timestamp"> & {
  readonly pts?: number | bigint;
  readonly pkt_dts?: number | bigint;
  readonly best_effort_timestamp?: number | bigint;
};
export type ProbeStream = Omit<MediaProbeStream, "start_pts"> & { readonly start_pts?: number | bigint | undefined };
export type ProbeSourceStream = Omit<MediaProbeSourceStream, "start_pts"> & { readonly start_pts?: number | bigint | undefined };
export type ProbeResult = Omit<MediaProbeResult, "streams" | "packets" | "frames"> & {
  readonly streams: readonly ProbeStream[];
  readonly packets?: readonly ProbePacket[] | undefined;
  readonly frames?: readonly ProbeFrame[] | undefined;
};
export type ProbeRecords = Omit<MediaProbeRecords, "streams" | "packets" | "frames"> & {
  readonly streams: readonly ProbeStream[];
  readonly packets?: Iterable<ProbePacket> | undefined;
  readonly frames?: Iterable<ProbeFrame> | undefined;
};
export type ProbeSourceRecords = Omit<MediaProbeSourceRecords, "streams" | "packets" | "frames"> & {
  readonly streams: Iterable<ProbeSourceStream> | AsyncIterable<ProbeSourceStream>;
  readonly packets?: Iterable<ProbePacket> | AsyncIterable<ProbePacket> | undefined;
  readonly frames?: Iterable<ProbeFrame> | AsyncIterable<ProbeFrame> | undefined;
};
