#!/usr/bin/env python3
"""
Turns BigSoundBank recordings (CC0, https://bigsoundbank.com/droit.html) into the seamless loops
Focus ships in media/sounds/, plus media/sounds/manifest.json.

Usage: python3 scripts/make-sounds.py <folder with the downloaded files> [names to rebuild...]
Needs ffmpeg with libmp3lame. Download each file from its page below (FLAC where offered).

Each loop is a steady stretch of the recording. The last `xf` seconds after the loop are
cross-faded (equal power) into its start, so the loop has no seam. Loudness is matched to a
target RMS, peaks are limited to -1 dBFS, and the result is encoded as high-quality VBR MP3: the
only format VS Code's own decoder is sure to play (it ships no Opus decoder). Chromium trims the MP3
encoder delay and padding exactly, so the loop stays seamless. The clock is cut
on an exact multiple of its tick-tock period so it never double-ticks. A layered sound (e.g. rain
by the sea) mixes two recordings, each matched to its own level first.
"""
import array
import json
import math
import pathlib
import subprocess
import sys

RATE = 48000
ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / 'media' / 'sounds'

SOUNDS = {
    'clock': dict(file='1567.flac', title='Grandfather clock, ticking',
                  page='https://bigsoundbank.com/grandfather-clock-ticking-s1567.html', xf=0.04, rms=-30, beat=True),
    'ocean': dict(file='1447.flac', title='Small waves, froth and beach',
                  page='https://bigsoundbank.com/small-waves-froth-and-beach-s1447.html', start=0, loop=95, xf=2.5, rms=-20),
    'rain': dict(file='1019.flac', title='Summer rain on terrace',
                 page='https://bigsoundbank.com/summer-rain-on-terrace-s1019.html', start=0, loop=78, xf=2, rms=-22),
    'stream': dict(file='2754.flac', title='Mountain stream #1',
                   page='https://bigsoundbank.com/mountain-stream-1-s2754.html', start=10, loop=110, xf=2, rms=-22),
    'night': dict(file='3187.flac', title='Insect song #4 (at night)',
                  page='https://bigsoundbank.com/insect-song-4-s3187.html', start=0, loop=24, xf=1.5, rms=-34),
    'fire': dict(file='2855.flac', title='Fireplace #3',
                 page='https://bigsoundbank.com/fireplace-3-s2855.html', start=0, loop=130, xf=2, rms=-28),
    'train': dict(file='0212.ogg', title='Car micheline (inside an old railcar)',
                  page='https://bigsoundbank.com/car-micheline-s0212.html', start=5, loop=108, xf=2, rms=-22),
    'steam': dict(file='0805.ogg', title='Pressure cooker',
                  page='https://bigsoundbank.com/pressure-cooker-s0805.html', start=5, loop=78, xf=2, rms=-26,
                  extra='dynaudnorm=f=500:g=31:p=0.9'),
    'trainsea': dict(title='Train by the sea: car micheline + sea of the beach of Dellec #2',
                     page='https://bigsoundbank.com/car-micheline-s0212.html', loop=108, xf=2, rms=-20,
                     layers=[dict(file='0212.ogg', start=5, rms=-22,
                                  page='https://bigsoundbank.com/car-micheline-s0212.html'),
                             dict(file='2565.flac', start=20, rms=-28,
                                  page='https://bigsoundbank.com/sea-of-the-beach-of-dellec-2-s2565.html')]),
}


# Short one-shot clips for the Breathe exercise: two nose inhales and a long mouth exhale, each
# trimmed from a real recording and stretched (pitch kept, rubberband) to the ring's timing.
CLIPS = {
    'breath-in': dict(file='1404.flac', start=0.35, end=2.05, length=2.0, rms=-28,
                      title='Sigh by the nose (first breath in)', page='https://bigsoundbank.com/sigh-by-the-nose-s1404.html'),
    'breath-top': dict(file='1404.flac', start=2.05, end=2.85, length=1.0, rms=-29,
                       title='Sigh by the nose (second, top-up breath in)', page='https://bigsoundbank.com/sigh-by-the-nose-s1404.html'),
    'breath-out': dict(file='1405.flac', start=1.85, end=5.43, length=5.0, rms=-25,
                       title='Sigh by the mouth (long breath out)', page='https://bigsoundbank.com/sigh-by-the-mouth-s1405.html'),
}


def make_clip(name, spec, src):
    """Trim, stretch to `length` seconds, fade the edges, match loudness, encode as MP3."""
    tempo = (spec['end'] - spec['start']) / spec['length']
    chain = (f"atrim={spec['start']}:{spec['end']},asetpts=PTS-STARTPTS,highpass=f=60,rubberband=tempo={tempo:.4f},"
             f"afade=t=in:d=0.04,afade=t=out:st={spec['length'] - 0.25:.3f}:d=0.25")
    raw = subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-i', str(src / spec['file']), '-ac', '1', '-ar', str(RATE),
                          '-af', chain, '-f', 'f32le', '-'], capture_output=True, check=True).stdout
    a = array.array('f')
    a.frombytes(raw)
    gain = 10 ** ((spec['rms'] - level(a)) / 20)
    target = OUT / f'{name}.mp3'
    subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-y', '-f', 'f32le', '-ar', str(RATE), '-ac', '1', '-i', '-',
                    '-af', f'volume={gain:.4f},alimiter=limit=0.89:level=disabled', '-c:a', 'libmp3lame', '-q:a', '2', str(target)],
                   input=a.tobytes(), check=True)
    print(f"  {name}: {len(a) / RATE:.2f} s (stretched x{1 / tempo:.2f}), gain {20 * math.log10(gain):+.1f} dB, {target.stat().st_size // 1024} KB")
    return {'file': target.name, 'seconds': spec['length'], 'title': spec['title'], 'page': spec['page'], 'license': 'CC0'}


def probe(path):
    out = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'stream=channels:format=duration', '-of', 'csv=p=0', str(path)],
                         capture_output=True, text=True, check=True).stdout.split()
    return int(out[0].split(',')[0]), float(out[-1])


def decode(path, start, dur, channels, extra=None):
    af = 'highpass=f=25' + (',' + extra if extra else '')
    raw = subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-ss', str(start), '-t', str(dur), '-i', str(path),
                          '-ac', str(channels), '-ar', str(RATE), '-af', af, '-f', 'f32le', '-'],
                         capture_output=True, check=True).stdout
    a = array.array('f')
    a.frombytes(raw)
    return a


def beat_loop(path, channels, duration, xf):
    """Start between two ticks and loop on a whole number of tick-tock periods."""
    mono = decode(path, 0, duration, 1)
    peak = max(abs(x) for x in mono)
    onsets, last = [], -RATE
    for i, x in enumerate(mono):
        if abs(x) > 0.35 * peak and i - last > 0.25 * RATE:
            onsets.append(i / RATE)
            last = i
    if len(onsets) < 6:
        raise SystemExit(f'clock: found only {len(onsets)} ticks')
    pairs = [onsets[i + 2] - onsets[i] for i in range(len(onsets) - 2)]
    period = sorted(pairs)[len(pairs) // 2]  # median tick-tock period
    start = (onsets[0] + onsets[1]) / 2  # in the quiet gap after the first tick
    count = int((duration - start - xf - 0.05) // period)
    print(f'  clock: {len(onsets)} ticks, tick-tock period {period:.4f} s, loop {count} periods')
    return start, count * period


def level(a):
    return 20 * math.log10(math.sqrt(sum(v * v for v in a) / len(a)) or 1e-9)


def layered(spec, src):
    """Each layer matched to its own level, then summed (stereo)."""
    total = None
    for layer in spec['layers']:
        path = src / layer['file']
        channels, duration = probe(path)
        if layer['start'] + spec['loop'] + spec['xf'] > duration:
            raise SystemExit(f"{layer['file']}: layer runs past the end of the recording")
        a = decode(path, layer['start'], spec['loop'] + spec['xf'], 2)
        g = 10 ** ((layer['rms'] - level(a)) / 20)
        if total is None:
            total = array.array('f', (v * g for v in a))
        else:
            n = min(len(total), len(a))
            for i in range(n):
                total[i] += a[i] * g
            del total[n:]
    return total


def make(kind, spec, src):
    if 'layers' in spec:
        return make_from(kind, spec, layered(spec, src), 2, 0, spec['loop'])
    path = src / spec['file']
    channels, duration = probe(path)
    xf = spec['xf']
    start, loop = beat_loop(path, channels, duration, xf) if spec.get('beat') else (spec['start'], spec['loop'])
    if start + loop + xf > duration:
        raise SystemExit(f'{kind}: loop runs past the end of the recording')
    a = decode(path, start, loop + xf, channels, spec.get('extra'))
    return make_from(kind, spec, a, channels, start, loop)


def make_from(kind, spec, a, channels, start, loop):
    xf = spec['xf']
    n = int(round(loop * RATE))
    x = int(round(xf * RATE))
    out = a[: n * channels]
    for i in range(x):
        t = (i / x) * (math.pi / 2)
        c, s = math.cos(t), math.sin(t)
        for ch in range(channels):
            out[i * channels + ch] = a[(n + i) * channels + ch] * c + a[i * channels + ch] * s
    rms = math.sqrt(sum(v * v for v in out) / len(out)) or 1e-9
    gain = 10 ** ((spec['rms'] - 20 * math.log10(rms)) / 20)
    target = OUT / f'{kind}.mp3'
    subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-y', '-f', 'f32le', '-ar', str(RATE), '-ac', str(channels), '-i', '-',
                    '-af', f'volume={gain:.4f},alimiter=limit=0.89:attack=2:release=60:level=disabled',
                    '-c:a', 'libmp3lame', '-q:a', '2', str(target)],
                   input=out.tobytes(), check=True)
    print(f'  {kind}: {loop:.2f} s loop from {start:.2f} s, {channels} ch, gain {20 * math.log10(gain):+.1f} dB, '
          f'{target.stat().st_size // 1024} KB')
    entry = {'file': target.name, 'loop': round(loop, 6), 'title': spec['title'], 'page': spec['page'], 'license': 'CC0'}
    if 'layers' in spec:
        entry['pages'] = [layer['page'] for layer in spec['layers']]
    return entry


def main():
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    src = pathlib.Path(sys.argv[1])
    OUT.mkdir(parents=True, exist_ok=True)
    only = sys.argv[2:]  # optional: names to rebuild (e.g. breath-in), keeping the rest of the manifest
    old = json.loads((OUT / 'manifest.json').read_text()) if (OUT / 'manifest.json').exists() else {}
    manifest = {kind: (make(kind, spec, src) if not only or kind in only else old[kind]) for kind, spec in SOUNDS.items()}
    old_clips = json.loads((OUT / 'clips.json').read_text()) if (OUT / 'clips.json').exists() else {}
    clips = {name: (make_clip(name, spec, src) if not only or name in only else old_clips[name]) for name, spec in CLIPS.items()}
    (OUT / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
    (OUT / 'clips.json').write_text(json.dumps(clips, indent=2) + '\n')
    print('wrote', OUT / 'manifest.json')


if __name__ == '__main__':
    main()
