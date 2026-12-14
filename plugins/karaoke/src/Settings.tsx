import React from "react";
import { LunaButtonSetting, LunaNumberSetting, LunaSettings, LunaSwitchSetting } from "@luna/ui";
import { ReactiveStore } from "@luna/core";
import {
	setKaraokeEnabled,
	setStemLevel,
	setDspOnly,
	setUseGpu,
	setDenoise,
	setAutoPreload,
	setSyncOffsetMs,
	setWsPort,
	setUseLossless,
	setCacheMaxMb,
	clearStemCache,
} from ".";
import type { StemName } from "./bridgeClient";

type BaseSwitchProps = React.ComponentProps<typeof LunaSwitchSetting>;
type AnySwitchProps = Omit<BaseSwitchProps, "onChange"> & {
	onChange: (_: unknown, checked: boolean) => void;
	checked: boolean;
};

const AnySwitch = LunaSwitchSetting as unknown as React.ComponentType<AnySwitchProps>;

export const DataStoreService = await ReactiveStore.getPluginStorage("karaoke", {
	enabled: false,
	// Legacy (pre stem mixer) keys, kept for the one-time migration below
	vocalGain: 15,
	mode: "karaoke" as string,
	// 3-stem mixer (percent)
	stemLead: 15,
	stemBacking: 100,
	stemInst: 100,
	muteLead: false,
	muteBacking: false,
	muteInst: false,
	soloLead: false,
	soloBacking: false,
	soloInst: false,
	dspOnly: false,
	stemsMigrated: false,
	useGpu: true,
	denoise: true,
	autoPreload: true,
	useLossless: false,
	syncOffsetMs: 0,
	cacheMaxMb: 2048,
	wsPort: 5445,
});

// One-time migration from { vocalGain, mode } to the stem mixer
if (!DataStoreService.stemsMigrated) {
	const legacyGain = Number.isFinite(DataStoreService.vocalGain) ? DataStoreService.vocalGain : 15;
	DataStoreService.stemLead = legacyGain;
	DataStoreService.stemBacking = DataStoreService.mode === "instrumental" ? legacyGain : 100;
	DataStoreService.stemInst = 100;
	DataStoreService.dspOnly = DataStoreService.mode === "dsp";
	DataStoreService.stemsMigrated = true;
}

export const STEM_LEVEL_KEY = { lead: "stemLead", backing: "stemBacking", instrumental: "stemInst" } as const satisfies Record<StemName, string>;
export const STEM_MUTE_KEY = { lead: "muteLead", backing: "muteBacking", instrumental: "muteInst" } as const satisfies Record<StemName, string>;
export const STEM_SOLO_KEY = { lead: "soloLead", backing: "soloBacking", instrumental: "soloInst" } as const satisfies Record<StemName, string>;

const parsePct = (val: unknown, fallback: number): number => {
	const num = Number(val);
	return Math.max(0, Math.min(100, Math.round(Number.isFinite(num) ? num : fallback)));
};

export const Settings = () => {
	const [enabled, setEnabledState] = React.useState<boolean>(DataStoreService.enabled ?? false);
	const [leadPct, setLeadState] = React.useState<number>(DataStoreService.stemLead ?? 15);
	const [backingPct, setBackingState] = React.useState<number>(DataStoreService.stemBacking ?? 100);
	const [instPct, setInstState] = React.useState<number>(DataStoreService.stemInst ?? 100);
	const [dspOnly, setDspOnlyState] = React.useState<boolean>(DataStoreService.dspOnly ?? false);
	const [useGpu, setUseGpuState] = React.useState<boolean>(DataStoreService.useGpu ?? true);
	const [denoise, setDenoiseState] = React.useState<boolean>(DataStoreService.denoise ?? true);
	const [autoPreload, setAutoPreloadState] = React.useState<boolean>(DataStoreService.autoPreload ?? true);
	const [useLossless, setUseLosslessState] = React.useState<boolean>(DataStoreService.useLossless ?? false);
	const [syncOffsetMs, setSyncOffsetState] = React.useState<number>(DataStoreService.syncOffsetMs ?? 0);
	const [cacheMaxMb, setCacheMaxMbState] = React.useState<number>(DataStoreService.cacheMaxMb ?? 2048);
	const [wsPort, setWsPortState] = React.useState<number>(DataStoreService.wsPort ?? 5445);

	const onEnabledChange = React.useCallback((_: unknown, checked?: boolean) => {
		const val = !!checked;
		DataStoreService.enabled = val;
		setEnabledState(val);
		setKaraokeEnabled(val);
	}, []);

	const makeStemHandler = (stem: StemName, setState: (v: number) => void, fallback: number) => (val?: any) => {
		const pct = parsePct(val, fallback);
		setState(pct);
		setStemLevel(stem, pct);
	};
	const onLeadChange = React.useCallback(makeStemHandler("lead", setLeadState, 15), []);
	const onBackingChange = React.useCallback(makeStemHandler("backing", setBackingState, 100), []);
	const onInstChange = React.useCallback(makeStemHandler("instrumental", setInstState, 100), []);

	const onDspOnlyChange = React.useCallback((_: unknown, checked?: boolean) => {
		const val = !!checked;
		setDspOnlyState(val);
		setDspOnly(val);
	}, []);

	const onUseGpuChange = React.useCallback((_: unknown, checked?: boolean) => {
		const val = !!checked;
		DataStoreService.useGpu = val;
		setUseGpuState(val);
		setUseGpu(val);
	}, []);

	const onDenoiseChange = React.useCallback((_: unknown, checked?: boolean) => {
		const val = !!checked;
		setDenoiseState(val);
		setDenoise(val);
	}, []);

	const onAutoPreloadChange = React.useCallback((_: unknown, checked?: boolean) => {
		const val = !!checked;
		DataStoreService.autoPreload = val;
		setAutoPreloadState(val);
		setAutoPreload(val);
	}, []);

	const onUseLosslessChange = React.useCallback((_: unknown, checked?: boolean) => {
		const val = !!checked;
		DataStoreService.useLossless = val;
		setUseLosslessState(val);
		setUseLossless(val);
	}, []);

	const onSyncOffsetChange = React.useCallback((val?: any) => {
		const num = Number.isFinite(Number(val)) ? Number(val) : 0;
		const clamped = Math.max(-200, Math.min(200, Math.round(num)));
		DataStoreService.syncOffsetMs = clamped;
		setSyncOffsetState(clamped);
		setSyncOffsetMs(clamped);
	}, []);

	const onWsPortChange = React.useCallback((val?: any) => {
		const num = Number.isFinite(Number(val)) ? Number(val) : 5445;
		const clamped = Math.max(1024, Math.min(65535, Math.round(num)));
		DataStoreService.wsPort = clamped;
		setWsPortState(clamped);
		setWsPort(clamped);
	}, []);

	const onCacheMaxMbChange = React.useCallback((val?: any) => {
		const num = Number.isFinite(Number(val)) ? Number(val) : 2048;
		const clamped = Math.max(256, Math.min(16384, Math.round(num)));
		DataStoreService.cacheMaxMb = clamped;
		setCacheMaxMbState(clamped);
		setCacheMaxMb(clamped);
	}, []);

	const onClearCache = React.useCallback(() => {
		clearStemCache();
	}, []);

	return (
		<LunaSettings>
			<AnySwitch
				title="Enable Karaoke Mode"
				desc="Intercepts TIDALPlayer cleanly in Windows via karaoke-engine (ws://127.0.0.1:5445) for live stem volume control."
				checked={enabled}
				onChange={onEnabledChange}
			/>
			<LunaNumberSetting
				title="Lead Vocals (%)"
				value={leadPct}
				min={0}
				max={100}
				step={1}
				desc="Main voice level: 0 = removed, 15 = subtle guide vocal (Apple Sing style), 100 = original."
				onNumber={onLeadChange}
			/>
			<LunaNumberSetting
				title="Backing / Chorus (%)"
				value={backingPct}
				min={0}
				max={100}
				step={1}
				desc="Harmonies, choruses and ad-libs. A level different from Instrumental runs the Inst_HQ_3 model as a second pass."
				onNumber={onBackingChange}
			/>
			<LunaNumberSetting
				title="Instrumental (%)"
				value={instPct}
				min={0}
				max={100}
				step={1}
				desc="Band / music bed level. 0 with both vocal stems at 100 gives an a cappella."
				onNumber={onInstChange}
			/>
			<AnySwitch
				title="Fast DSP Only Mode (Zero AI / Zero VRAM)"
				desc="Uses instant spectral Mid-Side vocal suppression without loading any ONNX model. Only the Lead Vocals level applies."
				checked={dspOnly}
				onChange={onDspOnlyChange}
			/>
			<AnySwitch
				title="GPU Acceleration (DirectML)"
				desc="Run real-time ONNX stem separation on your Windows GPU via DirectML (recommended for 30x+ lookahead speed)."
				checked={useGpu}
				onChange={onUseGpuChange}
			/>
			<AnySwitch
				title="Denoise AI Stems"
				desc="Removes the faint static/hiss the AI models add in quiet passages (runs each model twice; first-time separation takes longer)."
				checked={denoise}
				onChange={onDenoiseChange}
			/>
			<AnySwitch
				title="Preload Next Track Stems"
				desc="Pre-separates queued tracks ahead of transitions for gapless playback."
				checked={autoPreload}
				onChange={onAutoPreloadChange}
			/>
			<AnySwitch
				title="Use Lossless FLAC Stream"
				desc="Off (Recommended): streams fast 320 kbps AAC (~5 MB, instant load). On: streams full Lossless FLAC (~30 MB)."
				checked={useLossless}
				onChange={onUseLosslessChange}
			/>
			<LunaNumberSetting
				title="Audio Sync Offset (ms)"
				value={syncOffsetMs}
				min={-200}
				max={200}
				step={5}
				desc="Fine-tune synchronization with Tidal lyrics (-200 to +200 ms, default: 0)."
				onNumber={onSyncOffsetChange}
			/>
			<LunaNumberSetting
				title="Karaoke Engine Port"
				value={wsPort}
				min={1024}
				max={65535}
				step={1}
				desc="Local WebSocket control port for Windows karaoke-engine.exe (default: 5445)."
				onNumber={onWsPortChange}
			/>
			<LunaNumberSetting
				title="Stem Disk Cache Limit (MB)"
				value={cacheMaxMb}
				min={256}
				max={16384}
				step={256}
				desc="Maximum disk space in %LOCALAPPDATA%\\karaoke-engine\\cache for instant cached stems (256–16384 MB)."
				onNumber={onCacheMaxMbChange}
			/>
			<LunaButtonSetting
				title="Clear Stem Cache"
				desc="Remove all cached decoded tracks and AI stems from disk."
				onClick={onClearCache}
			>
				Clear Cache
			</LunaButtonSetting>
		</LunaSettings>
	);
};
