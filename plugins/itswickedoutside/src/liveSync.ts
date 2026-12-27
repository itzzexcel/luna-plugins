/**
 * Lines the preloaded analysis up with what is really playing. The position the player reports runs behind the
 * sound by an amount that differs between devices and wanders over time, so the kicks captured live are matched
 * against the preloaded ones and the difference is added to the clock.
 */

/** Reads the preloaded kick at a position in seconds. */
export type KickAt = (positionSec: number) => number;

const HISTORY_SEC = 7;
const MIN_HISTORY_SEC = 3;
const MEASURE_EVERY_MS = 700;
/** Less than half a beat, so it cannot lock onto the wrong hit. */
const MAX_SHIFT_SEC = 0.2;
const SHIFT_STEP_SEC = 0.01;
const SHIFTS = Math.round((MAX_SHIFT_SEC * 2) / SHIFT_STEP_SEC) + 1;
/** Below this the two do not clearly match (quiet part, or another program making noise). */
const MIN_MATCH = 0.6;
/** Half an analysis window plus capture and delivery: how old the sound of a live packet is when it arrives. */
const PACKET_AGE_SEC = 0.031;

export class LiveSync {
	/** Seconds to add to the reported position. */
	public offsetSec = 0;
	private isLocked = false;
	private samples: { position: number; kick: number; timeMs: number }[] = [];
	private lastMeasureMs = 0;
	private readonly matches = new Float32Array(SHIFTS);

	/** Call for every live packet with the position the player reports at that moment. */
	add(kick: number, positionSec: number, nowMs: number): void {
		this.samples.push({ position: positionSec, kick, timeMs: nowMs });
		while (this.samples.length && nowMs - this.samples[0].timeMs > HISTORY_SEC * 1000) this.samples.shift();
	}

	update(kickAt: KickAt, nowMs: number): void {
		const { samples } = this;
		if (nowMs - this.lastMeasureMs < MEASURE_EVERY_MS) return;
		if (!samples.length || nowMs - samples[0].timeMs < MIN_HISTORY_SEC * 1000) return;
		this.lastMeasureMs = nowMs;

		let best = 0;
		for (let s = 0; s < SHIFTS; s++) {
			this.matches[s] = this.match(kickAt, s * SHIFT_STEP_SEC - MAX_SHIFT_SEC);
			if (this.matches[s] > this.matches[best]) best = s;
		}
		// A maximum at the very edge means the real one is outside
		if (this.matches[best] < MIN_MATCH || best === 0 || best === SHIFTS - 1) return;

		const before = this.matches[best - 1];
		const after = this.matches[best + 1];
		const curve = before - 2 * this.matches[best] + after;
		const fraction = curve < 0 ? (0.5 * (before - after)) / curve : 0;
		const measured = (best + fraction) * SHIFT_STEP_SEC - MAX_SHIFT_SEC + PACKET_AGE_SEC;

		this.offsetSec += (measured - this.offsetSec) * (this.isLocked ? 0.35 : 1);
		this.isLocked = true;
	}

	/** Forget the packets of the previous song; the offset itself belongs to the player and stays. */
	clear(): void {
		this.samples = [];
	}

	/** Correlation (-1..1) between the live kicks and the preloaded ones moved by shiftSec. */
	private match(kickAt: KickAt, shiftSec: number): number {
		let sumA = 0, sumB = 0, sumAA = 0, sumBB = 0, sumAB = 0;
		for (const { kick, position } of this.samples) {
			const other = kickAt(position + shiftSec);
			sumA += kick;
			sumB += other;
			sumAA += kick * kick;
			sumBB += other * other;
			sumAB += kick * other;
		}
		const n = this.samples.length;
		const varianceA = sumAA - (sumA * sumA) / n;
		const varianceB = sumBB - (sumB * sumB) / n;
		return varianceA > 0.01 && varianceB > 0.01 ? (sumAB - (sumA * sumB) / n) / Math.sqrt(varianceA * varianceB) : 0;
	}
}
