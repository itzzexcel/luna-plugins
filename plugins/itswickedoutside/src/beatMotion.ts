/**
 * Turns the sound into the movement of the cover background. What is heard leads: the bass swells one area for as long
 * as it lasts, the voice and melody swell the other, and every hit pushes, on the beat or not. The planned beats only
 * add weight to the main hits and decide the light, which must never flash quickly.
 * Port of rl-mobile's BeatMotion.java: change them together.
 */

import { reference } from "./rhythm";

/** What is heard at one moment, each relative to the usual loudness of the song. */
export interface MotionFrame {
	bass: number;
	/** How far the bass is above its own last moments. */
	bassRise: number;
	melody: number;
	melodyRise: number;
	/** Strength (0..1) of a hit, on the beat or not. */
	hit: number;
	energy: number;
}

/** Everything is 0..1 except where noted. */
export interface MotionState {
	low: number;
	voice: number;
	light: number;
	energy: number;
	/** -1..1, the side that leads. */
	sway: number;
	/** Ever growing position of the flow. */
	flow: number;
}

export interface MotionSource {
	has(index: number): boolean;
	kick(index: number): number;
	energy(index: number): number;
	bass(index: number): number;
}

const HALF_WINDOW = 350; // ~8s to each side
const REFRESH_FRAMES = 20;
const MIN_KICK_REFERENCE = 0.05;
const MIN_ENERGY_REFERENCE = 0.01;
/** The loudest parts of a song are forgotten slowly, so a quiet part stays quiet. */
const SONG_MEMORY_SEC = 60;
/** The push of a hit starts this much before it is heard. */
const HIT_LEAD_SEC = 0.03;
/** reactivo's bass covers 20 to 220 Hz in bins of ~22 Hz. */
const BASS_BINS = 10;
/** Share of a sound's power that is left in one half of a Hamming windowed spectrum. */
const SPECTRUM_SHARE = 0.199;

/** Loudness of everything above the bass, which is mostly voice and melody. */
function voiceOf(energy: number, bass: number): number {
	return Math.sqrt(Math.max(0, energy * energy - (bass * bass * BASS_BINS) / SPECTRUM_SHARE));
}

function hitOf(kick: number, kickReference: number): number {
	return Math.min(1, Math.max(0, (kick / kickReference) * 1.9 - 0.22));
}

/** Reads analysed frames. It looks to both sides of a moment, so it does not lag behind the sound. */
export class MotionReader {
	private source: MotionSource | null = null;
	private center = -Infinity;
	private bassReference = 1;
	private voiceReference = 1;
	private songKick = 0;
	private songEnergy = 0;
	private readonly values = new Float32Array(HALF_WINDOW * 2 + 1);

	at(source: MotionSource, index: number, framesPerSec: number): MotionFrame {
		if (source !== this.source) {
			this.source = source;
			this.center = -Infinity;
			this.songKick = this.songEnergy = 0;
		}
		if (Math.abs(index - this.center) >= REFRESH_FRAMES) this.measure(source, index, framesPerSec);

		const bassAt = (i: number) => source.bass(i);
		const voiceAt = (i: number) => voiceOf(source.energy(i), source.bass(i));
		const bass = this.level(bassAt, index, 1.6) / this.bassReference;
		const melody = this.level(voiceAt, index, 2.4) / this.voiceReference;
		return {
			bass,
			bassRise: Math.max(0, bass - this.level(bassAt, index, 14) / this.bassReference),
			melody,
			melodyRise: Math.max(0, melody - this.level(voiceAt, index, 18) / this.voiceReference),
			hit: hitOf(this.level((i) => source.kick(i), index + HIT_LEAD_SEC * framesPerSec, 0.8), this.songKick),
			energy: Math.min(1, source.energy(index) / this.songEnergy),
		};
	}

	private measure(source: MotionSource, index: number, framesPerSec: number): void {
		const kept = Math.exp(-Math.min(Math.abs(index - this.center), 1e6) / (SONG_MEMORY_SEC * framesPerSec));
		this.center = index;
		this.bassReference = this.usual((i) => source.bass(i), MIN_ENERGY_REFERENCE / 4) * 0.7;
		this.voiceReference = this.usual((i) => voiceOf(source.energy(i), source.bass(i)), MIN_ENERGY_REFERENCE / 4) * 0.7;
		this.songKick = Math.max(this.songKick * kept, this.usual((i) => source.kick(i), MIN_KICK_REFERENCE));
		this.songEnergy = Math.max(this.songEnergy * kept, this.usual((i) => source.energy(i), MIN_ENERGY_REFERENCE * 2) * 0.7);
	}

	private usual(read: (index: number) => number, floor: number): number {
		for (let i = 0; i < this.values.length; i++) this.values[i] = read(this.center - HALF_WINDOW + i);
		return reference(this.values, floor);
	}

	/** Smooth value around a moment, which may lie between two frames. Missing frames do not count. */
	private level(read: (index: number) => number, frame: number, spread: number): number {
		const reach = Math.ceil(spread * 2.5);
		const middle = Math.round(frame);
		let sum = 0;
		let weights = 0;
		for (let i = middle - reach; i <= middle + reach; i++) {
			if (!this.source!.has(i)) continue;
			const d = (i - frame) / spread;
			const weight = Math.exp(-0.5 * d * d);
			sum += weight * read(i);
			weights += weight;
		}
		return weights > 0 ? sum / weights : 0;
	}
}

/** Same frames from live packets, where the future is unknown. */
export class LiveMotionReader {
	private bass = 0;
	private bassSlow = 0;
	private voice = 0;
	private voiceSlow = 0;
	private bassReference = 0;
	private voiceReference = 0;
	private kickReference = 0;
	private energyReference = 0;

	process(kick: number, energy: number, bassAverage: number, framesPerSec = 48000 / 1024): MotionFrame {
		const voice = voiceOf(energy, bassAverage);
		this.bass += (bassAverage - this.bass) / 1.6;
		this.bassSlow += (bassAverage - this.bassSlow) / 14;
		this.voice += (voice - this.voice) / 2.4;
		this.voiceSlow += (voice - this.voiceSlow) / 18;

		const decay = 1 - 1 / (8 * framesPerSec);
		const songDecay = 1 - 1 / (SONG_MEMORY_SEC * framesPerSec);
		this.bassReference = Math.max(this.bass, this.bassReference * decay, MIN_ENERGY_REFERENCE / 4);
		this.voiceReference = Math.max(this.voice, this.voiceReference * decay, MIN_ENERGY_REFERENCE / 4);
		this.kickReference = Math.max(kick, this.kickReference * songDecay, MIN_KICK_REFERENCE);
		this.energyReference = Math.max(energy, this.energyReference * songDecay, MIN_ENERGY_REFERENCE * 2);
		return {
			bass: this.bass / this.bassReference,
			bassRise: Math.max(0, this.bass - this.bassSlow) / this.bassReference,
			melody: this.voice / this.voiceReference,
			melodyRise: Math.max(0, this.voice - this.voiceSlow) / this.voiceReference,
			hit: hitOf(kick, this.kickReference),
			energy: Math.min(1, energy / this.energyReference),
		};
	}

	reset(): void {
		this.bass = this.bassSlow = this.voice = this.voiceSlow = 0;
		this.bassReference = this.voiceReference = this.kickReference = this.energyReference = 0;
	}
}

/** Reach of a planned beat's quick and slow part, the same at any tempo. */
const QUICK_SEC = 0.09;
const SLOW_SEC = 0.24;
/** Without anything new for this long the music has stopped. */
const STALE_SEC = 0.5;

function ease(dt: number, seconds: number): number {
	return 1 - Math.exp(-dt / seconds);
}

export class BeatMotion implements MotionState {
	/** Time from the start of a planned beat to its peak. */
	static readonly RISE_SEC = 0.075;

	low = 0;
	voice = 0;
	light = 0;
	energy = 0;
	sway = 0;
	flow = 0;

	private heard: MotionFrame | null = null;
	private age = 0;
	private beats: { since: number; strength: number }[] = [];
	private push = 0;
	private sinceTurn = 0;
	private side = 1;
	private swaySpeed = 0;

	/** null while nothing plays. */
	feed(frame: MotionFrame | null): void {
		this.heard = frame;
		this.age = 0;
	}

	/** A beat that peaks in so many seconds. */
	beat(strength: number, inSec: number): void {
		if (strength > 0) this.beats.push({ since: -inSec, strength });
	}

	step(dt: number): void {
		this.age += dt;
		const beat = this.plannedBeat(dt);
		const heard = this.age < STALE_SEC ? this.heard : null;
		if (!heard) {
			this.rest(dt);
			return;
		}

		// Any hit pushes, wherever it falls
		this.push = Math.max(this.push * Math.exp(-dt / 0.15), heard.hit);
		const played = Math.max(this.push * 0.7, beat);

		// Held notes keep their swell, but what changes moves more than what stays
		const low = Math.min(1, 0.30 * Math.min(1, heard.bass) + 0.9 * heard.bassRise + 0.62 * played);
		this.low += (low - this.low) * ease(dt, low > this.low ? 0.028 : 0.075);
		const voice = Math.min(1, 0.32 * Math.min(1, heard.melody) + 1.3 * heard.melodyRise + 0.25 * played);
		this.voice += (voice - this.voice) * ease(dt, voice > this.voice ? 0.05 : 0.14);
		this.light = beat;
		this.energy += (heard.energy - this.energy) * ease(dt, 0.7);

		// Leans to the other side on a clear hit, never in a hurry
		this.sinceTurn += dt;
		if (played > 0.55 && this.sinceTurn > 0.42) {
			this.side = -this.side;
			this.sinceTurn = 0;
		}
		// A loose spring: it swings past the side it goes to and comes back
		const pull = 22 * (this.side * (0.25 + 0.45 * this.energy + 0.3 * this.low) - this.sway) - 5 * this.swaySpeed;
		this.swaySpeed += pull * dt;
		this.sway = Math.max(-1.3, Math.min(1.3, this.sway + this.swaySpeed * dt));
		this.advance(dt * (0.17 + 0.055 * this.energy + 0.04 * this.low));
	}

	/** The flow stays where it is, or the picture would jump. */
	reset(): void {
		this.heard = null;
		this.beats = [];
		this.low = this.voice = this.light = this.energy = this.sway = 0;
		this.push = this.swaySpeed = 0;
	}

	private plannedBeat(dt: number): number {
		let now = 0;
		for (const beat of this.beats) {
			beat.since += dt;
			const { since } = beat;
			if (since < -BeatMotion.RISE_SEC) continue;
			let shape: number;
			if (since < 0) {
				const x = 1 + since / BeatMotion.RISE_SEC;
				shape = x * x * (3 - 2 * x);
			} else {
				const quick = since / QUICK_SEC;
				const slow = since / SLOW_SEC;
				shape = 0.55 * (1 + quick) * Math.exp(-quick) + 0.45 * Math.exp(-slow * slow * 0.5 - slow * 0.3);
			}
			// Joins a fading swell with the next one smoothly
			const value = shape * beat.strength;
			now += value - now * value;
		}
		this.beats = this.beats.filter((beat) => beat.since < SLOW_SEC * 12);
		return now;
	}

	/** Settles down while nothing plays. */
	private rest(dt: number): void {
		const keep = Math.exp(-dt / 0.35);
		this.low *= keep;
		this.voice *= keep;
		this.light *= keep;
		this.push *= keep;
		this.energy *= keep;
		this.sway *= keep;
		this.swaySpeed = 0;
		this.advance(dt * 0.08);
	}

	private advance(by: number): void {
		this.flow = (this.flow + by) % (2000 * Math.PI);
	}
}
