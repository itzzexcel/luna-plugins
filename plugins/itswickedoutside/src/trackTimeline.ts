import { PlayState, Quality, redux, type MediaItem } from "@luna/lib";
import { MotionReader, type MotionSource } from "./beatMotion";
import { pickBeat, PulseSpring } from "./beatPulse";
import type { AnalysisSource, AudioAnalysis } from "./giragira";
import { LiveSync } from "./liveSync";
import { RhythmTracker, VignettePulse, type RhythmSource } from "./rhythm";

/**
 * Preloaded analysis: reactivo analyses the track a few seconds ahead of the playback position and this module
 * reads the result in time with the music, so visuals do not wait for the audio to be captured first.
 * Stretches are requested as they are needed: skipping from 1:00 to 3:00 never analyses the two minutes between.
 * Whenever anything is missing (old reactivo.exe, encrypted stream, no clock, stretch not ready) poll() returns
 * null and the visualiser keeps using the live packets.
 */

const TIMELINE_API_VERSION = 3;
const MAX_CACHED_TRACKS = 12;
const LEGACY_RETRY_MS = 5 * 60 * 1000;

/** A short first stretch after a start or a jump arrives sooner; then longer ones keep the lead. */
const FIRST_STRETCH_SEC = 8;
const STRETCH_SEC = 20;
/** Ask for more once less than this is ready ahead of the playback position. */
const MIN_AHEAD_SEC = 12;
const NEXT_TRACK_SEC = 12;
const REQUEST_TIMEOUT_MS = 15000;

/** The springs need about this long to visibly rise, so frames are read slightly early to land on the beat. */
const ATTACK_LEAD_SEC = 0.045;
/** The beat swell starts early enough to peak on the hit itself, on top of ATTACK_LEAD_SEC. */
const PULSE_LEAD_SEC = PulseSpring.RISE_SEC - ATTACK_LEAD_SEC;
/** Same for the vignette, which has its own swell. */
const VIGNETTE_LEAD_SEC = VignettePulse.RISE_SEC - ATTACK_LEAD_SEC;
/** AAC decoders output one 1024-sample block of priming before the actual audio. */
const AAC_PRIMING_SAMPLES = 1024;
/** Replay gain targets -18 LUFS and TIDAL normalizes to -14 LUFS. */
const NORMALIZATION_PREAMP_DB = 4;

const FIELD = { energy: 0, bassAverage: 1, bassMagnitude: 2, bassFrequency: 3, trebleAverage: 4, trebleMagnitude: 5, bpm: 6, kick: 7 };
const FIELD_COUNT = 8;

interface StretchHeader {
	trackId: string;
	sampleRate: number;
	hop: number;
	window: number;
	fields: number;
	/** Index of the first frame in the whole track. */
	start: number;
	frames: number;
	/** The track ends right after this stretch. */
	ended: boolean;
}

interface Stretch extends StretchHeader {
	data: Float32Array;
}

interface StreamInfo {
	urls: string[];
	isAac: boolean;
	trackGain: number;
	albumGain: number;
}

const SILENCE: AudioAnalysis = {
	version: 2,
	energy: 0,
	bass: { average: 0, max: 0, strongest: { frequency: 0, magnitude: 0 } },
	treble: { average: 0, max: 0 },
	bpm: 0,
};

function normalizationGain(replayGain?: number, peak?: number): number {
	if (typeof replayGain !== "number" || !Number.isFinite(replayGain)) return 1;
	const gain = Math.pow(10, (replayGain + NORMALIZATION_PREAMP_DB) / 20);
	return peak && peak > 0 ? Math.min(gain, 1 / peak) : gain;
}

async function resolveStream(mediaItem: MediaItem): Promise<StreamInfo | null> {
	// 320kbps AAC first: small download, and plenty of detail for a visualiser
	for (const quality of [Quality.Low, Quality.High]) {
		try {
			const info = await mediaItem.playbackInfo(quality.audioQuality);
			if (!info) continue;

			let urls: string[] = [];
			if (info.manifestMimeType === "application/vnd.tidal.bts") {
				const encryption = info.manifest.encryptionType;
				if (encryption && encryption !== "NONE") continue;
				urls = info.manifest.urls ?? [];
			} else {
				urls = info.manifest.tracks?.audios?.[0]?.segments?.map((s: { url: string }) => s.url).filter(Boolean) ?? [];
			}
			if (!urls.length) continue;

			return {
				urls,
				isAac: info.audioQuality === "HIGH" || info.audioQuality === "LOW",
				trackGain: normalizationGain(info.trackReplayGain, info.trackPeakAmplitude),
				albumGain: normalizationGain(info.albumReplayGain, info.albumPeakAmplitude),
			};
		} catch { }
	}
	return null;
}

/**
 * Turns the player's position, which may only change every so often, into a smooth per-frame clock.
 */
export class PlaybackClock {
	private trackId = "";
	private lastRaw = -1;
	private lastRawChangeMs = 0;
	private lastUpdateMs = 0;
	private position = 0;

	/** Returns the position in seconds, or null while the player reports none. */
	update(trackId: string, raw: number, nowMs: number, playing: boolean): number | null {
		if (!Number.isFinite(raw) || raw <= 0) {
			this.trackId = "";
			return null;
		}

		if (trackId !== this.trackId) {
			this.trackId = trackId;
			this.lastRaw = raw;
			this.lastRawChangeMs = nowMs;
			this.position = raw;
		} else {
			// Without a fresh reading for this long the player is stuck, so hold instead of running ahead
			const stalled = nowMs - this.lastRawChangeMs > 1500;
			if (playing && !stalled) this.position += (nowMs - this.lastUpdateMs) / 1000;

			if (raw !== this.lastRaw) {
				const error = raw - this.position;
				// Large error: seek. Small error: jitter, absorbed gradually so the visuals do not stutter
				if (Math.abs(error) > 0.25) this.position = raw;
				else this.position += error * (Math.abs(error) > 0.08 ? 0.5 : 0.15);
				this.lastRaw = raw;
				this.lastRawChangeMs = nowMs;
			} else if (!playing) {
				this.lastRawChangeMs = nowMs;
			}
		}
		this.lastUpdateMs = nowMs;
		return this.position;
	}
}

/** The analysed parts of one track, stored by frame index. */
export class Timeline implements RhythmSource, MotionSource {
	public readonly framesPerSec: number;
	private readonly blocks = new Map<number, Float32Array>();
	private endFrame = Infinity;

	constructor(
		public readonly sampleRate: number,
		public readonly hop: number,
		public readonly window: number,
	) {
		this.framesPerSec = sampleRate / hop;
	}

	add(stretch: Stretch): void {
		const { start, frames, data, ended } = stretch;
		for (let i = 0; i < frames; i++) {
			this.blocks.set(start + i, data.subarray(i * FIELD_COUNT, (i + 1) * FIELD_COUNT));
		}
		if (ended) this.endFrame = Math.min(this.endFrame, start + frames);
	}

	has(index: number): boolean {
		return this.blocks.has(index);
	}

	get(index: number, field: number): number {
		return this.blocks.get(index)?.[field] ?? 0;
	}

	kick(index: number): number {
		return this.get(index, FIELD.kick);
	}

	/** Kick between frames, for a position in seconds. */
	kickAt(positionSec: number): number {
		const exact = (positionSec * this.sampleRate - this.window / 2) / this.hop;
		const index = Math.floor(exact);
		return this.kick(index) + (this.kick(index + 1) - this.kick(index)) * (exact - index);
	}

	energy(index: number): number {
		return this.get(index, FIELD.energy);
	}

	bass(index: number): number {
		return this.get(index, FIELD.bassAverage);
	}

	/** First frame at or after index that still has to be analysed, or null when the rest is ready. */
	firstMissing(index: number): number | null {
		let i = Math.max(0, index);
		while (this.blocks.has(i)) i++;
		return i < this.endFrame ? i : null;
	}

	/** How many frames from index on are missing, up to max. */
	missingLength(index: number, max: number): number {
		let length = 0;
		while (length < max && !this.blocks.has(index + length)) length++;
		return length;
	}

	/** Frame whose window is centred on the position. */
	indexAt(positionSec: number): number {
		return Math.max(0, Math.floor((positionSec * this.sampleRate - this.window / 2) / this.hop));
	}
}

/** Reads timeline frames in order, one per hop, the same cadence as the live packets. */
export class TimelineReader {
	private timeline: Timeline | null = null;
	private lastIndex = -1;
	private readonly rhythm = new RhythmTracker();
	private readonly motion = new MotionReader();
	private readonly pulseLead = (timeline: Timeline) => Math.round(PULSE_LEAD_SEC * timeline.framesPerSec);

	/** Returns the frames due now, or null when the position has not been analysed yet. */
	read(timeline: Timeline, positionSec: number, gain: number, songBpm = 0): AudioAnalysis[] | null {
		const index = timeline.indexAt(positionSec);
		if (!timeline.has(index)) {
			// Past the last frame there is nothing left to wait for
			return timeline.firstMissing(index) === null ? [] : null;
		}

		const delta = index - this.lastIndex;
		if (timeline !== this.timeline || delta > 8 || delta < -8) {
			this.timeline = timeline;
			this.lastIndex = index - 1;
		}

		const result: AudioAnalysis[] = [];
		while (this.lastIndex < index) {
			this.lastIndex++;
			if (timeline.has(this.lastIndex)) result.push(this.frame(timeline, this.lastIndex, gain, songBpm));
		}
		return result;
	}

	private frame(timeline: Timeline, index: number, gain: number, songBpm: number): AudioAnalysis {
		const bassAverage = timeline.get(index, FIELD.bassAverage) * gain;
		const trebleAverage = timeline.get(index, FIELD.trebleAverage) * gain;
		const beatIndex = index + this.pulseLead(timeline);
		return {
			version: 2,
			energy: timeline.get(index, FIELD.energy) * gain,
			bass: {
				average: bassAverage,
				max: bassAverage,
				strongest: {
					frequency: timeline.get(index, FIELD.bassFrequency),
					magnitude: timeline.get(index, FIELD.bassMagnitude) * gain,
				},
			},
			treble: {
				average: trebleAverage,
				max: trebleAverage,
				strongest: { frequency: 0, magnitude: timeline.get(index, FIELD.trebleMagnitude) * gain },
			},
			bpm: timeline.get(index, FIELD.bpm),
			beat: pickBeat(
				(i) => timeline.get(i, FIELD.kick),
				beatIndex,
				timeline.get(beatIndex + 1, FIELD.bassMagnitude) * gain,
			),
			rhythm: this.rhythm.at(
				timeline,
				index + Math.round(VIGNETTE_LEAD_SEC * timeline.framesPerSec),
				timeline.framesPerSec,
				songBpm,
			),
			motion: this.motion.at(timeline, index, timeline.framesPerSec),
		};
	}
}

export function parseStretch(buffer: ArrayBuffer): Stretch {
	const headerLength = new DataView(buffer).getUint32(0, true);
	const header: StretchHeader = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, headerLength)));
	const data = new Float32Array(buffer, 4 + headerLength);
	if (header.fields !== FIELD_COUNT || !(header.hop > 0) || !(header.sampleRate > 0) || data.length !== header.frames * FIELD_COUNT) {
		throw new Error("Malformed timeline");
	}
	return { ...header, data };
}

interface Track {
	id: string;
	mediaItem: MediaItem;
	stream: StreamInfo | null;
	timeline: Timeline | null;
	resolving: boolean;
	failed: boolean;
	/** Tempo published by TIDAL, 0 when unknown. */
	bpm: number;
	/** The stretch being waited for, in seconds. */
	pending: { from: number; to: number; sentMs: number } | null;
}

export class TrackTimelines implements AnalysisSource {
	private ws: WebSocket | null = null;
	private ready = false;
	private destroyed = false;
	private reconnectTimer: number | null = null;
	private reconnectDelayMs = 5000;

	private current: Track | null = null;
	private next: Track | null = null;
	private readonly tracks = new Map<string, Track>();

	private readonly clock = new PlaybackClock();
	private readonly reader = new TimelineReader();
	private readonly sync = new LiveSync();
	/** Reported position at the last poll, null while it cannot be compared with live packets. */
	private polled: { position: number; timeMs: number } | null = null;
	private lastRawPollMs = 0;
	private raw = 0;
	private lastSilenceMs = 0;

	constructor(
		private readonly url: string,
		private enabled: boolean,
		private offsetMs: number,
	) {
		if (enabled) this.connect();
	}

	setEnabled(enabled: boolean): void {
		if (this.enabled === enabled) return;
		this.enabled = enabled;
		if (enabled) this.connect();
		else this.disconnect();
	}

	setOffsetMs(offsetMs: number): void {
		this.offsetMs = offsetMs;
	}

	/** Call on every track change. Only the first seconds are requested; poll() asks for the rest as it plays. */
	setCurrent(mediaItem: MediaItem | undefined, positionSec = 0): void {
		this.next = null;
		this.polled = null;
		this.sync.clear();
		this.current = this.track(mediaItem);
		if (!this.current) return;
		// Anything still running was asked for as a preload, which the next preload would cancel: ask again
		this.current.pending = null;
		if (this.current.failed) {
			this.current.failed = false;
			this.current.stream = null;
		}
		this.ensure(this.current, positionSec, FIRST_STRETCH_SEC, false);
	}

	setNext(mediaItem: MediaItem | undefined): void {
		this.next = this.track(mediaItem);
		if (this.next && this.next !== this.current) this.ensure(this.next, 0, NEXT_TRACK_SEC, true);
	}

	/** Tempo TIDAL publishes for the current song, 0 when unknown. */
	get songBpm(): number {
		return this.current?.bpm ?? 0;
	}

	/** Correction applied to the player's position, in milliseconds. */
	get syncMs(): number {
		return this.sync.offsetSec * 1000;
	}

	/** Every live packet goes through here: its kick shows how far the player's position is from the sound. */
	observeLive(kick: number | undefined, nowMs: number): void {
		if (kick === undefined || !this.polled || nowMs - this.polled.timeMs > 100) return;
		this.sync.add(kick, this.polled.position + (nowMs - this.polled.timeMs) / 1000, nowMs);
	}

	poll(nowMs: number): AudioAnalysis[] | null {
		this.polled = null;
		if (!this.enabled) return null;

		const trackId = String(PlayState.playbackContext?.actualProductId ?? "");
		const track = this.current;
		if (!track || track.id !== trackId || track.failed) return null;

		// Until the player exposes a position every read is an expensive module search, so slow down
		if (this.raw > 0 || nowMs - this.lastRawPollMs > 500) {
			this.lastRawPollMs = nowMs;
			this.raw = PlayState.currentTime;
		}

		const playing = PlayState.state === "PLAYING" && PlayState.desiredState === "PLAYING";
		const position = this.clock.update(trackId, this.raw, nowMs, playing);
		if (position === null) return null;

		const { timeline, stream } = track;
		const priming = stream?.isAac && timeline ? AAC_PRIMING_SAMPLES / timeline.sampleRate : 0;
		const target = Math.max(0, position + this.sync.offsetSec + ATTACK_LEAD_SEC + this.offsetMs / 1000 + priming);
		this.ensure(track, target, MIN_AHEAD_SEC, false);

		if (!timeline) return null;
		if (!playing) {
			if (nowMs - this.lastSilenceMs < 20) return [];
			this.lastSilenceMs = nowMs;
			return [SILENCE];
		}
		this.polled = { position: position + priming, timeMs: nowMs };
		this.sync.update((at) => timeline.kickAt(at), nowMs);
		return this.reader.read(timeline, target, this.gainFor(stream), track.bpm);
	}

	destroy(): void {
		this.destroyed = true;
		this.disconnect();
		this.tracks.clear();
		this.current = null;
		this.next = null;
	}

	// The live capture hears TIDAL after loudness normalization; match it so intensity feels the same
	private gainFor(stream: StreamInfo | null): number {
		if (!stream) return 1;
		switch (redux.store.getState().settings?.audioNormalization) {
			case "ALBUM": return stream.albumGain;
			case "TRACK": return stream.trackGain;
			default: return 1;
		}
	}

	private track(mediaItem: MediaItem | undefined): Track | null {
		if (!mediaItem || mediaItem.contentType !== "track") return null;
		const id = String(mediaItem.id);
		const track: Track = this.tracks.get(id) ?? {
			id, mediaItem, stream: null, timeline: null, resolving: false, failed: false, bpm: mediaItem.tidalItem?.bpm ?? 0, pending: null,
		};
		if (!this.tracks.has(id) && !track.bpm) void this.fetchBpm(track);
		// Most recently used last
		this.tracks.delete(id);
		this.tracks.set(id, track);
		for (const [oldId, old] of this.tracks) {
			if (this.tracks.size <= MAX_CACHED_TRACKS) break;
			if (old !== this.current && old !== track) this.tracks.delete(oldId);
		}
		return track;
	}

	/** Queue entries often come without the tempo; the full track details have it. */
	private async fetchBpm(track: Track): Promise<void> {
		try {
			await track.mediaItem.fetchTidalMediaItem();
			track.bpm = track.mediaItem.tidalItem?.bpm ?? 0;
		} catch { }
	}

	/** Requests the next missing stretch if less than aheadSec is ready from this position on. */
	private ensure(track: Track, positionSec: number, aheadSec: number, preload: boolean): void {
		if (!this.ready || track.failed) return;
		if (!track.stream) {
			void this.resolve(track, positionSec, aheadSec, preload);
			return;
		}

		const { timeline, pending } = track;
		let from = positionSec;
		let seconds = preload ? NEXT_TRACK_SEC : FIRST_STRETCH_SEC;
		if (timeline) {
			const index = timeline.indexAt(positionSec);
			const missing = timeline.firstMissing(index);
			if (missing === null || missing - index >= aheadSec * timeline.framesPerSec) return;
			from = missing / timeline.framesPerSec;
			if (missing > index && !preload) seconds = STRETCH_SEC;
			seconds = timeline.missingLength(missing, Math.ceil(seconds * timeline.framesPerSec)) / timeline.framesPerSec;
		}

		if (pending) {
			const covered = from >= pending.from - 0.1 && from < pending.to;
			const timedOut = performance.now() - pending.sentMs > REQUEST_TIMEOUT_MS;
			if (covered && !timedOut) return;
			if (covered) {
				this.fail(track);
				return;
			}
		}

		track.pending = { from, to: from + seconds, sentMs: performance.now() };
		this.ws?.send(JSON.stringify({
			type: "analyze",
			trackId: track.id,
			preload,
			from,
			seconds,
			duration: track.mediaItem.duration ?? 0,
			urls: track.stream.urls,
		}));
	}

	private async resolve(track: Track, positionSec: number, aheadSec: number, preload: boolean): Promise<void> {
		if (track.resolving) return;
		track.resolving = true;
		const stream = await resolveStream(track.mediaItem);
		track.resolving = false;
		if (!stream) {
			this.fail(track);
			return;
		}
		track.stream = stream;
		// The user may have skipped meanwhile. The current track is asked for again by poll() if it has moved on
		if (track === this.current) this.ensure(track, positionSec, aheadSec, false);
		else if (track === this.next) this.ensure(track, positionSec, aheadSec, preload);
	}

	private async preloadNext(): Promise<void> {
		const current = this.current;
		if (this.next) return;
		try {
			const upcoming = await PlayState.nextMediaItem();
			if (upcoming && this.current === current && !this.next) this.setNext(upcoming);
		} catch { }
	}

	private fail(track: Track): void {
		track.failed = true;
		track.pending = null;
		if (track === this.current) void this.preloadNext();
	}

	private store(stretch: Stretch): void {
		const track = this.tracks.get(stretch.trackId);
		if (!track) return;
		track.timeline ??= new Timeline(stretch.sampleRate, stretch.hop, stretch.window);
		track.timeline.add(stretch);

		const startSec = stretch.start / track.timeline.framesPerSec;
		if (track.pending && Math.abs(startSec - track.pending.from) < 0.1) track.pending = null;
		if (track === this.current) void this.preloadNext();
	}

	private onMessage(socket: WebSocket, data: unknown): void {
		if (data instanceof ArrayBuffer) {
			this.store(parseStretch(data));
			return;
		}

		const message = JSON.parse(String(data));
		// reactivo < 0.4 ignores the path and streams live packets here. Never send it a request:
		// it would take the text for an audio device id.
		if (Array.isArray(message)) {
			this.reconnectDelayMs = LEGACY_RETRY_MS;
			socket.close();
			return;
		}
		if (message.type === "hello" && message.apiVersion >= TIMELINE_API_VERSION) {
			this.ready = true;
			this.reconnectDelayMs = 5000;
			if (this.current) this.ensure(this.current, Math.max(0, this.raw), FIRST_STRETCH_SEC, false);
		} else if (message.type === "timeline_error") {
			const track = this.tracks.get(message.trackId);
			if (track) this.fail(track);
		}
	}

	private connect(): void {
		if (this.destroyed || !this.enabled) return;
		this.disconnect();

		const socket = new WebSocket(this.url);
		socket.binaryType = "arraybuffer";
		this.ws = socket;
		socket.onmessage = (event) => {
			try {
				this.onMessage(socket, event.data);
			} catch (error) {
				console.warn("[reactivo] Ignored timeline message:", error);
			}
		};
		socket.onclose = () => {
			if (this.ws !== socket) return;
			this.disconnect();
			this.reconnectTimer = window.setTimeout(() => this.connect(), this.reconnectDelayMs);
			this.reconnectDelayMs = Math.max(this.reconnectDelayMs, Math.min(60000, this.reconnectDelayMs * 2));
		};
	}

	private disconnect(): void {
		if (this.reconnectTimer !== null) {
			clearTimeout(this.reconnectTimer);
			this.reconnectTimer = null;
		}
		const socket = this.ws;
		this.ws = null;
		this.ready = false;
		for (const track of this.tracks.values()) track.pending = null;
		if (socket) {
			socket.onmessage = null;
			socket.onclose = null;
			socket.close();
		}
	}
}
