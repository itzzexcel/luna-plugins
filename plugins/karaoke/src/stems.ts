import type { StemGains, StemName } from "./bridgeClient";

export const STEMS: readonly StemName[] = ["lead", "backing", "instrumental"];

export const STEM_LABELS: Record<StemName, string> = {
	lead: "Lead Vocals",
	backing: "Backing / Chorus",
	instrumental: "Instrumental",
};

/** Fader levels in percent (0..100). */
export type StemLevels = Record<StemName, number>;
export type StemFlags = Record<StemName, boolean>;

export interface StemMixState {
	levels: StemLevels;
	mutes: StemFlags;
	solos: StemFlags;
}

export const clampPct = (v: number): number => Math.max(0, Math.min(100, Math.round(Number.isFinite(v) ? v : 0)));

/** Solo wins over mute: with any stem solo'd, only solo'd stems are audible. */
export function isStemAudible(state: StemMixState, stem: StemName): boolean {
	const anySolo = STEMS.some((s) => state.solos[s]);
	return anySolo ? state.solos[stem] : !state.mutes[stem];
}

export function computeEffectiveGains(state: StemMixState): StemGains {
	const gain = (stem: StemName) => (isStemAudible(state, stem) ? clampPct(state.levels[stem]) / 100 : 0);
	return { lead: gain("lead"), backing: gain("backing"), instrumental: gain("instrumental") };
}

/** The Inst_HQ_3 pass is only needed when Backing and Instrumental play at different levels. */
export const needsInstrumentalModel = (g: StemGains): boolean => Math.abs(g.backing - g.instrumental) > 0.01;
