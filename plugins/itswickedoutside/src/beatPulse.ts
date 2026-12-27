/**
 * The soft "thump" of the background on each kick. Hits are picked one by one from the kick signal instead of
 * following the bass level, so a held bassline stays calm and only real beats push the visuals.
 */

/** Hits closer than this many frames (~140ms) merge into the strongest one, so fast fills do not flutter. */
const MIN_GAP_FRAMES = 6;
const MIN_KICK = 0.06;
const THRESHOLD_RATIO = 1.7;
/** About one second for the local average and three for the loudest hit. */
const AVERAGE_FRAMES = 43;
const REFERENCE_FRAMES = 130;

function strengthOf(kick: number, reference: number, bassMagnitude: number): number {
	// The curve evens out small differences between equal hits that fall differently on the analysis frames
	const relative = Math.pow(Math.min(1, kick / Math.max(reference, MIN_KICK * 3)), 0.6);
	// Quiet passages still pulse, only more gently
	const loudness = Math.min(1, 0.35 + bassMagnitude * 6);
	return relative * loudness;
}

/**
 * Hit strength (0..1) of a preloaded frame, or 0 when it is not a beat. Sees the frames after it too, so it
 * can wait for the real peak. kickAt returns 0 for frames that are not available.
 */
export function pickBeat(kickAt: (index: number) => number, index: number, bassMagnitude: number): number {
	const kick = kickAt(index);
	if (kick < MIN_KICK) return 0;

	let sum = 0;
	let reference = kick;
	for (let offset = -REFERENCE_FRAMES; offset <= REFERENCE_FRAMES; offset++) {
		const other = kickAt(index + offset);
		const distance = Math.abs(offset);
		if (distance <= MIN_GAP_FRAMES && (other > kick || (other === kick && offset < 0))) return 0;
		if (distance <= AVERAGE_FRAMES) sum += other;
		if (other > reference) reference = other;
	}
	if (kick < (sum / (AVERAGE_FRAMES * 2 + 1)) * THRESHOLD_RATIO) return 0;
	return strengthOf(kick, reference, bassMagnitude);
}

/** Same idea for live packets, where only the past is known. */
export class LiveBeatDetector {
	private average = 0;
	private reference = 0;
	private framesSinceBeat = MIN_GAP_FRAMES;

	process(kick: number, bassMagnitude: number): number {
		const isBeat =
			this.framesSinceBeat >= MIN_GAP_FRAMES &&
			kick >= MIN_KICK &&
			kick > this.average * THRESHOLD_RATIO &&
			kick > this.reference * 0.3;
		this.reference = Math.max(kick, this.reference * (1 - 1 / REFERENCE_FRAMES));
		this.average += (kick - this.average) / AVERAGE_FRAMES;
		this.framesSinceBeat = isBeat ? 0 : this.framesSinceBeat + 1;
		return isBeat ? strengthOf(kick, this.reference, bassMagnitude) : 0;
	}

	reset(): void {
		this.average = 0;
		this.reference = 0;
		this.framesSinceBeat = MIN_GAP_FRAMES;
	}
}

/**
 * Critically damped spring that each hit gives a push, softened once more so the swell also starts gently.
 * It peaks RISE_SEC after the hit and settles in a long, even tail without ever jumping or bouncing.
 */
export class PulseSpring {
	/** Time from the hit to the peak of the swell. */
	static readonly RISE_SEC = 0.105;
	private static readonly SPRING_SEC = 0.075;
	private static readonly EASE_SEC = 0.03;

	public value = 0;
	private level = 0;
	private velocity = 0;
	/** 0..1, how much recent music has clear beats. */
	public presence = 0;

	hit(strength: number): void {
		if (!(strength > 0)) return;
		// Only top up what is left of the previous hit, so fast beats do not pile up
		const missing = Math.max(0, strength - this.level * 0.8);
		this.velocity = Math.max(this.velocity, 0) + (missing * Math.E) / PulseSpring.SPRING_SEC;
		this.presence += (1 - this.presence) * 0.35;
	}

	update(dt: number): number {
		// Small fixed-size steps keep the shape the same at any frame rate
		const steps = Math.max(1, Math.ceil(dt / 0.004));
		const step = dt / steps;
		const omega = 1 / PulseSpring.SPRING_SEC;
		const decay = Math.exp(-omega * step);
		const ease = 1 - Math.exp(-step / PulseSpring.EASE_SEC);
		for (let i = 0; i < steps; i++) {
			const push = this.velocity + omega * this.level;
			this.level = (this.level + push * step) * decay;
			this.velocity = push * decay - omega * this.level;
			this.value += (this.level - this.value) * ease;
		}
		this.presence *= Math.exp(-dt / 4);
		return this.value;
	}

	reset(): void {
		this.value = 0;
		this.level = 0;
		this.velocity = 0;
		this.presence = 0;
	}
}
