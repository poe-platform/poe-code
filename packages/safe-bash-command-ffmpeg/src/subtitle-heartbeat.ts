import type { MediaBudgetTracker, MediaDocument, MediaSample, MediaTrack } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

export async function fixSubtitleHeartbeats(
  doc: MediaDocument, fixedSamples: ReadonlySet<readonly MediaSample[]>, heartbeatTracks: readonly MediaTrack[],
  endSeconds: number, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<MediaDocument> {
  const heartbeats: number[] = [];
  let scratchBytes = 0;
  let retainedBytes = 0;
  let work = 0;
  try {
    signal?.throwIfAborted();
    budget.checkCpu();
    for (const track of heartbeatTracks) {
      if (track.type !== "video") continue;
      for (const sample of track.samples) {
        if (++work % 256 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); }
        budget.checkCpu();
        const time = sample.pts / track.timescale;
        if (!sample.isKeyframe || time >= endSeconds) continue;
        scratchBytes += 8;
        budget.allocateMemory(8);
        heartbeats.push(time);
      }
    }
    heartbeats.sort((a, b) => { budget.checkCpu(); return a - b; });
    const tracks: MediaTrack[] = [];
    for (const track of doc.tracks) {
      if (track.type !== "subtitle" || !fixedSamples.has(track.samples)) { tracks.push(track); continue; }
      const samples: MediaSample[] = [];
      let heartbeat = 0;
      let duration = 0;
      for (const [index, sample] of track.samples.entries()) {
        if (++work % 256 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); }
        budget.checkCpu();
        let start = sample.pts;
        const next = track.samples[index + 1]?.pts;
        const end = Math.min(sample.pts + sample.duration, next ?? Infinity);
        // A heartbeat emits the buffered cue up to its timestamp and retains the
        // remainder. A later subtitle flushes it too; EOF alone never does.
        while (heartbeat < heartbeats.length && heartbeats[heartbeat]! * track.timescale <= (next ?? Infinity)) {
          if (++work % 256 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); }
          budget.checkCpu();
          const stop = Math.min(end, Math.round(heartbeats[heartbeat++]! * track.timescale));
          if (stop <= start) continue;
          budget.checkSamples(samples.length + 1);
          retainedBytes += 128;
          budget.allocateMemory(128);
          samples.push({ ...sample, pts: start, dts: sample.dts + start - sample.pts, duration: stop - start });
          duration = Math.max(duration, stop);
          start = stop;
        }
        if (next !== undefined && end > start) {
          budget.checkSamples(samples.length + 1);
          retainedBytes += 128;
          budget.allocateMemory(128);
          samples.push({ ...sample, pts: start, dts: sample.dts + start - sample.pts, duration: end - start });
          duration = Math.max(duration, end);
        }
      }
      tracks.push({ ...track, samples, duration });
    }
    const durationSeconds = tracks.reduce((end, track) => Math.max(end, track.duration / track.timescale), 0);
    return { ...doc, tracks, durationSeconds, duration: Math.round(durationSeconds * doc.timescale) };
  } catch (error) {
    budget.releaseMemory(retainedBytes);
    throw error;
  } finally {
    budget.releaseMemory(scratchBytes);
  }
}
