# Focus Sounds for ADHD

**Calm, real background sounds that help you focus while you code, built for ADHD.**

Answer two quick questions and flip one switch. Focus picks the sound that research suggests for your moment: running water when people are talking, steady noise when you feel foggy, ocean waves when you feel stressed. Notifications go quiet while it plays, and the sound fades when you leave VS Code, a gentle cue to come back.

<img src="media/guide/overview.png" alt="The Focus panel in three states: switched off with the safe-volume check, playing Stream because people are talking, and playing Ocean waves with the Breathe exercise open" width="900">

## Why Focus

- **One switch, no setup.** No timers, no accounts, no playlists.
- **Real recordings.** A ticking pendulum clock, ocean waves, rain, a mountain stream, a quiet night, a fireplace, a train, a train by the sea and steam, all recorded for real and looped without a seam.
- **Picked by research, not guesswork.** Every automatic pick shows its reason and links the study behind it.
- **Stays out of your way.** Do Not Disturb turns on while it plays. Your theme stays as it is.
- **Private.** Everything runs on your computer. No telemetry, no streaming, no network calls.

## Get started

1. Click the **Focus** icon (a wave with a dot) in the activity bar on the left.
2. Answer **Anyone talking near you?** and **How do you feel?**
3. Flip the **Focus sound** switch on.

<img src="media/guide/2-on.png" alt="Focus switched on: Stream is playing, with the reason it was picked and the study behind it, the Sound dropdown and the volume slider" width="340">

The first time, Focus offers a quick **safe-volume check**: play a test sound, then set your computer's volume so it feels comfortable and you could still hear someone talking at arm's length.

Want a different sound? Use the **Sound** dropdown. It marks the sound recommended for your answers, and **Auto** hands the choice back to Focus.

## How Focus picks your sound

| Your answers | Focus picks | Why |
|---|---|---|
| People talking nearby | **Stream** (steady **Rain** if you feel stressed) | Understandable speech is the most distracting background sound ([Haapakangas et al. 2020](https://core.ac.uk/download/198008377.pdf)), and running water hides it best ([Haapakangas et al. 2011](https://doi.org/10.3813/AAA.918444)). |
| Quiet, feeling foggy | **Balanced noise** | Steady noise helps under-aroused, inattentive people focus ([Sikström & Söderlund 2007](https://www.gu.se/sites/default/files/2022-11/GS%20Psych%20Rev.pdf); [Helps et al. 2014](https://pmc.ncbi.nlm.nih.gov/articles/PMC4231104/); [Nigg et al. 2024](https://pmc.ncbi.nlm.nih.gov/articles/PMC11283987/)). |
| Quiet, feeling stressed | **Ocean waves** (**Quiet night** after dark) | Nature sounds speed recovery from stress ([Alvarsson et al. 2010](https://pmc.ncbi.nlm.nih.gov/articles/PMC2872309/)) and restore attention ([Van Hedger et al. 2019](https://link.springer.com/article/10.3758/s13423-018-1539-1)). |
| Quiet, feeling okay | **Clock ticking** by day, **Train by the sea** in the evening, **Quiet night** at night | Noise neither helps nor harms average attention, so this is simply a calm sound for your local time of day. No study is behind this choice. |

Focus checks your local time every minute and changes the sound when the time of day changes. It never picks **Fire** on its own: random crackles distract more during reading and writing than steady, repeated sound ([Jones, Macken & Murray 1993](https://link.springer.com/content/pdf/10.3758/BF03208264.pdf)). You can still choose it yourself. The research effects are modest and vary from person to person, so if a pick doesn't suit you, choose another.

## The sounds

| Sound | What you hear |
|---|---|
| **Clock ticking** | An old grandfather clock in a quiet room, tick and tock |
| **Ocean waves** | Small waves and froth on a beach |
| **Rain** | Summer rain on a terrace |
| **Stream** | A mountain stream on a wooded slope |
| **Quiet night** | Insects singing in the dark |
| **Fire** | A crackling fireplace |
| **Train** | Riding inside an old railcar |
| **Train by the sea** | The same railcar with the sea shore outside |
| **Steam** | A soft, steady hiss of steam |
| **Balanced, Bright, Dark noise** | Pink, white and brown noise |
| **Focus music** | Generated music with a gentle 16 Hz pulse, *modelled on* [Woods et al. 2024](https://doi.org/10.1038/s42003-024-07026-3) |
| **My sound file** | Any audio file on your computer, such as a chant or song you own |

The panel labels every recorded sound **Real recording**. Recordings are never swapped for generated stand-ins: if one fails to load, the panel says so.

### My sound file

Choose **Choose a sound file...** in the Sound dropdown to loop any MP3 or WAV on your computer. It plays only on your computer and is never copied into the extension. Use recordings you have the right to play. Sounds with words, like chants and songs, are never picked automatically, because words pull attention when you read or write code ([irrelevant-speech review](https://pmc.ncbi.nlm.nih.gov/articles/PMC10162369/)).

## Breathe, any time

<img src="media/guide/3-breathe.png" alt="The Breathe exercise: a ring that grows and shrinks with your breath, below the sound controls" width="340">

**Breathe** sits at the bottom of the panel. It works whether or not the sound is on.

| Exercise | What you do | Based on |
|---|---|---|
| **Breathe** (1 min) | Follow the ring and the real breath sounds: two breaths in through the nose, one long breath out through the mouth | [Balban et al. 2023](https://pmc.ncbi.nlm.nih.gov/articles/PMC9873947/): this "cyclic sighing" lifted mood more than mindfulness meditation (the study used 5 minutes a day) |
| **Park a thought** (15 s) | Tap what is nagging you and when you'll deal with it. It waits in the panel until you mark it done. | [Masicampo & Baumeister 2011](https://pubmed.ncbi.nlm.nih.gov/21688924/): planning when to finish a task stopped it from intruding |

## While Focus is on

- The sound fades when you switch away from VS Code and returns when you come back.
- Do Not Disturb is on, and turns back off when you switch Focus off.
- Closing or switching the side bar keeps the sound playing.
- The status bar shows what is playing; click it to open Focus.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `focus.volume` | `0.35` | Your preferred level (0-1). The panel's slider changes it. |
| `focus.maxVolume` | `0.5` | Hard cap (0-1) for everything Focus plays |
| `focus.doNotDisturb` | `true` | Turn on Do Not Disturb while Focus is on |
| `focus.customSound` | `""` | The audio file used as **My sound file** |
| `focus.themeShift` | `false` | Opt in to switching color and icon theme while Focus is on (`focus.modeThemes`). The default themes come from the One Dark Pro, Atom One Dark and Material Icon Theme extensions, which you install yourself; a missing theme is skipped. |

VS Code lets extensions *toggle* Do Not Disturb but not read it. If you keep it on all the time, set `focus.doNotDisturb` to `false`.

**Commands** (Command Palette): Focus: Turn On or Off, Turn On, Turn Off, Show Panel, Choose Sound File, Check Loudness.

## Troubleshooting

| Problem | Fix |
|---|---|
| No sound | Press **Start sound** if the panel shows it. Check your computer's volume, the Focus volume slider, and that VS Code is in front. Still silent? Open **View > Output** and pick **Focus** to see what happened. |
| Do Not Disturb is off after using Focus | You had it on before. Set `focus.doNotDisturb` to `false`. |
| A sound is uncomfortable | Lower the volume, pick another sound, or switch Focus off. |

## Privacy and safety

- No telemetry and no network calls. Your answers and parked thoughts stay in VS Code's local storage. The only links Focus opens are the study citations, in your browser, when you click them.
- Every setting Focus changes is put back when you switch it off, when VS Code closes, and after a crash.
- Volume never goes above `focus.maxVolume`.

> **Focus is a focus aid, not a medical tool.** It does not diagnose, treat or claim to improve ADHD or any other condition. If a sound feels bad, switch it off.

## Credits

The recordings are by Joseph Sardin, [BigSoundBank](https://bigsoundbank.com), released as [CC0 (public domain)](https://bigsoundbank.com/droit.html):
[Grandfather clock, ticking](https://bigsoundbank.com/grandfather-clock-ticking-s1567.html) ·
[Small waves, froth and beach](https://bigsoundbank.com/small-waves-froth-and-beach-s1447.html) ·
[Summer rain on terrace](https://bigsoundbank.com/summer-rain-on-terrace-s1019.html) ·
[Mountain stream #1](https://bigsoundbank.com/mountain-stream-1-s2754.html) ·
[Insect song #4](https://bigsoundbank.com/insect-song-4-s3187.html) ·
[Fireplace #3](https://bigsoundbank.com/fireplace-3-s2855.html) ·
[Car micheline](https://bigsoundbank.com/car-micheline-s0212.html) ·
[Sea of the beach of Dellec #2](https://bigsoundbank.com/sea-of-the-beach-of-dellec-2-s2565.html) ·
[Pressure cooker](https://bigsoundbank.com/pressure-cooker-s0805.html) ·
[Sigh by the nose](https://bigsoundbank.com/sigh-by-the-nose-s1404.html) ·
[Sigh by the mouth](https://bigsoundbank.com/sigh-by-the-mouth-s1405.html)

## License

The code is [MIT licensed](https://github.com/KalanaHE/focus-vscode-ext/blob/main/LICENSE). The recordings are CC0 (see Credits).

## Development

```bash
npm install
npm test                       # builds, then runs the unit tests
npm run package                # builds focus-sounds-adhd-<version>.vsix (README images link to this repo)
node scripts/render-guide.js   # re-renders media/guide/ (macOS, Google Chrome, ffmpeg)
node scripts/probe-audio.mjs   # plays every sound in headless Chrome and checks each loop
python3 scripts/make-sounds.py <downloads>  # rebuilds media/sounds from the BigSoundBank files
```

Requires VS Code 1.147 or later. Code layout: `src/profile.ts` (which sound to pick, sources), `src/session.ts` (switch, fade, Do Not Disturb, crash recovery), `src/player.ts` and `media/player.js` (panel and sound engine), `media/sounds/` (recorded loops).
