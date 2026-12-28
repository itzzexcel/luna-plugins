/**
 * Rhythm of the vignette: it follows the beat of the song, whatever the style. Tempo, beat positions, the loudest
 * hits and the level all come from the few seconds around the playback position, so a quiet acoustic song and a
 * loud club track use the same visual range, and fast bass notes or fills between beats do not make it flicker.
 */

export interface RhythmFrame {
	/** Strength (0..1) of an accent due now, 0 when there is none. */
	accent: number;
	/** Seconds between beats. */
	period: number;
	/** Loudness (0..1) relative to the surrounding music. */
	level: number;
}

/** Reads one analysed value by frame index; returns 0 where nothing is available. */
export interface RhythmSource {
	kick(index: number): number;
	energy(index: number): number;
}

const HALF_WINDOW = 350; // ~8s to each side
const WINDOW = HALF_WINDOW * 2 + 1;
/** The estimate is refreshed about twice per second. */
const REFRESH_FRAMES = 20;
/** Beats between 0.4s and 0.8s (150 to 75 BPM); faster or slower tempos land here one octave away. */
const MIN_PERIOD_SEC = 0.4;
const MAX_PERIOD_SEC = 0.8;
const DEFAULT_PERIOD_SEC = 0.5;
/** Likely tempos are measured every ~0.5s over ~3s to each side. */
const TEMPO_STEP = 20;
const TEMPO_POINTS = Math.floor((WINDOW - 1) / TEMPO_STEP) + 1;
const TEMPO_REACH = 130;
const TEMPOS = 64;
const TEMPO_WEIGHT = 0.45;
/** Advantage of the tempo published for the song. */
const HINT_BONUS = 0.15;
/** Every beat may be up to this many tempo steps (~9%) faster or slower than the last, at a growing cost. */
const DRIFT_STEPS = 8;
const DRIFT_COST = 40;
/** Cost of a sudden change to any other tempo. */
const JUMP_COST = 1.6;
/** Hard limit between accents. More than three flashes per second look like a strobe and can trigger seizures. */
const MIN_ACCENT_GAP_SEC = 0.36;
/** Syncopated hits: how strong they must be next to the beats, how much of a beat apart, and how bright they get. */
const OFFBEAT_MIN_HIT = 0.55;
const OFFBEAT_GAP = 0.7;
const OFFBEAT_STRENGTH = 0.85;
/** Hits below this share of the song's usual strong hit are not shown, so a bridge without drums stays calm. */
const MIN_VISIBLE_HIT = 0.25;
/** A song whose kick reaches this has drums: there only the kick makes accents, not voices or guitars. */
const DRUMS_KICK_REFERENCE = 0.3;
/** Keeps near silence from being amplified into accents. */
const MIN_KICK_REFERENCE = 0.05;
const MIN_ENERGY_REFERENCE = 0.01;

/** Brightness of a hit given its share of a strong one: nothing below the threshold, then a smooth rise. */
function visibleStrength(hit: number): number {
	const share = Math.min(1, Math.max(0, (hit - MIN_VISIBLE_HIT) / (1 - MIN_VISIBLE_HIT)));
	return share > 0 ? 0.15 + 0.85 * Math.pow(share, 0.8) : 0;
}

function foldPeriod(seconds: number): number {
	let period = seconds;
	while (period < MIN_PERIOD_SEC) period *= 2;
	while (period > MAX_PERIOD_SEC) period /= 2;
	return period;
}

/** What counts as a strong value among these. */
export function reference(values: Float32Array, floor: number): number {
	let sum = 0;
	let count = 0;
	for (const value of values) {
		if (value > 0) {
			sum += value * value;
			count++;
		}
	}
	return Math.max(floor, count ? Math.sqrt(sum / count) * 2.2 : 0);
}

/** Tracks the beats of preloaded frames. Sees what comes next, so it can place them on the song's own grid. */
export class RhythmTracker {
	private source: RhythmSource | null = null;
	private center = -Infinity;
	private hintPeriodSec = 0;
	private energyReference = MIN_ENERGY_REFERENCE;
	private lastAccent = -Infinity;
	private minGap = 0;
	private hitReference = 1;
	/** Strongest references heard in this song so far; quiet parts are compared with these. */
	private songKick = 0;
	private songRise = 0;
	private songHit = 0;
	/** Frames between beats at each position. */
	private readonly periods = new Float32Array(WINDOW);
	private readonly tempoScores = new Float32Array(TEMPO_POINTS * TEMPOS);
	private readonly similarity = new Float32Array(1024);
	private readonly scores = new Float32Array(WINDOW * TEMPOS);
	private readonly cameFrom = new Int8Array(WINDOW * TEMPOS);
	private readonly best = new Uint8Array(WINDOW);
	private readonly hits = new Float32Array(WINDOW);
	private readonly onsets = new Float32Array(WINDOW);
	private readonly kicks = new Float32Array(WINDOW);
	private readonly rises = new Float32Array(WINDOW);
	private readonly energies = new Float32Array(WINDOW);
	/** Strength of the accent at each position, 0 where there is none. */
	private readonly accents = new Float32Array(WINDOW);
	private readonly beatPositions: number[] = [];

	/** bpm is the tempo published for the song, or 0. It guides the search but audible beats can overrule it. */
	at(source: RhythmSource, index: number, framesPerSec: number, bpm = 0): RhythmFrame {
		if (index < this.lastAccent) this.lastAccent = -Infinity;
		this.minGap = Math.ceil(MIN_ACCENT_GAP_SEC * framesPerSec);
		const jumped = source !== this.source || Math.abs(index - this.center) > HALF_WINDOW;
		if (jumped || Math.abs(index - this.center) >= REFRESH_FRAMES) {
			if (jumped) this.lastAccent = -Infinity;
			if (source !== this.source) this.songKick = this.songRise = this.songHit = 0;
			this.source = source;
			this.center = index;
			this.hintPeriodSec = bpm > 0 ? foldPeriod(60 / bpm) : 0;
			this.measure(source, framesPerSec);
		}

		const position = index - this.center + HALF_WINDOW;
		const level = Math.min(1, source.energy(index) / this.energyReference);
		return { accent: this.accentAt(index, position, level), period: this.periods[position] / framesPerSec, level };
	}

	private measure(source: RhythmSource, framesPerSec: number): void {
		const first = this.center - HALF_WINDOW;
		for (let i = 0; i < WINDOW; i++) {
			const energy = source.energy(first + i);
			this.energies[i] = energy;
			this.kicks[i] = source.kick(first + i);
			const before = source.energy(first + i - 2);
			this.rises[i] = before > 0 ? Math.max(0, energy - before) : 0;
		}
		this.energyReference = reference(this.energies, MIN_ENERGY_REFERENCE * 2) * 0.7;
		const kickReference = reference(this.kicks, MIN_KICK_REFERENCE);
		const riseReference = reference(this.rises, MIN_ENERGY_REFERENCE);
		this.songKick = Math.max(this.songKick, kickReference);
		this.songRise = Math.max(this.songRise, riseReference);
		const drumless = Math.max(0, 1 - this.songKick / DRUMS_KICK_REFERENCE);
		for (let i = 0; i < WINDOW; i++) {
			// Drums and bass lead; the overall rise carries songs without them (guitars, pianos, claps)
			this.onsets[i] = Math.min(1, (this.kicks[i] / kickReference) * 0.6 + (this.rises[i] / riseReference) * 0.35);
			this.hits[i] = (this.kicks[i] / this.songKick) * 0.6 + (this.rises[i] / this.songRise) * 0.35 * drumless;
		}
		this.measureTempos(framesPerSec);
		this.placeBeats(framesPerSec);
		this.placeAccents();
	}

	/** How well each tempo repeats around each point of the window. */
	private measureTempos(framesPerSec: number): void {
		const { onsets, tempoScores, similarity } = this;
		const minLag = Math.floor(this.gapOf(0, framesPerSec));
		const maxLag = Math.ceil(MAX_PERIOD_SEC * framesPerSec * 4) + 1;

		for (let point = 0; point < TEMPO_POINTS; point++) {
			const start = Math.max(0, point * TEMPO_STEP - TEMPO_REACH);
			const end = Math.min(WINDOW, point * TEMPO_STEP + TEMPO_REACH);
			let mean = 0;
			for (let i = start; i < end; i++) mean += onsets[i];
			mean /= end - start;
			let power = 1e-3;
			for (let i = start; i < end; i++) power += (onsets[i] - mean) ** 2;
			power /= end - start;

			for (let lag = minLag; lag <= maxLag && lag < similarity.length; lag++) {
				let sum = 0;
				const stop = Math.min(end, WINDOW - lag);
				for (let i = start; i < stop; i++) sum += (onsets[i] - mean) * (onsets[i + lag] - mean);
				similarity[lag] = stop - start > TEMPO_REACH / 2 ? sum / (stop - start) / power : 0;
			}
			const at = (lag: number) => {
				const low = Math.floor(lag);
				return similarity[low] + (similarity[low + 1] - similarity[low]) * (lag - low);
			};

			for (let tempo = 0; tempo < TEMPOS; tempo++) {
				const gap = this.gapOf(tempo, framesPerSec);
				const seconds = gap / framesPerSec;
				const octave = Math.log2(seconds / DEFAULT_PERIOD_SEC);
				let score = (at(gap) + at(gap * 2) + at(gap * 4) * 0.7) * Math.exp(-0.5 * octave * octave);
				if (this.hintPeriodSec && Math.abs(seconds / this.hintPeriodSec - 1) < 0.03) score += HINT_BONUS;
				tempoScores[point * TEMPOS + tempo] = score * TEMPO_WEIGHT;
			}
		}
	}

	private gapOf(tempo: number, framesPerSec: number): number {
		return MIN_PERIOD_SEC * framesPerSec * Math.pow(MAX_PERIOD_SEC / MIN_PERIOD_SEC, tempo / (TEMPOS - 1));
	}

	/**
	 * Dynamic programming over beats and tempo together: the chain that lands on the most hits while the time
	 * between beats changes little. Deciding both at once lets it follow songs that speed up, slow down or jump.
	 */
	private placeBeats(framesPerSec: number): void {
		const { onsets, scores, cameFrom, best, beatPositions, periods, tempoScores } = this;
		const gaps = Array.from({ length: TEMPOS }, (_, tempo) => this.gapOf(tempo, framesPerSec));
		const step = Math.log(MAX_PERIOD_SEC / MIN_PERIOD_SEC) / (TEMPOS - 1);
		const driftCost = Array.from({ length: DRIFT_STEPS + 1 }, (_, d) => DRIFT_COST * (d * step) ** 2);

		for (let i = 0; i < WINDOW; i++) {
			// Hits smeared over neighbouring frames still count
			const hit = onsets[i] + 0.4 * ((onsets[i - 1] ?? 0) + (onsets[i + 1] ?? 0));
			const point = Math.round(i / TEMPO_STEP) * TEMPOS;
			let bestHere = 0;
			for (let tempo = 0; tempo < TEMPOS; tempo++) {
				const before = i - Math.round(gaps[tempo]);
				let score = 0;
				let from = -1;
				if (before >= 0) {
					const row = before * TEMPOS;
					from = best[before];
					score = scores[row + from] - JUMP_COST;
					const last = Math.min(TEMPOS - 1, tempo + DRIFT_STEPS);
					for (let other = Math.max(0, tempo - DRIFT_STEPS); other <= last; other++) {
						const total = scores[row + other] - driftCost[Math.abs(other - tempo)];
						if (total > score) {
							score = total;
							from = other;
						}
					}
				}
				// Weighted by the time each beat covers, otherwise fast tempos would win by having more beats
				const weight = gaps[tempo] / (DEFAULT_PERIOD_SEC * framesPerSec);
				const index = i * TEMPOS + tempo;
				scores[index] = score + (hit + (tempoScores[point + tempo] ?? 0)) * weight;
				cameFrom[index] = from;
				if (scores[index] > scores[i * TEMPOS + bestHere]) bestHere = tempo;
			}
			best[i] = bestHere;
		}

		let beat = WINDOW - 1;
		for (let i = WINDOW - Math.ceil(gaps[TEMPOS - 1]); i < WINDOW; i++) {
			if (scores[i * TEMPOS + best[i]] > scores[beat * TEMPOS + best[beat]]) beat = i;
		}
		let tempo = best[beat];
		let filled = WINDOW;
		const strengths: number[] = [];
		beatPositions.length = 0;
		while (beat >= 0 && tempo >= 0) {
			beatPositions.push(beat);
			strengths.push(this.hitAt(beat));
			periods.fill(gaps[tempo], beat, filled);
			filled = beat;
			const from = cameFrom[beat * TEMPOS + tempo];
			beat -= Math.round(gaps[tempo]);
			tempo = from;
		}
		periods.fill(periods[filled] || DEFAULT_PERIOD_SEC * framesPerSec, 0, filled);

		// The strongest fifth of the beats nearby counts as full strength
		strengths.sort((a, b) => a - b);
		const local = strengths[Math.floor(strengths.length * 0.8)] ?? 0;
		this.songHit = Math.max(this.songHit, local);
		this.hitReference = Math.max(0.2, local, this.songHit * 0.8);
	}

	/** Every beat that is really played gets an accent, and so do the strong hits between beats that belong to the groove. */
	private placeAccents(): void {
		const { accents, beatPositions, hits, periods } = this;
		accents.fill(0);
		for (const beat of beatPositions) accents[beat] = visibleStrength(this.relativeHit(beat));

		const offbeats: number[] = [];
		for (let i = 2; i < WINDOW - 2; i++) {
			if (hits[i] < OFFBEAT_MIN_HIT * this.hitReference) continue;
			if (hits[i] <= hits[i - 1] || hits[i] < hits[i + 1] || hits[i] <= hits[i - 2] || hits[i] < hits[i + 2]) continue;
			if (this.isGroove(i)) offbeats.push(i);
		}
		// Strongest first, each one keeping its distance, so fast fills do not turn into flicker
		offbeats.sort((a, b) => hits[b] - hits[a]);
		for (const position of offbeats) {
			const gap = Math.floor(periods[position] * OFFBEAT_GAP);
			let isFree = true;
			for (let i = position - gap; i <= position + gap && isFree; i++) {
				if ((accents[i] ?? 0) > 0) isFree = false;
			}
			if (!isFree) continue;
			accents[position] = visibleStrength(this.relativeHit(position)) * OFFBEAT_STRENGTH;
		}
	}

	/** True when the hit comes back at the same place of a nearby bar, or stands out on its own. */
	private isGroove(position: number): boolean {
		if (this.hits[position] >= this.hitReference) return true;
		for (const beats of [-4, -2, 2, 4]) {
			const other = Math.round(position + beats * this.periods[position]);
			if (this.hitAt(other) >= OFFBEAT_MIN_HIT * this.hitReference) return true;
		}
		return false;
	}

	private relativeHit(position: number): number {
		return Math.min(1, this.hitAt(position) / this.hitReference);
	}

	private hitAt(beat: number): number {
		let hit = 0;
		for (let i = beat - 2; i <= beat + 2; i++) hit = Math.max(hit, this.hits[i] ?? 0);
		return hit;
	}

	private accentAt(index: number, position: number, level: number): number {
		// A refresh can move an accent back by a frame or two; it is still due if it was not played yet
		let due = position;
		while (due > position - 3 && !this.accents[due]) due--;
		if (!this.accents[due] || index - this.lastAccent < this.minGap) return 0;
		this.lastAccent = index;
		// Everything rests when the music does
		return this.accents[due] * Math.min(1, level * 2.5);
	}
}

/** Same accents for live packets, where the future is unknown. */
export class LiveRhythm {
	private kickReference = 0;
	private energyReference = 0;
	private previousEnergy = 0;
	private average = 0;
	private framesSinceAccent = 1000;

	process(kick: number, energy: number, bpm: number, framesPerSec = 48000 / 1024): RhythmFrame {
		const period = bpm > 0 ? foldPeriod(60 / bpm) : DEFAULT_PERIOD_SEC;

		// Slow to forget, so a part without drums is not amplified into beats
		const kickDecay = 1 - 1 / (45 * framesPerSec);
		const decay = 1 - 1 / (6 * framesPerSec);
		this.kickReference = Math.max(kick, this.kickReference * kickDecay, MIN_KICK_REFERENCE);
		this.energyReference = Math.max(energy, this.energyReference * decay, MIN_ENERGY_REFERENCE * 2);
		const rise = Math.max(0, energy - this.previousEnergy) / this.energyReference;
		this.previousEnergy = energy;

		const drumless = Math.max(0, 1 - this.kickReference / DRUMS_KICK_REFERENCE);
		const onset = Math.min(1, kick / this.kickReference + rise * 0.4 * drumless);
		const isAccent = this.framesSinceAccent >= Math.max(MIN_ACCENT_GAP_SEC, period * 0.7) * framesPerSec && onset > 0.35 && onset > this.average * 1.8;
		this.average += (onset - this.average) / framesPerSec;
		this.framesSinceAccent = isAccent ? 0 : this.framesSinceAccent + 1;
		return {
			accent: isAccent ? visibleStrength(Math.min(1, onset * 1.25)) : 0,
			period,
			level: Math.min(1, energy / this.energyReference),
		};
	}

	reset(): void {
		this.kickReference = 0;
		this.energyReference = 0;
		this.previousEnergy = 0;
		this.average = 0;
		this.framesSinceAccent = 1000;
	}
}

/**
 * Brightness of the vignette. Each accent swells quickly and then fades over most of the beat, so slow songs
 * breathe and fast ones stay crisp, always reaching rest around the next beat.
 */
export class VignettePulse {
	/** Time from the accent to the brightest point. */
	static readonly RISE_SEC = 0.115;
	private static readonly EASE_SEC = 0.033;
	/** Makes up for what the easing takes off the peak. */
	private static readonly PEAK_GAIN = 1.35;

	/** 0..1 */
	public value = 0;
	/** Loudness of the passage (0..1), changes over a second or so. */
	public level = 0;
	private envelope = 0;
	private eased = 0;
	private period = DEFAULT_PERIOD_SEC;
	private targetLevel = 0;

	feed(frame: RhythmFrame): void {
		this.period = frame.period;
		this.targetLevel = frame.level;
		if (frame.accent > 0) this.envelope = Math.max(this.envelope, frame.accent);
	}

	update(dt: number): number {
		const steps = Math.max(1, Math.ceil(dt / 0.004));
		const step = dt / steps;
		const fade = Math.exp(-step / (this.period * 0.5));
		const ease = 1 - Math.exp(-step / VignettePulse.EASE_SEC);
		for (let i = 0; i < steps; i++) {
			this.eased += (this.envelope * VignettePulse.PEAK_GAIN - this.eased) * ease;
			this.value += (this.eased - this.value) * ease;
			this.envelope *= fade;
		}
		this.level += (this.targetLevel - this.level) * (1 - Math.exp(-dt / 0.9));
		return Math.min(1, this.value);
	}

	reset(): void {
		this.value = 0;
		this.level = 0;
		this.envelope = 0;
		this.eased = 0;
		this.period = DEFAULT_PERIOD_SEC;
		this.targetLevel = 0;
	}
}
