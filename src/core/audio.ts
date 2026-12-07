import { EngineFx, type EngineFxFrame, type EngineShape, type SoundEventCounts } from './engineFx';
import { LoopVoices, seamBuffer } from './engineLoops';
import { clamp } from './math';
import { RollingFx } from './rollingFx';
import type { RollingFrame, RollingLevels } from './rollingLevels';

/** The driven car's state for a frame, plus what the rest of the mix needs. */
export interface AudioFrame extends EngineFxFrame {
  speed: number;
  slide: number;
  /** What is under the car's wheels (kerbs, gravel…), for its rolling sounds. */
  roll: RollingFrame;
  /** Recorded engine bank to play (a key of ENGINE_BANKS); the synth is used without one. */
  bank: string;
  active: boolean;
}

export interface EngineLoop {
  file: string;
  /**
   * Steady engine speed of the recording and its cylinder count: together they
   * give the firing frequency of the loop (rpm·cyl/120 Hz), the strongest line
   * of its spectrum.
   */
  rpm: number;
  cyl: number;
}

/**
 * Real engine recordings (see public/sounds/CREDITS.md), lowest rpm first.
 * Each loop is pitched to the firing frequency of the simulated engine and
 * neighbouring loops crossfade on a log scale.
 */
export const ENGINE_BANKS: Record<string, EngineLoop[]> = {
  highway: [
    { file: 'i4s_idle', rpm: 877, cyl: 4 },
    { file: 'i4_rev', rpm: 2274, cyl: 4 },
    { file: 'f4_rev', rpm: 5472, cyl: 4 },
  ],
  drift: [
    { file: 'i6_idle', rpm: 757, cyl: 6 },
    { file: 'i6t_rev', rpm: 3530, cyl: 6 },
    { file: 'v6_rev', rpm: 4111, cyl: 6 },
  ],
  // The off-roader's lazy straight six: the drift car's six-cylinder recordings, without its high-revving V6.
  crawler: [
    { file: 'i6_idle', rpm: 757, cyl: 6 },
    { file: 'i6t_rev', rpm: 3530, cyl: 6 },
  ],
  // Built by scripts/build-engine-loops.cjs: a V6 race engine low down, a 2012
  // F1 V8 high up, spaced so the loudest loop never plays below 0.8× or above
  // 1.25× its recorded speed between idle and the redline. No gearshift sweeps
  // through a crossfade: the top loop alone covers ~10 100 rpm to the limiter
  // (upshifts drop from 12 300 to ~10 400 rpm), the one below ~8 200 to
  // ~10 100 rpm (downshifts under braking land between 8 800 and 9 900).
  f1: [
    { file: 'f1_v6_a', rpm: 3767.7, cyl: 6 },
    { file: 'f1_v6_b', rpm: 5714.7, cyl: 6 },
    { file: 'f1_v6_c', rpm: 7037.2, cyl: 6 },
    { file: 'f1_v8_a', rpm: 7140.9, cyl: 8 },
    { file: 'f1_v8_b', rpm: 8048.1, cyl: 8 },
  ],
};

/** Gain and playback rate of each loop of a bank for an engine speed. */
export interface LoopMix {
  weight: number;
  rate: number;
}

/**
 * Share of the (log) interval between two neighbouring loops over which they
 * crossfade, centred on its middle; 1 by default. The F1 loops are strongly
 * tonal: two of them pitched to the same firing frequency beat against each
 * other (their fundamentals drift in and out of phase, the note swells and
 * drops out), so they overlap only briefly.
 */
export const CROSSFADE_WIDTH: Record<string, number> = { f1: 0.25 };

/**
 * Equal-power crossfade between the two loops whose firing frequencies
 * bracket the engine's (rpm·cylinders), each one resampled to match it. The
 * crossfade spans `width` of the interval between them, around its middle.
 */
export function bankMix(loops: EngineLoop[], rpm: number, cylinders: number, width = 1): LoopMix[] {
  const fire = Math.max(rpm, 300) * cylinders;
  const x = Math.log(fire);
  const pts = loops.map((l) => Math.log(l.rpm * l.cyl));
  // Position between loops a and b (0 at a, 1 at b), squeezed into the crossfade zone.
  const fade = (a: number, b: number) => clamp(((x - pts[a]) / (pts[b] - pts[a]) - 0.5) / width + 0.5, 0, 1) * Math.PI * 0.5;
  return loops.map((l, i) => {
    let weight: number;
    if (x <= pts[i]) weight = i === 0 ? 1 : Math.sin(fade(i - 1, i));
    else weight = i === pts.length - 1 ? 1 : Math.cos(fade(i, i + 1));
    return { weight, rate: clamp(fire / (l.rpm * l.cyl), 0.25, 3) };
  });
}

/** The loudest loop of a bank at an engine speed, and the rate it plays at. */
export function dominantLoop(loops: EngineLoop[], rpm: number, cylinders: number, width = 1): { file: string; rate: number } | null {
  const mix = bankMix(loops, rpm, cylinders, width);
  let best = -1;
  for (let i = 0; i < mix.length; i++) if (best < 0 || mix[i].weight > mix[best].weight) best = i;
  return best < 0 ? null : { file: loops[best].file, rate: mix[best].rate };
}

/** Level of the recorded engine relative to the rest of the mix. */
const SAMPLE_LEVEL = 0.45;

/**
 * Time constants (s) of the engine's level changes: the engine bus (shift dip,
 * limiter chop) and the load heard in the recordings (throttle).
 */
export const ENGINE_SMOOTHING = { bus: 0.02, load: 0.05 };

/** Target gains of the engine bus and of the recorded engine for a frame's shape. */
export function engineLevels(shape: EngineShape): { bus: number; samples: number } {
  return { bus: shape.level * (1 - shape.chop), samples: SAMPLE_LEVEL * (0.4 + 0.6 * shape.throttle) };
}

/** Recorded tyre squeal (see public/sounds/CREDITS.md) and its level at a full slide. */
const SQUEAL_FILE = 'tyre_squeal';
const SQUEAL_LEVEL = 0.27;

/**
 * Builds a seamless loop from a recording: drops `skip` seconds at the start
 * (decoder warm-up), then blends the last `fade` seconds back over the head
 * with an equal-power crossfade, and normalises it to a steady loudness.
 */
function crossfadeLoop(ctx: BaseAudioContext, raw: AudioBuffer, skip: number, fade: number): AudioBuffer {
  const sr = raw.sampleRate;
  const x = raw.getChannelData(0);
  const a = Math.round(skip * sr);
  const f = Math.round(fade * sr);
  const len = x.length - a - f;
  const out = ctx.createBuffer(1, len, sr);
  const y = out.getChannelData(0);
  let sum = 0;
  for (let i = 0; i < len; i++) {
    let v = x[a + i];
    if (i < f) {
      const k = (i / f) * Math.PI * 0.5;
      v = v * Math.sin(k) + x[a + len + i] * Math.cos(k);
    }
    y[i] = v;
    sum += v * v;
  }
  const gain = 0.2 / Math.sqrt(sum / len || 1);
  for (let i = 0; i < len; i++) y[i] *= gain;
  return out;
}

/** Soft pad chords (Hz), slowly cycling. */
const CHORDS = [
  [130.81, 196.0, 246.94, 329.63],
  [110.0, 164.81, 261.63, 329.63],
  [87.31, 174.61, 220.0, 329.63],
  [98.0, 146.83, 246.94, 293.66],
];

/**
 * Engine = looped real recordings pitched to the simulated rpm, with a
 * throttle-dependent low-pass (a synthesised sawtooth/square stack stands
 * in until they load, or if they cannot). Tyres = a looped recorded squeal
 * (filtered noise until it loads), wind = filtered noise, impacts = a short pitched-down sine with a noise burst. The context is
 * created on the first user gesture, as browsers require.
 *
 * Drivetrain events come from the car's EngineFx: a band-passed noise crack
 * on upshifts with a dip of the engine while the drive is cut, a throttle
 * blip on downshifts, salvos of exhaust pops after a high-rev lift-off, and
 * a square-wave chop of the engine bus on the rev limiter. Their strength
 * comes from the mode's EngineSound. Its RollingFx adds what the wheels
 * roll on: kerb rumble, gravel, grass, sand, the plank, locked wheels and
 * the groan at the limit. The driven car's engine bus, one-shots and
 * rolling sounds meet in its own output node (`carOut`), the place where a
 * spatialiser per car will go when other cars are heard.
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private engGain!: GainNode;
  private engFilter!: BiquadFilterNode;
  private osc: OscillatorNode[] = [];
  private oscGain: GainNode[] = [];
  private windGain!: GainNode;
  private windFilter!: BiquadFilterNode;
  private tyreGain!: GainNode;
  private tyreFilter!: BiquadFilterNode;
  private musicGain!: GainNode;
  private voices: OscillatorNode[] = [];
  private noise!: AudioBuffer;
  private chord = 0;
  private chordT = 0;
  private volume = 0.7;
  private music = true;
  private samples = new Map<string, AudioBuffer>();
  private smpFilter!: BiquadFilterNode;
  private smpGain!: GainNode;
  private bank = '';
  private layers: { voices: LoopVoices; loop: EngineLoop }[] = [];
  private squeal: { src: AudioBufferSourceNode; gain: GainNode } | null = null;
  /** Bright noise for the cracks and pops (the shared noise is too dark). */
  private white!: AudioBuffer;
  /** Output of the driven car (engine bus + its one-shots), into the master. */
  private carOut!: GainNode;
  /** Engine bus (synth + recordings): the shift dip and the limiter chop act here. */
  private engBus!: GainNode;
  private chopLfo!: OscillatorNode;
  private chopDepth!: GainNode;
  /** Gearbox and exhaust sounds of the driven car. */
  private car = new EngineFx();
  /** Rolling sounds of the driven car. */
  private wheels = new RollingFx();
  /** What the recorded engine plays for the last frame (for debugging). */
  private loopInfo: { rpm: number; file: string; rate: number } | null = null;

  get ready(): boolean {
    return this.ctx !== null;
  }

  get suspended(): boolean {
    return this.ctx?.state === 'suspended';
  }

  init(): void {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    try {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctor();
    } catch {
      this.ctx = null;
      return;
    }
    const ctx = this.ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.volume;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 3;
    this.master.connect(comp).connect(ctx.destination);

    // Noise buffer shared by wind, tyres, impacts. Long enough that the wind
    // does not repeat a recognisable pattern, and filtered twice round so its
    // end runs straight into its start (no click once per turn).
    const len = ctx.sampleRate * 6;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    let b = 0;
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < len; i++) {
        b = 0.97 * b + 0.03 * data[i];
        if (pass === 1) data[i] = b * 6;
      }
    }
    this.white = ctx.createBuffer(1, ctx.sampleRate / 2, ctx.sampleRate);
    const w = this.white.getChannelData(0);
    for (let i = 0; i < w.length; i++) w[i] = Math.random() * 2 - 1;

    // Engine
    this.carOut = ctx.createGain();
    this.carOut.connect(this.master);
    this.car.connect(ctx, this.white, this.carOut);
    this.wheels.connect(ctx, this.white, this.noise, this.carOut);
    this.engBus = ctx.createGain();
    this.engBus.connect(this.carOut);
    // Rev limiter: a square LFO added to the bus gain, silent until it gets a depth.
    this.chopLfo = ctx.createOscillator();
    this.chopLfo.type = 'square';
    this.chopLfo.frequency.value = 20;
    this.chopDepth = ctx.createGain();
    this.chopDepth.gain.value = 0;
    this.chopLfo.connect(this.chopDepth).connect(this.engBus.gain);
    this.chopLfo.start();
    this.engFilter = ctx.createBiquadFilter();
    this.engFilter.type = 'lowpass';
    this.engFilter.Q.value = 0.8;
    this.engGain = ctx.createGain();
    this.engGain.gain.value = 0;
    this.engFilter.connect(this.engGain).connect(this.engBus);
    const types: OscillatorType[] = ['sawtooth', 'square', 'sawtooth', 'triangle'];
    const gains = [0.5, 0.28, 0.12, 0.35];
    for (let i = 0; i < types.length; i++) {
      const o = ctx.createOscillator();
      o.type = types[i];
      o.frequency.value = 50;
      o.detune.value = (i - 1.5) * 7;
      const g = ctx.createGain();
      g.gain.value = gains[i];
      o.connect(g).connect(this.engFilter);
      o.start();
      this.osc.push(o);
      this.oscGain.push(g);
    }
    this.smpFilter = ctx.createBiquadFilter();
    this.smpFilter.type = 'lowpass';
    this.smpFilter.Q.value = 0.5;
    this.smpGain = ctx.createGain();
    this.smpGain.gain.value = 0;
    this.smpFilter.connect(this.smpGain).connect(this.engBus);
    void this.loadSamples(ctx);

    const noiseSrc = (filter: BiquadFilterNode, gain: GainNode) => {
      const src = ctx.createBufferSource();
      src.buffer = this.noise;
      src.loop = true;
      src.playbackRate.value = 0.7 + Math.random() * 0.6;
      src.connect(filter).connect(gain).connect(this.master);
      src.start();
    };
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'lowpass';
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    noiseSrc(this.windFilter, this.windGain);
    this.tyreFilter = ctx.createBiquadFilter();
    this.tyreFilter.type = 'bandpass';
    this.tyreFilter.frequency.value = 900;
    this.tyreFilter.Q.value = 3;
    this.tyreGain = ctx.createGain();
    this.tyreGain.gain.value = 0;
    noiseSrc(this.tyreFilter, this.tyreGain);

    // Ambient pad with a soft feedback delay.
    this.musicGain = ctx.createGain();
    this.musicGain.gain.value = 0;
    const padFilter = ctx.createBiquadFilter();
    padFilter.type = 'lowpass';
    padFilter.frequency.value = 900;
    const delay = ctx.createDelay(2);
    delay.delayTime.value = 0.6;
    const fb = ctx.createGain();
    fb.gain.value = 0.35;
    padFilter.connect(this.musicGain);
    padFilter.connect(delay);
    delay.connect(fb).connect(delay);
    delay.connect(this.musicGain);
    this.musicGain.connect(this.master);
    for (let i = 0; i < 4; i++) {
      const o = ctx.createOscillator();
      o.type = i % 2 ? 'triangle' : 'sine';
      o.frequency.value = CHORDS[0][i];
      o.detune.value = (Math.random() - 0.5) * 8;
      const g = ctx.createGain();
      g.gain.value = 0.25;
      o.connect(g).connect(padFilter);
      o.start();
      this.voices.push(o);
    }
  }

  private async loadSamples(ctx: AudioContext): Promise<void> {
    // Engine loops get a clean seam once decoded (see engineLoops.ts), whatever the decoder did at their ends.
    const loopRpm = new Map(Object.values(ENGINE_BANKS).flatMap((b) => b.map((l) => [l.file, l.rpm] as const)));
    const files = new Set(loopRpm.keys());
    files.add(SQUEAL_FILE);
    await Promise.all(
      [...files].map(async (file) => {
        try {
          const res = await fetch(`${import.meta.env.BASE_URL}sounds/${file}.mp3`);
          if (!res.ok) return;
          const raw = await ctx.decodeAudioData(await res.arrayBuffer());
          const rpm = loopRpm.get(file);
          this.samples.set(file, rpm ? seamBuffer(ctx, raw, rpm) : raw);
        } catch {
          // Missing or undecodable: that bank keeps the synth.
        }
      }),
    );
    const raw = this.samples.get(SQUEAL_FILE);
    if (!raw) return;
    const src = ctx.createBufferSource();
    src.buffer = crossfadeLoop(ctx, raw, 0.25, 0.5);
    src.loop = true;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    src.connect(gain).connect(this.master);
    src.start();
    this.squeal = { src, gain };
  }

  /** Starts the loops of a bank (stopping the previous one), or none. */
  private setBank(ctx: AudioContext, bank: string): void {
    for (const l of this.layers) l.voices.stop();
    this.layers = [];
    this.bank = bank;
    for (const loop of ENGINE_BANKS[bank] ?? []) {
      this.layers.push({ voices: new LoopVoices(ctx, this.samples.get(loop.file)!, loop.rpm, this.smpFilter), loop });
    }
  }

  setVolume(v: number): void {
    this.volume = clamp(v, 0, 1);
    if (this.ctx) this.master.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.1);
  }

  setMusic(on: boolean): void {
    this.music = on;
  }

  /** Sound events of the driven car since the last `resetEvents()` (a copy). */
  get eventCounts(): SoundEventCounts {
    return this.car.counts;
  }

  resetEvents(): void {
    this.car.resetCounts();
  }

  /** Rolling sound levels of the driven car's last frame (computed with the sound off too). */
  get rolling(): Readonly<RollingLevels> {
    return this.wheels.last;
  }

  /** Engine rpm of the last frame, the loudest loop of its bank and that loop's playback rate. */
  get engineLoop(): { rpm: number; file: string; rate: number } | null {
    return this.loopInfo;
  }

  update(dt: number, f: AudioFrame): void {
    const ctx = this.ctx;
    // Events are detected even before the context exists, so the counters stay meaningful.
    const audible = ctx !== null && f.active && this.volume > 0 && ctx.state === 'running';
    const shape = f.active ? this.car.update(dt, f, audible) : this.car.idle(f.throttle);
    if (f.active) this.wheels.update(f.roll, audible);
    else this.wheels.idle();
    const top = ENGINE_BANKS[f.bank] ? dominantLoop(ENGINE_BANKS[f.bank], f.rpm, f.sound.cylinders, CROSSFADE_WIDTH[f.bank]) : null;
    this.loopInfo = top && { rpm: Math.round(f.rpm), file: top.file, rate: +top.rate.toFixed(3) };
    if (!ctx) return;
    const t = ctx.currentTime;
    const tc = 0.05;
    const on = f.active ? 1 : 0;
    const snd = f.sound;
    // Sound throttle: a downshift blip briefly opens the engine up.
    const th = shape.throttle;
    this.chopLfo.frequency.setTargetAtTime(snd.limiterHz, t, 0.05);
    this.chopDepth.gain.setTargetAtTime(shape.chop, t, 0.01);
    const levels = engineLevels(shape);
    this.engBus.gain.setTargetAtTime(levels.bus, t, ENGINE_SMOOTHING.bus);

    const fire = (f.rpm / 60) * (snd.cylinders / 2);
    const mult = [1, 0.5, 2, 1.01];
    for (let i = 0; i < this.osc.length; i++) this.osc[i].frequency.setTargetAtTime(Math.max(20, fire * mult[i]), t, 0.03);
    this.oscGain[2].gain.setTargetAtTime(0.06 + snd.brightness * 0.16, t, 0.2);
    this.engFilter.frequency.setTargetAtTime(220 + fire * 1.6 + th * (700 + 1600 * snd.brightness), t, tc);

    const loops = ENGINE_BANKS[f.bank];
    const loaded = !!loops && loops.every((l) => this.samples.has(l.file));
    if ((loaded ? f.bank : '') !== this.bank) this.setBank(ctx, loaded ? f.bank : '');
    const sampled = this.layers.length > 0;
    this.engGain.gain.setTargetAtTime(sampled ? 0 : on * (0.045 + th * 0.07), t, tc);
    if (sampled) {
      const mix = bankMix(this.layers.map((l) => l.loop), f.rpm, snd.cylinders, CROSSFADE_WIDTH[this.bank]);
      for (let i = 0; i < this.layers.length; i++) this.layers[i].voices.update(dt, t, mix[i].rate, mix[i].weight);
      // Off throttle the engine is muffled and quieter; on load it opens up.
      this.smpFilter.frequency.setTargetAtTime(1200 + th * (5000 + 6000 * snd.brightness), t, tc);
      this.smpGain.gain.setTargetAtTime(on * levels.samples, t, ENGINE_SMOOTHING.load);
    }

    const sp = clamp(f.speed / 70, 0, 1.6);
    this.windFilter.frequency.setTargetAtTime(250 + sp * 1400, t, 0.2);
    this.windGain.gain.setTargetAtTime(on * sp * sp * 0.12, t, 0.2);
    const sq = clamp(f.slide, 0, 1) * clamp(f.speed / 8, 0, 1);
    if (this.squeal) {
      // Recorded squeal: louder and a little higher as the slide grows.
      this.tyreGain.gain.setTargetAtTime(0, t, 0.06);
      this.squeal.gain.gain.setTargetAtTime(on * SQUEAL_LEVEL * sq ** 1.3, t, 0.06);
      this.squeal.src.playbackRate.setTargetAtTime(0.88 + sq * 0.2 + clamp(f.speed / 60, 0, 1) * 0.08, t, 0.1);
    } else {
      this.tyreGain.gain.setTargetAtTime(on * sq * 0.07, t, 0.06);
      this.tyreFilter.frequency.setTargetAtTime(700 + sq * 400, t, 0.1);
    }

    this.musicGain.gain.setTargetAtTime(this.music ? 0.05 : 0, t, 1.5);
    this.chordT += dt;
    if (this.chordT > 9) {
      this.chordT = 0;
      this.chord = (this.chord + 1) % CHORDS.length;
      for (let i = 0; i < 4; i++) this.voices[i].frequency.setTargetAtTime(CHORDS[this.chord][i], t, 1.8);
    }
  }

  /** Soft muffled thump for collisions; intensity 0..1. */
  thud(intensity: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const k = clamp(intensity, 0.05, 1);
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(90, t);
    o.frequency.exponentialRampToValueAtTime(38, t + 0.35);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.5 * k, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + 0.55);
    const n = ctx.createBufferSource();
    n.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 500;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.25 * k, t);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
    n.connect(f).connect(ng).connect(this.master);
    n.start(t);
    n.stop(t + 0.32);
  }

  suspend(): void {
    void this.ctx?.suspend();
  }

  resume(): void {
    void this.ctx?.resume();
  }
}
