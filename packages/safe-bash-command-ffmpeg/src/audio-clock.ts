import { parseFilterExpression } from "./filter-expression.js";

export function createAudioTimestampTransform(
  expression: string, rate: number, timeBase: number,
  commands: readonly { sample: number; action: string; expression: string }[] = []
) {
  const rtcStart = Date.now() * 1000;
  const samplesPerTick = timeBase * rate;
  const toTicks = (pts: number) => Math.sign(pts) * Math.round(Math.abs(pts) / samplesPerTick);
  let startPts = NaN;
  let changeTime = NaN;
  let nextCommand = 0;
  let previousOutputPts = NaN;
  let previousInputPts = NaN;
  const registers = new Float64Array(10);
  const randomStates: BigUint64Array[] = [];
  return (frame: { start: number; end: number; pts: number; pos?: number | undefined }): number => {
    if (Number.isNaN(startPts)) startPts = frame.pts;
    const variables = {
      POS: frame.pos !== undefined && frame.pos >= 0 ? frame.pos : NaN,
      NAN: NaN, PTS: toTicks(frame.pts), STARTPTS: toTicks(startPts), STARTT: startPts / rate,
      T_CHANGE: changeTime, T: frame.pts / rate, TB: timeBase, SR: rate, INTERLACED: 0,
      FR: NaN, FRAME_RATE: NaN,
      RTCSTART: rtcStart, RTCTIME: Date.now() * 1000,
      PREV_INPTS: toTicks(previousInputPts), PREV_INT: previousInputPts / rate,
      N: frame.start, NB_CONSUMED_SAMPLES: frame.start,
      NB_SAMPLES: frame.end - frame.start, S: frame.end - frame.start,
      PREV_OUTPTS: toTicks(previousOutputPts), PREV_OUTT: previousOutputPts / rate
    };
    while (nextCommand < commands.length && commands[nextCommand]!.sample <= frame.start) {
      const command = commands[nextCommand++]!;
      if (command.action !== "expr") continue;
      try {
        // Validate with disposable expression state; rejected commands retain everything.
        parseFilterExpression(command.expression, "asetpts", variables, undefined, new Float64Array(10), []);
        expression = command.expression;
        changeTime = NaN;
        registers.fill(0);
        randomStates.length = 0;
      } catch { /* Native asendcmd continues after a rejected expression. */ }
    }
    if (Number.isNaN(changeTime)) changeTime = frame.pts / rate;
    variables.T_CHANGE = changeTime;
    const pts = Math.trunc(parseFilterExpression(expression, "asetpts", variables,
      undefined, registers, randomStates)) * samplesPerTick;
    previousInputPts = frame.pts;
    previousOutputPts = pts;
    return pts;
  };
}
