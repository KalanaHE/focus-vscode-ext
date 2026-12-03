import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  autoReason,
  autoSound,
  dayPart,
  isSourceId,
  musicVariation,
  outputGain,
  planSound,
  readSetup,
  sourceView,
  SOUNDS,
  SOURCES,
  type DayPart,
  type Energy,
  type Talk
} from '../profile';

const at = (h: number, m = 0) => new Date(2026, 11, 2, h, m);

describe('local time of day', () => {
  it('morning 5-12, afternoon 12-17, evening 17-21, night 21-5', () => {
    const cases: Array<[number, number, DayPart]> = [
      [4, 59, 'night'],
      [5, 0, 'morning'],
      [11, 59, 'morning'],
      [12, 0, 'afternoon'],
      [16, 59, 'afternoon'],
      [17, 0, 'evening'],
      [20, 59, 'evening'],
      [21, 0, 'night'],
      [0, 30, 'night']
    ];
    for (const [h, m, part] of cases) assert.equal(dayPart(at(h, m)), part, `${h}:${m}`);
  });
});

describe('Focus picks the sound from research', () => {
  const parts: DayPart[] = ['morning', 'afternoon', 'evening', 'night'];

  it('talking nearby: always a water sound (it masks speech best); steady rain when stressed', () => {
    for (const part of parts) {
      assert.equal(autoSound('yes', 'low', part), 'stream');
      assert.equal(autoSound('yes', 'ok', part), 'stream');
      assert.equal(autoSound('yes', 'wired', part), 'rain');
    }
  });

  it('foggy in a quiet room: steady (pink) noise, which helps under-aroused attention', () => {
    for (const part of parts) assert.equal(autoSound('no', 'low', part), 'balanced');
  });

  it('stressed in a quiet room: nature sounds (ocean, quiet night after dark)', () => {
    assert.equal(autoSound('no', 'wired', 'afternoon'), 'ocean');
    assert.equal(autoSound('no', 'wired', 'night'), 'night');
  });

  it('okay in a quiet room: a calm sound for the time of day; fire is never picked automatically', () => {
    assert.equal(autoSound('no', 'ok', 'morning'), 'clock');
    assert.equal(autoSound('no', 'ok', 'afternoon'), 'clock');
    assert.equal(autoSound('no', 'ok', 'evening'), 'trainsea');
    assert.equal(autoSound('no', 'ok', 'night'), 'night');
    for (const talk of ['yes', 'no'] as Talk[]) {
      for (const energy of ['low', 'ok', 'wired'] as Energy[]) {
        for (const part of parts) assert.notEqual(autoSound(talk, energy, part), 'fire');
      }
    }
  });

  it('every reason that rests on a study names it', () => {
    assert.equal(autoReason('yes', 'ok', 'morning').source?.id, 'haapakangas2011');
    assert.equal(autoReason('no', 'low', 'morning').source?.id, 'helps2014');
    assert.equal(autoReason('no', 'wired', 'morning').source?.id, 'alvarsson2010');
    assert.equal(autoReason('no', 'ok', 'morning').source, undefined, 'the time-of-day choice has no study');
  });

  it('older saved answers (office / elsewhere) still load', () => {
    assert.deepEqual(readSetup({ place: 'office', energy: 'ok', sound: 'auto' }), { talk: 'yes', energy: 'ok', sound: 'auto' });
    assert.deepEqual(readSetup({ place: 'away', energy: 'low', sound: 'clock' }), { talk: 'no', energy: 'low', sound: 'clock' });
  });
});

describe('sound plan', () => {
  it('auto: the reason says why, with its study', () => {
    const p = planSound({ talk: 'yes', energy: 'wired', sound: 'auto' }, at(9));
    assert.equal(p.kind, 'rain');
    assert.equal(p.auto, true);
    assert.match(p.why, /people are talking/);
    assert.equal(p.source?.id, 'haapakangas2011');
  });

  it('your pick is played as is', () => {
    const p = planSound({ talk: 'yes', energy: 'ok', sound: 'steam' }, at(9));
    assert.equal(p.kind, 'steam');
    assert.equal(p.auto, false);
    assert.equal(p.why, 'Your pick');
  });

  it('only focus music is pulsed: 16 Hz, 120 BPM, depth from energy', () => {
    const low = planSound({ talk: 'no', energy: 'low', sound: 'focusMusic' }, at(9));
    assert.deepEqual([low.rateHz, low.bpm, low.depth, low.pulse], [16, 120, 0.7, 'high']);
    assert.equal(planSound({ talk: 'no', energy: 'wired', sound: 'focusMusic' }, at(9)).depth, 0.3);
    for (const kind of SOUNDS.filter((k) => k !== 'focusMusic')) {
      const p = planSound({ talk: 'no', energy: 'low', sound: kind }, at(9));
      assert.equal(p.rateHz, 0, `${kind} is never pulsed`);
      assert.equal(p.depth, 0);
    }
  });

  it('theme mode: night at night, deep in the office, play elsewhere', () => {
    assert.equal(planSound({ talk: 'yes', energy: 'ok', sound: 'auto' }, at(10)).theme, 'deep');
    assert.equal(planSound({ talk: 'no', energy: 'ok', sound: 'auto' }, at(10)).theme, 'play');
    assert.equal(planSound({ talk: 'yes', energy: 'ok', sound: 'auto' }, at(22)).theme, 'night');
  });
});

describe('sources', () => {
  it('a source is shown only where a study exists', () => {
    assert.equal(sourceView('focusMusic')?.id, 'woods2024');
    assert.match(sourceView('focusMusic')?.note ?? '', /estimate/);
    assert.equal(sourceView('stream')?.lead, 'Based on');
    assert.equal(sourceView('ocean')?.lead, 'Related to');
    assert.equal(sourceView('bright')?.id, 'soderlund2007');
    assert.equal(sourceView('balanced')?.id, 'nigg2024');
    for (const kind of ['clock', 'night', 'fire', 'dark', 'train', 'trainsea', 'steam'] as const) {
      assert.equal(sourceView(kind), undefined, kind);
    }
  });

  it('every source (sounds and exercises) is in the table with an https link', () => {
    for (const id of Object.keys(SOURCES)) {
      assert.ok(isSourceId(id), id);
      assert.match(SOURCES[id as keyof typeof SOURCES].url, /^https:\/\//);
    }
    assert.equal(isSourceId('evil'), false);
  });
});

describe('setup from the panel', () => {
  it('accepts a complete setup and rejects anything else', () => {
    assert.deepEqual(readSetup({ talk: 'yes', energy: 'low', sound: 'auto' }), { talk: 'yes', energy: 'low', sound: 'auto' });
    assert.deepEqual(readSetup({ talk: 'no', energy: 'ok', sound: 'clock', extra: 1 }), { talk: 'no', energy: 'ok', sound: 'clock' });
    assert.equal(readSetup({ place: 'moon', energy: 'ok', sound: 'auto' }), undefined);
    assert.equal(readSetup({ talk: 'no', energy: 'ok', sound: 'jazz' }), undefined);
    assert.equal(readSetup(null), undefined);
  });
});

describe('volume and focus music', () => {
  it('the gain never exceeds maxVolume', () => {
    assert.equal(outputGain(0.9, 0.5), 0.5);
    assert.equal(outputGain(0.3, 0.5), 0.3);
    assert.equal(outputGain(2, 3), 1);
    assert.equal(outputGain(-1, 0.5), 0);
  });

  it('consecutive plays of the focus music differ in key, progression and voicing', () => {
    for (let i = 0; i < 20; i++) {
      const a = musicVariation(i);
      const b = musicVariation(i + 1);
      assert.notEqual(a.key, b.key);
      assert.notEqual(a.progression, b.progression);
      assert.notEqual(a.voicing, b.voicing);
      assert.equal(a.bpm, 120);
    }
  });
});
