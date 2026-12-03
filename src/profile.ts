/**
 * Pure rules: no `vscode` import, so every rule is testable with `node --test`.
 *
 * Focus plays one background sound while it is switched on. It picks the sound from where you
 * whether people are talking nearby, how you feel, and your local time of day; you can always pick
 * another one. Clock, ocean, rain, stream, night, fire, train, train by the sea and steam are real recordings
 * (BigSoundBank, CC0, see media/sounds/manifest.json); the noises and the focus music are
 * generated on your computer.
 *
 * Research behind the picks, where there is any (see autoSound, SOURCES and the README):
 * - Water sounds masked nearby speech best of five maskers (Haapakangas et al. 2011), so talking
 *   nearby gets water sounds.
 * - White and pink noise gave a small benefit for ADHD (Soderlund et al. 2007, Nigg et al. 2024).
 * - The focus music is modelled on Woods et al. 2024 (16 Hz pulse; depths are estimates).
 * Clock, night, fire, train, steam and brown noise have no study behind them;
 * the panel only shows a source when one exists.
 */

export type Energy = 'low' | 'ok' | 'wired';
/** Is anyone talking nearby? Intelligible speech is the most disruptive background sound. */
export type Talk = 'yes' | 'no';
export type DayPart = 'morning' | 'afternoon' | 'evening' | 'night';
export type ThemeMode = 'deep' | 'play' | 'night';
export type PulseDepth = 'low' | 'medium' | 'high';
export type SourceId =
  | 'woods2024'
  | 'soderlund2007'
  | 'haapakangas2011'
  | 'nigg2024'
  | 'balban2023'
  | 'haapakangas2020'
  | 'helps2014'
  | 'alvarsson2010'
  | 'vanhedger2019';

/** Every sound Focus can play, in the order the panel lists them. */
export const SOUNDS = [
  'clock',
  'ocean',
  'rain',
  'stream',
  'night',
  'fire',
  'balanced',
  'bright',
  'dark',
  'train',
  'trainsea',
  'steam',
  'focusMusic',
  'custom'
] as const;
export type SoundKind = (typeof SOUNDS)[number];
/** What the user picked: a sound, or let Focus choose. */
export type SoundChoice = 'auto' | SoundKind;

export interface Setup {
  energy: Energy;
  talk: Talk;
  sound: SoundChoice;
}

export const DEFAULT_SETUP: Setup = { energy: 'ok', talk: 'no', sound: 'auto' };

export const SOUND_NAME: Readonly<Record<SoundKind, string>> = {
  clock: 'Clock ticking',
  ocean: 'Ocean waves',
  rain: 'Rain',
  stream: 'Stream',
  night: 'Quiet night',
  fire: 'Fire',
  balanced: 'Balanced noise',
  bright: 'Bright noise',
  dark: 'Dark noise',
  train: 'Train',
  trainsea: 'Train by the sea',
  steam: 'Steam',
  focusMusic: 'Focus music',
  custom: 'My sound file'
};

/** 120 BPM: one beat is 0.5 s. */
export const MUSIC_BPM = 120;
/** A 32nd note at 120 BPM lasts 62.5 ms, which is exactly 16 Hz. */
export const PULSE_HZ = 16;
/** The pulse modulates this band of the music (Hz). */
export const PULSE_BAND_HZ = [200, 1000] as const;
/**
 * Gain swing on the pulse band per tier. ESTIMATES: Woods et al. name the tiers but give no
 * numbers we can copy, and their reports disagree on whether medium or high worked best.
 */
export const PULSE_DEPTH: Record<PulseDepth, number> = { low: 0.3, medium: 0.5, high: 0.7 };
/** Low energy gets the deepest pulse, restless the gentlest. Volume never depends on energy. */
export const ENERGY_PULSE: Record<Energy, PulseDepth> = { low: 'high', ok: 'medium', wired: 'low' };

/** Storage keys (VS Code globalState). */
export const SETUP_KEY = 'focus.setup';
/** Set when the headphones recommendation is dismissed. */
export const ANC_TIP_KEY = 'focus.ancTipDismissed';
export const LOUDNESS_KEY = 'focus.loudnessChecked';

// ------------------------------------------------------------------ sources

export interface Source {
  /** Short citation shown in the panel, e.g. "Woods et al. 2024". */
  cite: string;
  /** Full title (and journal), shown as the link tooltip. */
  title: string;
  year: number;
  /** The only URLs Focus ever opens. */
  url: string;
}

export const SOURCES: Readonly<Record<SourceId, Source>> = {
  woods2024: {
    cite: 'Woods et al. 2024',
    title: 'Rapid modulation in music supports attention in listeners with attentional difficulties. Communications Biology',
    year: 2024,
    url: 'https://doi.org/10.1038/s42003-024-07026-3'
  },
  soderlund2007: {
    cite: 'Söderlund et al. 2007',
    title: 'Listen to the noise: noise is beneficial for cognitive performance in ADHD. Journal of Child Psychology and Psychiatry',
    year: 2007,
    url: 'https://pubmed.ncbi.nlm.nih.gov/17683456/'
  },
  haapakangas2011: {
    cite: 'Haapakangas et al. 2011',
    title:
      'Effects of five speech masking sounds on performance and acoustic satisfaction. Implications for open-plan offices. Acta Acustica united with Acustica',
    year: 2011,
    url: 'https://doi.org/10.3813/AAA.918444'
  },
  nigg2024: {
    cite: 'Nigg et al. 2024',
    title:
      'Systematic review and meta-analysis: do white noise or pink noise help with task performance in youth with ADHD or with elevated attention problems? JAACAP',
    year: 2024,
    url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC11283987/'
  },
  // Sources for the optional "Clear your head" exercises before a sprint.
  balban2023: {
    cite: 'Balban et al. 2023',
    title: 'Brief structured respiration practices enhance mood and reduce physiological arousal. Cell Reports Medicine',
    year: 2023,
    url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC9873947/'
  },
  // Sources for how Focus picks a sound.
  haapakangas2020: {
    cite: 'Haapakangas et al. 2020',
    title: 'Distraction distance and perceived disturbance by noise: an analysis of 21 open-plan offices (and the revised speech-intelligibility model). Journal of the Acoustical Society of America',
    year: 2020,
    url: 'https://core.ac.uk/download/198008377.pdf'
  },
  helps2014: {
    cite: 'Helps et al. 2014',
    title: 'Different effects of adding white noise on cognitive performance of sub-, normal and super-attentive school children. PLoS ONE',
    year: 2014,
    url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC4231104/'
  },
  alvarsson2010: {
    cite: 'Alvarsson et al. 2010',
    title: 'Stress recovery during exposure to nature sound and environmental noise. International Journal of Environmental Research and Public Health',
    year: 2010,
    url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC2872309/'
  },
  vanhedger2019: {
    cite: 'Van Hedger et al. 2019',
    title: 'Of cricket chirps and car horns: the effect of nature sounds on cognitive performance. Psychonomic Bulletin & Review',
    year: 2019,
    url: 'https://link.springer.com/article/10.3758/s13423-018-1539-1'
  },
};

/** Sounds with a study behind them, and how the panel words it. */
const SOUND_SOURCE: Partial<Record<SoundKind, { id: SourceId; lead: string; note?: string }>> = {
  focusMusic: { id: 'woods2024', lead: 'Modelled on', note: 'pulse depth is an estimate' },
  stream: { id: 'haapakangas2011', lead: 'Based on' },
  ocean: { id: 'haapakangas2011', lead: 'Related to', note: 'the study used spring water' },
  rain: { id: 'haapakangas2011', lead: 'Related to', note: 'the study used spring water' },
  bright: { id: 'soderlund2007', lead: 'Source:' },
  balanced: { id: 'nigg2024', lead: 'Source:' }
};

export interface SourceView {
  id: SourceId;
  lead: string;
  cite: string;
  title: string;
  /** Extra disclosure, e.g. that pulse depths are estimates. */
  note?: string;
}

export function isSourceId(id: unknown): id is SourceId {
  return typeof id === 'string' && Object.prototype.hasOwnProperty.call(SOURCES, id);
}

/** The study behind a sound, or undefined when there is none. */
export function sourceView(kind: SoundKind): SourceView | undefined {
  const s = SOUND_SOURCE[kind];
  if (!s) return undefined;
  const view: SourceView = { id: s.id, lead: s.lead, cite: SOURCES[s.id].cite, title: SOURCES[s.id].title };
  if (s.note) view.note = s.note;
  return view;
}

// ------------------------------------------------------------------ choosing the sound

export function isSoundKind(v: unknown): v is SoundKind {
  return typeof v === 'string' && (SOUNDS as readonly string[]).includes(v);
}

/** A complete setup from stored or panel data, or undefined when something is invalid. */
export function readSetup(v: unknown): Setup | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  const energy = o.energy === 'low' || o.energy === 'ok' || o.energy === 'wired' ? o.energy : undefined;
  // Older versions stored `place`; the office stood for "people talking nearby".
  const talk = o.talk === 'yes' || o.talk === 'no' ? o.talk : o.place === 'office' ? 'yes' : o.place === 'away' ? 'no' : undefined;
  const sound = o.sound === 'auto' || isSoundKind(o.sound) ? (o.sound as SoundChoice) : undefined;
  if (!energy || !talk || !sound) return undefined;
  return { energy, talk, sound };
}

/** Local clock time of day: morning 5-12, afternoon 12-17, evening 17-21, night 21-5. */
export function dayPart(now: Date): DayPart {
  const h = now.getHours();
  if (h < 5 || h >= 21) return 'night';
  if (h < 12) return 'morning';
  if (h < 17) return 'afternoon';
  return 'evening';
}

/**
 * Focus's own pick, from what research says about each input:
 * - Talking nearby: intelligible speech is the most disruptive background sound, and performance
 *   drops once it is understandable (Haapakangas et al. 2020). Water sounds masked speech best of
 *   five maskers (Haapakangas et al. 2011), so talking always gets water: the stream (closest to
 *   the spring water tested), or steady rain when stressed.
 * - Foggy, quiet room: steady noise helps under-aroused, inattentive people (moderate brain
 *   arousal model, Sikstrom & Soderlund 2007; Soderlund et al. 2007; Helps et al. 2014), so the
 *   pick is balanced (pink) noise.
 * - Stressed, quiet room: nature sounds speed recovery from stress (Alvarsson et al. 2010) and
 *   restore attention (Van Hedger et al. 2019): ocean waves, or the quiet night after dark.
 * - Okay, quiet room: noise neither helps nor harms average attention (Helps et al. 2014), so the
 *   pick is a calm sound that suits the time of day (no study behind this part).
 * Fire is never picked automatically: its random crackles are "changing-state" sound, which
 * disrupts reading and writing more than repeated sound (Jones et al. 1993).
 */
export function autoSound(talk: Talk, energy: Energy, part: DayPart): SoundKind {
  if (talk === 'yes') return energy === 'wired' ? 'rain' : 'stream';
  if (energy === 'low') return 'balanced';
  if (energy === 'wired') return part === 'night' ? 'night' : 'ocean';
  if (part === 'night') return 'night';
  return part === 'evening' ? 'trainsea' : 'clock';
}

/** Why Focus picked it, in plain words, with the study behind the reason. */
export function autoReason(talk: Talk, energy: Energy, part: DayPart): { text: string; source?: SourceView } {
  const view = (id: SourceId, lead = 'Why:'): SourceView => ({ id, lead, cite: SOURCES[id].cite, title: SOURCES[id].title });
  if (talk === 'yes') return { text: 'Picked because people are talking: water sounds cover speech best', source: view('haapakangas2011') };
  if (energy === 'low') return { text: 'Picked because you feel foggy: steady noise can help a foggy brain focus', source: view('helps2014') };
  if (energy === 'wired') return { text: 'Picked because you feel stressed: nature sounds help you calm down', source: view('alvarsson2010') };
  return { text: `Picked for a calm ${part}` };
}

export interface SoundPlan {
  kind: SoundKind;
  /** True when Focus picked it. */
  auto: boolean;
  name: string;
  /** Why this sound: the auto reason, or "Your pick". */
  why: string;
  source?: SourceView;
  /** Focus music only: pulse depth from energy. */
  pulse?: PulseDepth;
  depth: number;
  rateHz: number;
  bpm: number;
  theme: ThemeMode;
}

export function planSound(setup: Setup, now: Date): SoundPlan {
  const part = dayPart(now);
  const auto = setup.sound === 'auto';
  const kind = auto ? autoSound(setup.talk, setup.energy, part) : (setup.sound as SoundKind);
  const reason = auto ? autoReason(setup.talk, setup.energy, part) : undefined;
  const pulse = kind === 'focusMusic' ? ENERGY_PULSE[setup.energy] : undefined;
  const plan: SoundPlan = {
    kind,
    auto,
    name: SOUND_NAME[kind],
    why: reason ? reason.text : 'Your pick',
    depth: pulse ? PULSE_DEPTH[pulse] : 0,
    rateHz: pulse ? PULSE_HZ : 0,
    bpm: kind === 'focusMusic' ? MUSIC_BPM : 0,
    theme: part === 'night' ? 'night' : setup.talk === 'yes' ? 'deep' : 'play'
  };
  // An automatic pick shows the study behind the reason; your own pick shows the sound's study.
  const source = reason ? (reason.source ?? sourceView(kind)) : sourceView(kind);
  if (source) plan.source = source;
  if (pulse) plan.pulse = pulse;
  return plan;
}

// ------------------------------------------------------------------ volume

export function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function round(value: number, digits = 2): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

/** Master gain for the player: the user's volume, never above `maxVolume`. */
export function outputGain(volume: number, maxVolume: number): number {
  return round(Math.min(clamp(volume, 0, 1), clamp(maxVolume, 0, 1)), 3);
}

// ------------------------------------------------------------------ generated music

const CHORD = {
  I7: [0, 4, 7, 11],
  Iadd9: [0, 4, 7, 14],
  ii7: [2, 5, 9, 12],
  iii7: [4, 7, 11, 14],
  IV7: [5, 9, 12, 16],
  V7sus: [7, 12, 14, 17],
  vi7: [9, 12, 16, 19]
} as const;

/** Keys the generated music rotates through. */
export const MUSIC_KEYS: ReadonlyArray<{ name: string; pc: number }> = [
  { name: 'C', pc: 0 },
  { name: 'D', pc: 2 },
  { name: 'F', pc: 5 },
  { name: 'G', pc: 7 },
  { name: 'A', pc: 9 },
  { name: 'Bb', pc: 10 }
];

/** Calm diatonic progressions (intervals above the key root, first entry = chord root). */
export const PROGRESSIONS: ReadonlyArray<ReadonlyArray<readonly number[]>> = [
  [CHORD.I7, CHORD.vi7, CHORD.IV7, CHORD.V7sus],
  [CHORD.vi7, CHORD.IV7, CHORD.Iadd9, CHORD.V7sus],
  [CHORD.IV7, CHORD.iii7, CHORD.ii7, CHORD.Iadd9],
  [CHORD.Iadd9, CHORD.iii7, CHORD.vi7, CHORD.IV7]
];

export const VOICINGS = ['root position', 'first inversion', 'drop 2'] as const;

export interface MusicVariation {
  index: number;
  key: string;
  progression: number;
  voicing: number;
  bpm: number;
  barsPerChord: number;
  /** Pad notes per chord (MIDI). */
  chords: number[][];
  /** Bass note per chord (MIDI). */
  bass: number[];
}

function voiceChord(shape: readonly number[], pc: number, voicing: number): number[] {
  let notes = shape.map((i) => 48 + pc + i).sort((a, b) => a - b);
  if (voicing === 1) notes = [...notes.slice(1), notes[0] + 12];
  else if (voicing === 2) {
    notes[notes.length - 2] -= 12;
    notes.sort((a, b) => a - b);
  }
  // Keep the pad in a warm mid register, inside the pulse band.
  if (notes[0] < 50) notes = notes.map((n) => n + 12);
  if (notes[notes.length - 1] > 81) notes = notes.map((n) => n - 12);
  return notes;
}

/**
 * The music for play number `index`: key, progression and voicing each cycle with a different
 * length, so two consecutive plays always differ in all three.
 */
export function musicVariation(index: number): MusicVariation {
  const i = Number.isFinite(index) ? Math.max(0, Math.floor(index)) : 0;
  const key = MUSIC_KEYS[i % MUSIC_KEYS.length];
  const progression = i % PROGRESSIONS.length;
  const voicing = i % VOICINGS.length;
  const shapes = PROGRESSIONS[progression];
  return {
    index: i,
    key: key.name,
    progression,
    voicing,
    bpm: MUSIC_BPM,
    barsPerChord: 2,
    chords: shapes.map((s) => voiceChord(s, key.pc, voicing)),
    bass: shapes.map((s) => {
      const n = 36 + key.pc + (s[0] % 12);
      return n > 47 ? n - 12 : n;
    })
  };
}
