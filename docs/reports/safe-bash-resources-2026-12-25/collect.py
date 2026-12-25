"""Serial Linux process measurements. No package installation occurs here."""
import argparse
import datetime
import fcntl
import json
import os
from pathlib import Path
import signal
import subprocess
import time

ROOT = Path(__file__).resolve().parent


def host():
    return {
        'utc': datetime.datetime.now(datetime.timezone.utc).isoformat(),
        'load': os.getloadavg(),
        'cpu': Path('/proc/stat').read_text().splitlines()[0],
        'pressure': {k: Path('/proc/pressure/' + k).read_text() for k in ('cpu', 'memory', 'io')},
        'availableMemory': next(s for s in Path('/proc/meminfo').read_text().splitlines() if s.startswith('MemAvailable:')),
    }


def measure(key, command, cwd, timeout=180):
    target = ROOT / 'runs' / key
    target.mkdir(parents=True, exist_ok=False)
    samples = []
    before = host()
    ticks, page = os.sysconf('SC_CLK_TCK'), os.sysconf('SC_PAGE_SIZE')
    with (target / 'stdout.txt').open('w') as out, (target / 'stderr.txt').open('w') as err:
        start = time.monotonic_ns()
        proc = subprocess.Popen([str(ROOT / 'launch'), str(target / 'engine.pid'), str(target / 'engine-usage.json'), *command], cwd=cwd, stdout=out, stderr=err, start_new_session=True)
        engine_pid = None
        killed = False
        while True:
            pid, status, usage = os.wait4(proc.pid, os.WNOHANG)
            if pid:
                break
            try:
                if engine_pid is None:
                    engine_pid = int((target / 'engine.pid').read_text().strip())
                raw = Path(f'/proc/{engine_pid}/stat').read_text()
                stat = raw[raw.rindex(')') + 2:].split()
                samples.append({'monoNs': str(time.monotonic_ns()), 'rssBytes': int(stat[21]) * page,
                                'cpuSeconds': (int(stat[11]) + int(stat[12])) / ticks,
                                'threads': int(stat[17])})
            except (FileNotFoundError, ProcessLookupError, ValueError):
                pass
            if not killed and (time.monotonic_ns() - start) / 1e9 > timeout:
                os.killpg(proc.pid, signal.SIGKILL)
                killed = True
            time.sleep(.01)
        end = time.monotonic_ns()
        proc.returncode = os.waitstatus_to_exitcode(status)
    events = []
    for line in (target / 'stdout.txt').read_text().splitlines():
        if line.startswith('@audit '):
            events.append(json.loads(line[7:]))
    phases = []
    for a, b in zip(events, events[1:]):
        window = [s for s in samples if int(a['monoNs']) <= int(s['monoNs']) <= int(b['monoNs'])]
        phases.append({'from': a['phase'], 'to': b['phase'],
                       'wallSeconds': (int(b['monoNs']) - int(a['monoNs'])) / 1e9,
                       'cpuSeconds': sum(b['cpu'][k] - a['cpu'][k] for k in ('user', 'system')) / 1e6,
                       'sampledPeakRssBytes': max([s['rssBytes'] for s in window] + [a['memory']['rss'], b['memory']['rss']])})
    result = {'key': key, 'command': command, 'cwd': str(cwd), 'exitCode': proc.returncode,
              'timedOut': killed, 'peakRssBytes': usage.ru_maxrss * 1024,
              'userCpuSeconds': usage.ru_utime, 'systemCpuSeconds': usage.ru_stime,
              'wallSeconds': (end - start) / 1e9,
              'majorFaults': usage.ru_majflt, 'minorFaults': usage.ru_minflt,
              'voluntarySwitches': usage.ru_nvcsw, 'involuntarySwitches': usage.ru_nivcsw,
              'peakThreads': max((s['threads'] for s in samples), default=0),
              'hostBefore': before, 'hostAfter': host(), 'events': events, 'phases': phases}
    if (target / 'engine-usage.json').exists():
        result.update(json.loads((target / 'engine-usage.json').read_text()))
        result['usageSource'] = 'native launcher wait4 on engine child; Python pre-exec RSS excluded'
    else:
        result['usageSource'] = 'launcher aggregate fallback; child usage unavailable; do not rank as successful work'
    (target / 'samples.json').write_text(json.dumps(samples))
    (target / 'result.json').write_text(json.dumps(result, indent=2) + '\n')
    with (ROOT / 'measurements.jsonl').open('a') as f:
        f.write(json.dumps(result) + '\n')
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('key')
    parser.add_argument('--cwd', default=str(ROOT))
    parser.add_argument('--timeout', type=int, default=180)
    parser.add_argument('command', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    with (ROOT / 'benchmark.lock').open('w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        result = measure(args.key, args.command, args.cwd, args.timeout)
    print(json.dumps({k: v for k, v in result.items() if k not in ('events', 'phases')}))
    raise SystemExit(result['exitCode'] != 0)
