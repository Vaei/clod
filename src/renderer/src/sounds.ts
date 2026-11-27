import type { Prefs, SoundEvent, TermMeta } from './types';

type Voice = (ctx: AudioContext, out: AudioNode, t: number) => void;

/** A struck tone: instant attack, exponential decay. */
function tone(ctx: AudioContext, out: AudioNode, t: number, freq: number, decay: number, gain: number, type: OscillatorType = 'sine'): void {
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  amp.gain.setValueAtTime(0, t);
  amp.gain.linearRampToValueAtTime(gain, t + 0.004);
  amp.gain.exponentialRampToValueAtTime(0.0001, t + decay);
  osc.connect(amp).connect(out);
  osc.start(t);
  osc.stop(t + decay + 0.05);
}

/** A bell: fundamental plus an inharmonic partial that dies faster. */
function bell(ctx: AudioContext, out: AudioNode, t: number, freq: number, decay: number, gain: number): void {
  tone(ctx, out, t, freq, decay, gain);
  tone(ctx, out, t, freq * 2.76, decay * 0.35, gain * 0.25);
}

function sweep(ctx: AudioContext, out: AudioNode, t: number, from: number, to: number, time: number, decay: number, gain: number): void {
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  osc.frequency.setValueAtTime(from, t);
  osc.frequency.exponentialRampToValueAtTime(to, t + time);
  amp.gain.setValueAtTime(gain, t);
  amp.gain.exponentialRampToValueAtTime(0.0001, t + decay);
  osc.connect(amp).connect(out);
  osc.start(t);
  osc.stop(t + decay + 0.05);
}

function softSquare(ctx: AudioContext, out: AudioNode, t: number, freq: number, decay: number, gain: number): void {
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(freq * 3, t);
  filter.connect(out);
  tone(ctx, filter, t, freq, decay, gain, 'square');
}

export const SOUNDS: Record<string, { label: string; play: Voice }> = {
  chime: {
    label: 'Chime',
    play: (c, o, t) => {
      bell(c, o, t, 1318.5, 1.1, 0.32);
      bell(c, o, t + 0.12, 1975.5, 1.3, 0.26);
    }
  },
  knock: {
    label: 'Knock knock',
    play: (c, o, t) => {
      tone(c, o, t, 420, 0.11, 0.6, 'triangle');
      tone(c, o, t + 0.16, 420, 0.13, 0.6, 'triangle');
    }
  },
  question: {
    label: 'Rising question',
    play: (c, o, t) => {
      tone(c, o, t, 784, 0.25, 0.3, 'triangle');
      tone(c, o, t + 0.13, 1175, 0.45, 0.3, 'triangle');
    }
  },
  descend: {
    label: 'Descending',
    play: (c, o, t) => {
      softSquare(c, o, t, 784, 0.3, 0.18);
      softSquare(c, o, t + 0.17, 523.3, 0.5, 0.18);
    }
  },
  drop: {
    label: 'Water drop',
    play: (c, o, t) => sweep(c, o, t, 1400, 480, 0.09, 0.32, 0.45)
  },
  ping: {
    label: 'Ping',
    play: (c, o, t) => bell(c, o, t, 2093, 1.4, 0.25)
  },
  marimba: {
    label: 'Marimba',
    play: (c, o, t) => {
      for (const [i, f] of [523.3, 659.3, 784].entries()) {
        tone(c, o, t + i * 0.09, f, 0.35, 0.35);
        tone(c, o, t + i * 0.09, f * 4, 0.06, 0.1);
      }
    }
  },
  pluck: {
    label: 'Pluck',
    play: (c, o, t) => {
      const filter = c.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(3000, t);
      filter.frequency.exponentialRampToValueAtTime(300, t + 0.4);
      filter.connect(o);
      tone(c, filter, t, 329.6, 0.6, 0.35, 'sawtooth');
    }
  }
};

let ctx: AudioContext | null = null;
let sink = '';

async function context(device: string): Promise<AudioContext> {
  ctx ??= new AudioContext();
  if (ctx.state === 'suspended') await ctx.resume();
  const id = device === 'default' ? '' : device;
  const settable = ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> };
  if (id !== sink && settable.setSinkId) {
    try {
      await settable.setSinkId(id);
      sink = id;
    } catch {
      // The device was unplugged; stay on the current output.
    }
  }
  return ctx;
}

export async function playSound(name: string, prefs: Prefs): Promise<void> {
  const voice = SOUNDS[name];
  if (!voice || prefs.volume <= 0) return;
  const c = await context(prefs.outputDevice);
  const master = c.createGain();
  master.gain.value = prefs.volume;
  master.connect(c.destination);
  voice.play(c, master, c.currentTime + 0.02);
}

export async function outputDevices(): Promise<Array<{ id: string; label: string }>> {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((d) => d.kind === 'audiooutput' && d.deviceId !== 'communications')
    .map((d, i) => ({ id: d.deviceId, label: d.label || (d.deviceId === 'default' ? 'System default' : `Output ${i + 1}`) }));
}

/** Which sound a status change calls for, if any. Interrupting a session yourself plays nothing. */
export function soundFor(prev: TermMeta, next: TermMeta): SoundEvent | null {
  // A reopened session settling into its saved state is not news.
  if (prev.status === 'starting') return null;
  if (next.queued?.blocked && !prev.queued?.blocked) return 'stopped';
  if (next.status === prev.status && next.asking === prev.asking) return null;
  if (next.status === 'waiting' && next.asking) return 'question';
  if (prev.status !== 'working') return null;
  if (next.status === 'waiting') return next.error ? 'stopped' : 'finished';
  if (next.status === 'ended' || next.status === 'exited') return 'stopped';
  return null;
}
