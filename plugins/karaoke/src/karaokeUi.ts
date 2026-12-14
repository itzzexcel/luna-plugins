import type { EngineStatus, StemName } from "./bridgeClient";
import {
	STEMS,
	STEM_LABELS,
	computeEffectiveGains,
	isStemAudible,
	needsInstrumentalModel,
	type StemMixState,
} from "./stems";

export interface KaraokeUiState {
	enabled: boolean;
	mix: StemMixState;
	dspOnly: boolean;
}

export interface KaraokeUiCallbacks {
	onToggleEnabled: (enabled: boolean) => void;
	onSetStemLevel: (stem: StemName, pct: number) => void;
	onToggleMute: (stem: StemName) => void;
	onToggleSolo: (stem: StemName) => void;
	onSetDspOnly: (dspOnly: boolean) => void;
	onDownloadModel: (model: "karaoke" | "instrumental") => void;
	onReconnect: () => void;
	getInitialState: () => KaraokeUiState & { port: number };
}

const RELEASES_URL = "https://github.com/itzzexcel/karaoke-engine/releases/latest";

const MODEL_LABELS: Record<"karaoke" | "instrumental", string> = {
	karaoke: "Download KARA_2 model (vocal split)",
	instrumental: "Download Inst_HQ_3 model (backing split)",
};

interface StemRow {
	root: HTMLDivElement;
	muteBtn: HTMLButtonElement;
	soloBtn: HTMLButtonElement;
	valueLabel: HTMLSpanElement;
	slider: HTMLDivElement;
	fill: HTMLDivElement;
	thumb: HTMLDivElement;
}

const STYLE_ID = "karaoke-geist-styles";

const GEIST_CSS = `
	.krk-mic-btn,
	.krk-mic-btn:hover,
	.krk-mic-btn:active,
	.krk-mic-btn:focus,
	.krk-mic-btn:focus-visible,
	.krk-mic-btn[data-active="true"],
	.krk-mic-btn[data-active="true"]:hover {
		background: transparent !important;
		background-color: transparent !important;
		border-color: transparent !important;
		box-shadow: none !important;
	}
	.krk-mic-btn {
		position: relative;
		width: 28px;
		height: 28px;
		border-radius: 6px;
		border: none;
		background: transparent !important;
		color: rgba(255, 255, 255, 0.62);
		display: inline-flex;
		align-items: center;
		justify-content: center;
		cursor: pointer;
		margin: 0 2px;
		padding: 0;
		flex-shrink: 0;
		transition: color 120ms ease;
	}
	.krk-mic-btn:hover {
		color: #ededed;
	}
	.krk-mic-btn[data-active="true"] {
		color: #ededed;
	}
	.krk-pop button:focus-visible,
	.krk-slider:focus-visible {
		outline: 1px solid #ededed;
		outline-offset: 1px;
	}
	.krk-mic-dot {
		position: absolute;
		bottom: 3px;
		left: 50%;
		width: 4px;
		height: 4px;
		margin-left: -2px;
		border-radius: 999px;
		background: #ededed;
		opacity: 0;
		pointer-events: none;
		transition: opacity 120ms ease;
	}
	.krk-mic-btn[data-active="true"] .krk-mic-dot {
		opacity: 1;
	}

	.krk-pop {
		position: fixed;
		right: 24px;
		bottom: 84px;
		width: 288px;
		z-index: 999990;
		display: none;
		flex-direction: column;
		background: #0a0a0a;
		border: 1px solid #262626;
		border-radius: 10px;
		box-shadow: 0 12px 32px rgba(0, 0, 0, 0.72);
		color: #ededed;
		font-family: "Geist", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
		font-variant-numeric: tabular-nums;
		-webkit-font-smoothing: antialiased;
		user-select: none;
		overflow: hidden;
	}

	.krk-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 12px 12px 10px;
		border-bottom: 1px solid #1a1a1a;
	}
	.krk-title-wrap {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}
	.krk-title {
		font-size: 13px;
		font-weight: 500;
		line-height: 1.25;
		letter-spacing: -0.01em;
		color: #ededed;
	}
	.krk-status {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-size: 11px;
		font-weight: 400;
		line-height: 1.3;
		color: #888888;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.krk-status-dot {
		width: 6px;
		height: 6px;
		border-radius: 999px;
		background: #525252;
		flex-shrink: 0;
	}

	.krk-switch {
		position: relative;
		width: 32px;
		height: 18px;
		padding: 0;
		border: 1px solid #2e2e2e;
		border-radius: 999px;
		background: #262626;
		cursor: pointer;
		flex-shrink: 0;
		transition: background 140ms ease, border-color 140ms ease;
	}
	.krk-switch[aria-checked="true"] {
		background: #ededed;
		border-color: #ededed;
	}
	.krk-switch-thumb {
		position: absolute;
		top: 2px;
		left: 2px;
		width: 12px;
		height: 12px;
		border-radius: 999px;
		background: #888888;
		transition: transform 140ms ease, background 140ms ease;
		pointer-events: none;
	}
	.krk-switch[aria-checked="true"] .krk-switch-thumb {
		transform: translateX(14px);
		background: #0a0a0a;
	}

	.krk-val {
		font-size: 12px;
		font-weight: 500;
		color: #ededed;
	}

	.krk-slider {
		position: relative;
		height: 24px;
		display: flex;
		align-items: center;
		cursor: pointer;
		touch-action: none;
		border-radius: 4px;
	}
	.krk-slider-rail {
		position: relative;
		width: 100%;
		height: 3px;
		border-radius: 999px;
		background: #262626;
	}
	.krk-slider-fill {
		position: absolute;
		left: 0;
		top: 0;
		bottom: 0;
		width: 15%;
		border-radius: 999px;
		background: #ededed;
		pointer-events: none;
	}
	.krk-slider-thumb {
		position: absolute;
		top: 50%;
		left: 15%;
		width: 12px;
		height: 12px;
		margin-left: -6px;
		margin-top: -6px;
		border-radius: 999px;
		background: #ededed;
		border: 1px solid #0a0a0a;
		box-shadow: 0 1px 3px rgba(0, 0, 0, 0.6);
		pointer-events: none;
		transition: transform 90ms ease;
	}
	.krk-slider:hover .krk-slider-thumb,
	.krk-slider[data-dragging="true"] .krk-slider-thumb {
		transform: scale(1.12);
	}

	.krk-foot {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 10px 12px 12px;
	}
	.krk-seg {
		display: grid;
		grid-template-columns: repeat(2, 1fr);
		gap: 2px;
		padding: 2px;
		border-radius: 7px;
		background: #141414;
		border: 1px solid #222222;
	}
	.krk-seg-btn {
		height: 24px;
		padding: 0 4px;
		border: none;
		border-radius: 5px;
		background: transparent;
		color: #777777;
		font-family: inherit;
		font-size: 11px;
		font-weight: 500;
		cursor: pointer;
		transition: background 110ms ease, color 110ms ease;
	}
	.krk-seg-btn:hover {
		color: #d4d4d4;
	}
	.krk-seg-btn[data-active="true"] {
		background: #262626;
		color: #ededed;
	}

	.krk-dl {
		display: none;
		flex-direction: column;
		gap: 6px;
	}
	.krk-dl-btn {
		height: 28px;
		padding: 0 10px;
		border-radius: 6px;
		border: 1px solid #2a2a2a;
		background: #141414;
		color: #ededed;
		font-family: inherit;
		font-size: 11px;
		font-weight: 500;
		cursor: pointer;
		transition: background 110ms ease, border-color 110ms ease;
	}
	.krk-dl-btn:hover:not(:disabled) {
		background: #1c1c1c;
		border-color: #3a3a3a;
	}
	.krk-dl-btn:disabled {
		color: #888888;
		cursor: default;
	}
	.krk-dl-track {
		display: none;
		height: 2px;
		border-radius: 999px;
		background: #262626;
		overflow: hidden;
	}
	.krk-dl-bar {
		height: 100%;
		width: 0%;
		background: #ededed;
		transition: width 120ms linear;
	}

	.krk-offline {
		display: none;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 6px 8px;
		border-radius: 6px;
		background: #141414;
		border: 1px solid #262626;
		font-size: 11px;
		color: #888888;
	}
	.krk-retry-btn {
		height: 22px;
		padding: 0 8px;
		border-radius: 5px;
		border: none;
		background: #ededed;
		color: #0a0a0a;
		font-family: inherit;
		font-size: 11px;
		font-weight: 500;
		cursor: pointer;
		flex-shrink: 0;
		transition: opacity 110ms ease;
	}
	.krk-retry-btn:hover {
		opacity: 0.88;
	}

	.krk-mixer {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 12px;
		border-bottom: 1px solid #1a1a1a;
	}
	.krk-stem {
		display: flex;
		flex-direction: column;
		gap: 2px;
		transition: opacity 120ms ease;
	}
	.krk-stem[data-audible="false"] {
		opacity: 0.45;
	}
	.krk-stem[data-dimmed="true"] .krk-slider {
		opacity: 0.5;
	}
	.krk-stem-head {
		display: flex;
		align-items: center;
		gap: 6px;
	}
	.krk-stem-name {
		flex: 1;
		min-width: 0;
		font-size: 11px;
		font-weight: 500;
		color: #d4d4d4;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.krk-stem-btn {
		width: 20px;
		height: 18px;
		padding: 0;
		border-radius: 4px;
		border: 1px solid #262626;
		background: #141414;
		color: #777777;
		font-family: inherit;
		font-size: 10px;
		font-weight: 600;
		line-height: 1;
		cursor: pointer;
		flex-shrink: 0;
		transition: background 110ms ease, color 110ms ease, border-color 110ms ease;
	}
	.krk-stem-btn:hover {
		color: #ededed;
		border-color: #3a3a3a;
	}
	.krk-stem-btn[data-kind="mute"][data-active="true"] {
		background: #ef4444;
		border-color: #ef4444;
		color: #0a0a0a;
	}
	.krk-stem-btn[data-kind="solo"][data-active="true"] {
		background: #eab308;
		border-color: #eab308;
		color: #0a0a0a;
	}
	.krk-stem .krk-val {
		width: 34px;
		text-align: right;
		flex-shrink: 0;
	}
	.krk-hint {
		display: none;
		font-size: 11px;
		line-height: 1.35;
		color: #888888;
	}
	.krk-hint a {
		color: #ededed;
	}
`;

/**
 * Minimal Vercel / Geist footer button and Moises-style 3-stem mixer popover.
 */
export class KaraokeUi {
	private callbacks: KaraokeUiCallbacks;
	private styleEl: HTMLStyleElement;
	private micButton: HTMLButtonElement;
	private popover: HTMLDivElement;

	private enableToggle!: HTMLButtonElement;
	private statusDot!: HTMLSpanElement;
	private statusText!: HTMLSpanElement;
	private stemRows!: Record<StemName, StemRow>;
	private aiModeBtn!: HTMLButtonElement;
	private dspModeBtn!: HTMLButtonElement;

	private downloadBox!: HTMLDivElement;
	private downloadBtn!: HTMLButtonElement;
	private downloadTrack!: HTMLDivElement;
	private downloadBar!: HTMLDivElement;
	private offlineBanner!: HTMLDivElement;
	private legacyHint!: HTMLDivElement;

	private domObserver: MutationObserver | null = null;
	private mountCheckTimer: number | null = null;
	private isOpen = false;
	private destroyed = false;

	private state: KaraokeUiState;
	private neededModel: "karaoke" | "instrumental" | null = null;
	private latestStatus: EngineStatus | null = null;
	private latestConnected = false;
	private engineHasStems: boolean | null = null;

	constructor(callbacks: KaraokeUiCallbacks) {
		this.callbacks = callbacks;
		const init = callbacks.getInitialState();
		this.state = { enabled: init.enabled, mix: init.mix, dspOnly: init.dspOnly };

		this.styleEl = this.ensureStyles();
		this.micButton = this.createMicButton();
		this.popover = this.createPopover(init.port);

		document.body.appendChild(this.popover);
		document.addEventListener("pointerdown", this.handleOutsidePointerDown, true);
		document.addEventListener("keydown", this.handleKeyDown, true);

		this.ensureMounted();
		if (typeof MutationObserver !== "undefined") {
			this.domObserver = new MutationObserver(() => {
				if (this.mountCheckTimer !== null) return;
				this.mountCheckTimer = window.setTimeout(() => {
					this.mountCheckTimer = null;
					this.ensureMounted();
				}, 300);
			});
			this.domObserver.observe(document.body, { childList: true, subtree: true });
		}

		this.render();
	}

	private ensureStyles(): HTMLStyleElement {
		const existing = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
		const style = existing ?? document.createElement("style");
		style.id = STYLE_ID;
		style.textContent = GEIST_CSS;
		if (!existing) document.head.appendChild(style);
		return style;
	}

	private createMicButton(): HTMLButtonElement {
		const btn = document.createElement("button");
		btn.type = "button";
		btn.className = "krk-mic-btn";
		btn.title = "Stems";
		btn.setAttribute("data-test", "karaoke-sing-toggle");
		btn.setAttribute("data-active", "false");
		btn.innerHTML = `
			<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
				<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/>
				<path d="M19 10v2a7 7 0 0 1-14 0v-2"/>
				<line x1="12" x2="12" y1="19" y2="22"/>
			</svg>
			<span class="krk-mic-dot" aria-hidden="true"></span>
		`;
		btn.addEventListener("click", (e) => {
			e.stopPropagation();
			this.togglePopover();
		});
		return btn;
	}

	private createPopover(port: number): HTMLDivElement {
		const pop = document.createElement("div");
		pop.className = "krk-pop";

		// Header row
		const header = document.createElement("div");
		header.className = "krk-head";

		const titleCol = document.createElement("div");
		titleCol.className = "krk-title-wrap";

		const title = document.createElement("span");
		title.className = "krk-title";
		title.textContent = "Stems";

		const statusRow = document.createElement("span");
		statusRow.className = "krk-status";
		this.statusDot = document.createElement("span");
		this.statusDot.className = "krk-status-dot";
		this.statusText = document.createElement("span");
		this.statusText.textContent = "Connecting";
		statusRow.appendChild(this.statusDot);
		statusRow.appendChild(this.statusText);

		titleCol.appendChild(title);
		titleCol.appendChild(statusRow);

		this.enableToggle = document.createElement("button");
		this.enableToggle.type = "button";
		this.enableToggle.className = "krk-switch";
		this.enableToggle.setAttribute("role", "switch");
		this.enableToggle.setAttribute("aria-label", "Toggle live stem control");
		this.enableToggle.setAttribute("aria-checked", String(this.state.enabled));
		const thumb = document.createElement("span");
		thumb.className = "krk-switch-thumb";
		this.enableToggle.appendChild(thumb);
		this.enableToggle.addEventListener("click", () => {
			this.state.enabled = !this.state.enabled;
			this.callbacks.onToggleEnabled(this.state.enabled);
			this.render();
		});

		header.appendChild(titleCol);
		header.appendChild(this.enableToggle);
		pop.appendChild(header);

		// Mixer: one row per stem
		const mixer = document.createElement("div");
		mixer.className = "krk-mixer";
		const rows = {} as Record<StemName, StemRow>;
		for (const stem of STEMS) {
			rows[stem] = this.createStemRow(stem);
			mixer.appendChild(rows[stem].root);
		}
		this.stemRows = rows;
		pop.appendChild(mixer);

		// Footer: AI / DSP segment + download / legacy / offline rows
		const foot = document.createElement("div");
		foot.className = "krk-foot";

		const modeBar = document.createElement("div");
		modeBar.className = "krk-seg";
		const makeModeBtn = (label: string, dsp: boolean): HTMLButtonElement => {
			const b = document.createElement("button");
			b.type = "button";
			b.className = "krk-seg-btn";
			b.textContent = label;
			b.addEventListener("click", () => {
				if (this.state.dspOnly === dsp) return;
				this.callbacks.onSetDspOnly(dsp);
			});
			modeBar.appendChild(b);
			return b;
		};
		this.aiModeBtn = makeModeBtn("AI Stems", false);
		this.dspModeBtn = makeModeBtn("DSP", true);
		foot.appendChild(modeBar);

		this.downloadBox = document.createElement("div");
		this.downloadBox.className = "krk-dl";

		this.downloadBtn = document.createElement("button");
		this.downloadBtn.type = "button";
		this.downloadBtn.className = "krk-dl-btn";
		this.downloadBtn.textContent = MODEL_LABELS.karaoke;
		this.downloadBtn.addEventListener("click", () => {
			if (this.neededModel) this.callbacks.onDownloadModel(this.neededModel);
		});

		this.downloadTrack = document.createElement("div");
		this.downloadTrack.className = "krk-dl-track";
		this.downloadBar = document.createElement("div");
		this.downloadBar.className = "krk-dl-bar";
		this.downloadTrack.appendChild(this.downloadBar);

		this.downloadBox.appendChild(this.downloadBtn);
		this.downloadBox.appendChild(this.downloadTrack);
		foot.appendChild(this.downloadBox);

		this.legacyHint = document.createElement("div");
		this.legacyHint.className = "krk-hint";
		this.legacyHint.append("Backing and Instrumental faders need karaoke-engine with stem support. ");
		const updateLink = document.createElement("a");
		updateLink.href = RELEASES_URL;
		updateLink.target = "_blank";
		updateLink.rel = "noopener noreferrer";
		updateLink.textContent = "Update";
		this.legacyHint.appendChild(updateLink);
		foot.appendChild(this.legacyHint);

		this.offlineBanner = document.createElement("div");
		this.offlineBanner.className = "krk-offline";
		const offlineText = document.createElement("span");
		offlineText.textContent = `Engine offline · :${port}`;
		const actionsWrap = document.createElement("div");
		actionsWrap.style.display = "flex";
		actionsWrap.style.alignItems = "center";
		actionsWrap.style.gap = "4px";

		const getBtn = document.createElement("a");
		getBtn.className = "krk-retry-btn";
		getBtn.style.textDecoration = "none";
		getBtn.style.display = "inline-flex";
		getBtn.style.alignItems = "center";
		getBtn.style.background = "#262626";
		getBtn.style.color = "#ededed";
		getBtn.href = RELEASES_URL;
		getBtn.target = "_blank";
		getBtn.rel = "noopener noreferrer";
		getBtn.textContent = "Get .exe";

		const retryBtn = document.createElement("button");
		retryBtn.type = "button";
		retryBtn.className = "krk-retry-btn";
		retryBtn.textContent = "Retry";
		retryBtn.addEventListener("click", () => this.callbacks.onReconnect());

		actionsWrap.appendChild(getBtn);
		actionsWrap.appendChild(retryBtn);
		this.offlineBanner.appendChild(offlineText);
		this.offlineBanner.appendChild(actionsWrap);
		foot.appendChild(this.offlineBanner);

		pop.appendChild(foot);
		return pop;
	}

	private createStemRow(stem: StemName): StemRow {
		const root = document.createElement("div");
		root.className = "krk-stem";

		const head = document.createElement("div");
		head.className = "krk-stem-head";

		const name = document.createElement("span");
		name.className = "krk-stem-name";
		name.textContent = STEM_LABELS[stem];

		const makeToggle = (kind: "mute" | "solo", label: string, tip: string, onClick: () => void): HTMLButtonElement => {
			const b = document.createElement("button");
			b.type = "button";
			b.className = "krk-stem-btn";
			b.dataset.kind = kind;
			b.textContent = label;
			b.title = tip;
			b.setAttribute("aria-label", `${tip} ${STEM_LABELS[stem]}`);
			b.addEventListener("click", onClick);
			return b;
		};
		const muteBtn = makeToggle("mute", "M", "Mute", () => this.callbacks.onToggleMute(stem));
		const soloBtn = makeToggle("solo", "S", "Solo", () => this.callbacks.onToggleSolo(stem));

		const valueLabel = document.createElement("span");
		valueLabel.className = "krk-val";

		head.appendChild(name);
		head.appendChild(valueLabel);
		head.appendChild(muteBtn);
		head.appendChild(soloBtn);
		root.appendChild(head);

		const slider = document.createElement("div");
		slider.className = "krk-slider";
		slider.tabIndex = 0;
		slider.setAttribute("role", "slider");
		slider.setAttribute("aria-label", `${STEM_LABELS[stem]} level`);
		slider.setAttribute("aria-valuemin", "0");
		slider.setAttribute("aria-valuemax", "100");

		const rail = document.createElement("div");
		rail.className = "krk-slider-rail";
		const fill = document.createElement("div");
		fill.className = "krk-slider-fill";
		const thumb = document.createElement("div");
		thumb.className = "krk-slider-thumb";
		rail.appendChild(fill);
		rail.appendChild(thumb);
		slider.appendChild(rail);
		root.appendChild(slider);

		this.attachSliderHandlers(slider, stem);
		return { root, muteBtn, soloBtn, valueLabel, slider, fill, thumb };
	}

	private commitLevel(stem: StemName, pct: number): void {
		this.callbacks.onSetStemLevel(stem, Math.max(0, Math.min(100, Math.round(pct))));
	}

	private attachSliderHandlers(slider: HTMLDivElement, stem: StemName): void {
		let dragging = false;
		const current = () => this.state.mix.levels[stem];
		const updateFromClientX = (clientX: number) => {
			const rect = slider.getBoundingClientRect();
			if (rect.width <= 0) return;
			this.commitLevel(stem, ((clientX - rect.left) / rect.width) * 100);
		};

		slider.addEventListener("pointerdown", (e) => {
			dragging = true;
			slider.setAttribute("data-dragging", "true");
			try { slider.setPointerCapture(e.pointerId); } catch { }
			updateFromClientX(e.clientX);
		});
		slider.addEventListener("pointermove", (e) => {
			if (dragging) updateFromClientX(e.clientX);
		});
		const endDrag = (e: PointerEvent) => {
			if (!dragging) return;
			dragging = false;
			slider.removeAttribute("data-dragging");
			try { slider.releasePointerCapture(e.pointerId); } catch { }
		};
		slider.addEventListener("pointerup", endDrag);
		slider.addEventListener("pointercancel", endDrag);

		slider.addEventListener("wheel", (e) => {
			e.preventDefault();
			const mag = e.shiftKey ? 2 : 5;
			const dir = e.deltaY < 0 || e.deltaX > 0 ? 1 : -1;
			this.commitLevel(stem, current() + dir * mag);
		}, { passive: false });

		slider.addEventListener("keydown", (e) => {
			const step = e.shiftKey ? 10 : 5;
			if (e.key === "ArrowRight" || e.key === "ArrowUp") {
				e.preventDefault();
				this.commitLevel(stem, current() + step);
			} else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
				e.preventDefault();
				this.commitLevel(stem, current() - step);
			} else if (e.key === "Home") {
				e.preventDefault();
				this.commitLevel(stem, 0);
			} else if (e.key === "End") {
				e.preventDefault();
				this.commitLevel(stem, 100);
			}
		});
	}

	private ensureMounted(): void {
		if (this.destroyed) return;
		if (this.micButton.isConnected) return;

		const footer = document.querySelector<HTMLElement>('[data-test="footer-player"]');
		if (!footer) return;

		const nowPlayingBtn = footer.querySelector<HTMLElement>('[data-test="mp-toggle-now-playing"]');
		if (nowPlayingBtn?.parentElement) {
			nowPlayingBtn.parentElement.insertBefore(this.micButton, nowPlayingBtn);
			return;
		}

		const queueBtn = footer.querySelector<HTMLElement>('[data-test="play-queue-button"]');
		if (queueBtn?.parentElement) {
			queueBtn.parentElement.insertBefore(this.micButton, queueBtn);
			return;
		}

		footer.appendChild(this.micButton);
	}

	private togglePopover(): void {
		this.isOpen = !this.isOpen;
		if (this.isOpen) {
			const rect = this.micButton.getBoundingClientRect();
			if (rect.width > 0) {
				const right = Math.max(12, window.innerWidth - rect.right - 12);
				const bottom = Math.max(76, window.innerHeight - rect.top + 10);
				this.popover.style.right = `${right}px`;
				this.popover.style.bottom = `${bottom}px`;
			}
			this.popover.style.display = "flex";
		} else {
			this.popover.style.display = "none";
		}
	}

	private handleOutsidePointerDown = (e: PointerEvent): void => {
		if (!this.isOpen) return;
		const target = e.target as Node | null;
		if (!target) return;
		if (this.popover.contains(target) || this.micButton.contains(target)) return;
		this.isOpen = false;
		this.popover.style.display = "none";
	};

	private handleKeyDown = (e: KeyboardEvent): void => {
		if (this.isOpen && e.key === "Escape") {
			this.isOpen = false;
			this.popover.style.display = "none";
		}
	};

	public syncExternalConfig(state: KaraokeUiState): void {
		this.state = { enabled: state.enabled, mix: state.mix, dspOnly: state.dspOnly };
		this.render();
	}

	public updateStatus(status: EngineStatus | null, connected: boolean, engineHasStems: boolean | null = null): void {
		this.latestStatus = status;
		this.latestConnected = connected;
		this.engineHasStems = engineHasStems;
		this.render();
	}

	private renderMixer(): void {
		const { mix, dspOnly, enabled } = this.state;
		for (const stem of STEMS) {
			const row = this.stemRows[stem];
			const pct = mix.levels[stem];
			const audible = isStemAudible(mix, stem);
			row.root.setAttribute("data-audible", String(audible));
			// DSP mode only splits "vocals vs rest"; Backing/Instrumental faders do nothing there
			row.root.setAttribute("data-dimmed", String(dspOnly && stem !== "lead"));
			row.fill.style.width = `${pct}%`;
			row.fill.style.background = enabled ? "#ededed" : "#525252";
			row.thumb.style.left = `${pct}%`;
			row.thumb.style.background = enabled ? "#ededed" : "#888888";
			row.slider.setAttribute("aria-valuenow", String(pct));
			row.valueLabel.textContent = `${pct}%`;
			row.muteBtn.setAttribute("data-active", String(mix.mutes[stem]));
			row.muteBtn.setAttribute("aria-pressed", String(mix.mutes[stem]));
			row.soloBtn.setAttribute("data-active", String(mix.solos[stem]));
			row.soloBtn.setAttribute("aria-pressed", String(mix.solos[stem]));
		}

		this.aiModeBtn.setAttribute("data-active", String(!dspOnly));
		this.dspModeBtn.setAttribute("data-active", String(dspOnly));
	}

	private render(): void {
		this.micButton.setAttribute("data-active", String(this.state.enabled));
		this.enableToggle.setAttribute("aria-checked", String(this.state.enabled));
		this.renderMixer();

		if (!this.latestConnected) {
			this.statusDot.style.background = "#ef4444";
			this.statusText.textContent = "Offline";
			this.offlineBanner.style.display = "flex";
			this.downloadBox.style.display = "none";
			this.legacyHint.style.display = "none";
			return;
		}

		this.offlineBanner.style.display = "none";
		this.legacyHint.style.display = this.engineHasStems === false && !this.state.dspOnly ? "block" : "none";

		const st = this.latestStatus;
		if (!st) {
			this.statusDot.style.background = "#525252";
			this.statusText.textContent = "Connected";
			this.downloadBox.style.display = "none";
			return;
		}

		const instPending = !!st.instRequested && (st.instSeparatedPct ?? 0) < 100;
		const instSuffix = instPending ? ` · Inst ${st.instSeparatedPct ?? 0}%` : "";

		if (st.error) {
			this.statusDot.style.background = "#ef4444";
			this.statusText.textContent = st.error.slice(0, 28);
		} else if (!st.enabled) {
			this.statusDot.style.background = "#525252";
			this.statusText.textContent = "Ready";
		} else if (st.state === "loading") {
			this.statusDot.style.background = "#eab308";
			this.statusText.textContent = st.separatedPct > 0 ? `Preparing · ${st.separatedPct}%` : "Preparing...";
		} else if (st.state === "ai_active") {
			this.statusDot.style.background = instPending ? "#eab308" : "#22c55e";
			const label = st.fromCache ? "Cached" : st.provider;
			this.statusText.textContent = `${label} · ${st.separatedPct}%${instSuffix}`;
		} else if (this.state.dspOnly) {
			this.statusDot.style.background = "#ededed";
			this.statusText.textContent = "DSP";
		} else {
			this.statusDot.style.background = "#eab308";
			this.statusText.textContent = `DSP · ${st.separatedPct}%`;
		}

		this.neededModel = this.computeNeededModel(st);
		if (this.neededModel) {
			this.downloadBox.style.display = "flex";
			if (st.downloadProgress >= 0) {
				const dlPct = Math.round(st.downloadProgress * 100);
				this.downloadTrack.style.display = "block";
				this.downloadBar.style.width = `${dlPct}%`;
				this.downloadBtn.textContent = `Downloading · ${dlPct}%`;
				this.downloadBtn.disabled = true;
			} else {
				this.downloadTrack.style.display = "none";
				this.downloadBtn.textContent = MODEL_LABELS[this.neededModel];
				this.downloadBtn.disabled = false;
			}
		} else {
			this.downloadBox.style.display = "none";
		}
	}

	/** KARA_2 is always needed for AI stems; Inst_HQ_3 only once Backing and Instrumental differ. */
	private computeNeededModel(st: EngineStatus): "karaoke" | "instrumental" | null {
		if (this.state.dspOnly) return null;
		if (!st.modelInstalled.karaoke) return "karaoke";
		const gains = computeEffectiveGains(this.state.mix);
		const wantsInst = this.engineHasStems === false
			? gains.backing <= gains.lead // legacy engine "instrumental" mode
			: needsInstrumentalModel(gains);
		return wantsInst && !st.modelInstalled.instrumental ? "instrumental" : null;
	}

	public destroy(): void {
		this.destroyed = true;
		if (this.mountCheckTimer !== null) {
			clearTimeout(this.mountCheckTimer);
			this.mountCheckTimer = null;
		}
		this.domObserver?.disconnect();
		this.domObserver = null;
		document.removeEventListener("pointerdown", this.handleOutsidePointerDown, true);
		document.removeEventListener("keydown", this.handleKeyDown, true);
		this.micButton.remove();
		this.popover.remove();
		this.styleEl.remove();
	}
}
