/**
 * The cover background of rl-mobile's Beat Pulse, for WebGL. Four big copies of the cover lie on each other, turn and
 * wander at their own pace, get stirred, and only then blurred. Bending a picture that is already blurred gives bands
 * instead of soft fields. Port of BeatScene.java and BeatLook.java: change them together.
 */

import type { MotionState } from "./beatMotion";

export const COVER_SIZE = 128;
/** Short side of the picture before the blur, which hides everything finer. */
const SCENE_SIDE = 96;
/** Spread of the blur, in short sides of the screen. {@link CoverLook} adapts it to the cover. */
const BLUR = 0.155;
const FADE_SEC = 0.9;
/** Samples to each side, up to three spreads away. */
const BLUR_TAPS = 20;

const HEAD = `
precision highp float;
varying vec2 v_uv;
`;

/** Lengths are in short sides of the screen. A wide screen gets the picture of a tall one, turned on its side. */
const SCENE_SHADER = `${HEAD}uniform sampler2D before;
uniform sampler2D now;
uniform float uFade;
uniform vec2 uSize;
uniform float uWide;
uniform float uFlow;
uniform float uLow;
uniform float uVoice;
uniform float uEnergy;
uniform float uSway;
uniform float uBeat;
// -1 pulls the picture together on a beat instead of swelling it
uniform float uSwell;
vec2 turned(vec2 v, float angle) {
	float c = cos(angle);
	float n = sin(angle);
	return vec2(c * v.x - n * v.y, n * v.x + c * v.y);
}
vec3 cover(vec2 u) {
	vec2 at = (clamp(u, 0.0, 1.0) * ${COVER_SIZE - 1}.0 + 0.5) / ${COVER_SIZE}.0;
	return mix(texture2D(before, at).rgb, texture2D(now, at).rgb, uFade);
}
// The turn grows towards the middle of the stirred area
vec2 stirred(vec2 s, vec2 mid, float amount) {
	vec2 d = s - mid;
	float near = max(0.0, 1.0 - length(d));
	return mid + turned(d, amount * near * near);
}
vec3 copy(vec3 under, vec2 from, float size, float angle) {
	vec2 v = turned(from, angle) / size;
	return mix(cover(v + 0.5), under, smoothstep(0.34, 0.5, max(abs(v.x), abs(v.y))));
}
vec4 shade(vec2 p) {
	float tall = uSize.y / uSize.x;
	vec2 q = p / uSize.x;
	vec2 mid = vec2(0.5, tall * 0.5);
	// The folds stay in their place for the whole song and the colours flow through them. A beat
	// does not push along that flow, it swells the cover inside the folds, always in the same spots
	vec2 da = q - vec2(0.58, tall * 0.27);
	vec2 db = q - vec2(0.40, tall * 0.70);
	float wa = 0.50 * uLow + 0.55 * uBeat + 0.10 * uVoice;
	float wb = 0.45 * uVoice + 0.45 * uBeat + 0.15 * uLow;
	vec2 s = q - 0.13 * uSwell * (da * exp(-dot(da, da) * 2.4) * wa + db * exp(-dot(db, db) * 2.4) * wb);
	float amp = 0.02 + 0.01 * uEnergy;
	s += amp * vec2(sin(q.y * 3.1 + uFlow * 0.9), cos(q.x * 3.7 - uFlow * 0.8));
	s = stirred(s, vec2(0.5 + 0.03 * sin(uFlow * 0.22), tall * (0.32 + 0.012 * cos(uFlow * 0.18))), 2.5);
	s = stirred(s, vec2(0.5 - 0.03 * sin(uFlow * 0.16 + 1.0), tall * (0.72 + 0.012 * sin(uFlow * 0.20))), -2.0);
	// The sway from one hit to the next, slower than the beat
	s = mid + turned(s - mid, 0.055 * uSway);
	float bass = 0.45 * uLow + 0.60 * uBeat;
	float tune = 0.45 * uVoice + 0.50 * uBeat;
	// The biggest copy fills the screen, mirrored past its edges
	vec2 u = turned(s - mid, 0.6 + uFlow * 0.18) / (5.7 * (1.0 + 0.02 * bass)) + 0.5;
	vec3 col = cover(1.0 - abs(mod(u, 2.0) - 1.0));
	col = copy(col, s - vec2(0.36, tall * 0.36), 3.8 * (1.0 + 0.03 * tune), 2.2 - uFlow * 0.26);
	float o = uFlow * 0.20 + 2.0;
	col = copy(col, s - vec2(0.5 + 0.17 * cos(o), tall * (0.5 + 0.12 * sin(o))), 3.0 * (1.0 + 0.04 * bass), 4.0 - uFlow * 0.22);
	o = uFlow * 0.26 + 5.0;
	col = copy(col, s - vec2(0.55 + 0.17 * cos(o), tall * (0.52 + 0.144 * sin(o))), 2.0 * (1.0 + 0.025 * (bass + tune)), 1.0 + uFlow * 0.24);
	return vec4(col, 1.0);
}

void main() {
	vec2 p = vec2(v_uv.x, 1.0 - v_uv.y);
	gl_FragColor = shade((uWide > 0.5 ? p.yx : p) * uSize);
}
`;

const BLUR_SHADER = `${HEAD}uniform sampler2D content;
// One spread along the direction of this pass
uniform vec2 uSpread;

void main() {
	vec3 sum = texture2D(content, v_uv).rgb;
	float weights = 1.0;
	for (int i = 1; i <= ${BLUR_TAPS}; i++) {
		float at = float(i) * 3.0 / ${BLUR_TAPS}.0;
		float weight = exp(-0.5 * at * at);
		sum += weight * (texture2D(content, v_uv + uSpread * at).rgb + texture2D(content, v_uv - uSpread * at).rgb);
		weights += 2.0 * weight;
	}
	gl_FragColor = vec4(sum / weights, 1.0);
}
`;

/**
 * Deep colours, black lifted to a soft grey, a darker foot. How much of each depends on the cover.
 */
const GRADE_SHADER = `${HEAD}uniform sampler2D content;
uniform vec2 uSize;
uniform float uLight;
uniform vec3 uMean;
// From CoverLook: bright cover, one colour, nearly black
uniform vec3 uLook;
// Many colours, and the ceiling for them
uniform vec2 uMany;
uniform float uSaturation;
vec4 shade(vec2 p) {
	// Lengths are in short sides of the screen, so that it looks the same on a wide one
	float side = min(uSize.x, uSize.y);
	float tall = uSize.y / side;
	vec2 q = p / side;
	// The cover's average colour runs through everything, so that no field looks cut out
	vec3 col = mix(texture2D(content, v_uv).rgb, uMean, 0.10);
	vec3 luma = vec3(0.299, 0.587, 0.114);
	float grey = dot(col, luma);
	float least = min(col.r, min(col.g, col.b));
	float hue = max(col.r, max(col.g, col.b)) - least;
	// How much of a real colour it is. Colours get richer and brighter with it, and greys stay as they are
	float vivid = smoothstep(0.05, 0.22, hue);
	// No channel may reach zero before the others, or crimson would turn into another red
	// A bright cover or one of a single colour is already full of it
	float calm = 1.0 - (1.0 - 0.57 * uLook.x) * (1.0 - 0.88 * uLook.y);
	float full = 3.0 / (1.0 + 3.0 * uMany.y * hue);
	float rich = min(mix(mix(mix(1.6, 2.6, vivid), 1.0, calm), full, uMany.x), max(1.0 - uMany.x, 0.97 * grey / max(grey - least, 0.001)));
	vec3 strong = max(mix(vec3(grey), col, rich), 0.0);
	// Only real colour gets richer. Greys lean to the average colour: a hint of green in them looked wrong
	vec3 plain = grey * mix(vec3(1.0), uMean / max(dot(uMean, luma), 0.02), 0.40);
	col = mix(plain, strong, mix(max(vivid, smoothstep(0.02, 0.30, hue)), 1.0, uMany.x));
	vivid *= 1.0 - uMany.x;
	float lit = max(col.r, max(col.g, col.b));
	vec3 lift = 0.048 + 0.037 * uMean / max(max(uMean.r, max(uMean.g, uMean.b)), 0.02);
	lift *= 1.0 + 1.07 * uLook.z;
	col = col * mix(0.56, 0.73, vivid) * (1.0 + 0.47 * uLook.x + 0.84 * uLook.y) + lift * (1.0 - smoothstep(0.0, 0.75, lit));
	// Bright covers must not swallow the white text
	float top = max(col.r, max(col.g, col.b));
	float knee = mix(0.50, 0.66, vivid);
	float room = mix(0.16, 0.19, vivid);
	float over = max(0.0, top - knee) / room;
	col *= (min(top, knee) + room * over / (1.0 + over)) / max(top, 0.001);
	// A beat is a veil of light, uneven over the screen and stronger at the top
	vec2 da = q - vec2(0.58 * uSize.x / side, tall * 0.27);
	float beat = uLight * (mix(1.0, 0.45, q.y / tall) + 0.75 * exp(-dot(da, da) * 3.0));
	col = col * (1.0 + 0.05 * beat) + 0.018 * beat * (0.5 + 0.5 * uMean / max(max(uMean.r, max(uMean.g, uMean.b)), 0.02));
	// Those same covers need less shade at the foot
	float foot = mix(0.52, 0.40, vivid) * (1.0 - 0.32 * uLook.x) * (1.0 - 0.81 * uLook.y);
	col *= 1.0 - foot * smoothstep(0.42, 1.05, q.y / tall);
	// The user's own saturation, 1 leaves everything as it is
	col = mix(vec3(dot(col, luma)), col, uSaturation);
	col += (fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
	return vec4(clamp(col, 0.0, 1.0), 1.0);
}

void main() {
	gl_FragColor = shade(vec2(v_uv.x, 1.0 - v_uv.y) * uSize);
}
`;

function step(from: number, to: number, value: number): number {
	const t = Math.max(0, Math.min(1, (value - from) / (to - from)));
	return t * t * (3 - 2 * t);
}

function mix(a: number, b: number, t: number): number {
	return a + (b - a) * t;
}

/** How bright and how blurred the background is for a cover. */
export interface CoverLook {
	/** The cover's average colour, 0 to 1. */
	mean: [number, number, number];
	/** 1 for bright covers, which stay much brighter than the rest, but never white. */
	light: number;
	/** 1 for covers of a single colour that are not bright. That colour keeps its light instead of getting deeper. */
	one: number;
	/** 1 for nearly black covers, which are lifted to a dark grey. */
	dark: number;
	/**
	 * 1 for covers of many different colours. Blurred together those cancel out to grey, so every field keeps the hue
	 * that is left in it, and none may stand out like a lamp.
	 */
	many: number;
	/** How low the ceiling for the colour of such covers is. Below 1 for the most colourful ones. */
	ceiling: number;
	/** Factor for the blur. Light and dark parts of a cover would otherwise stay visible as patches. */
	blur: number;
}

const NO_LOOK: CoverLook = { mean: [0, 0, 0], light: 0, one: 0, dark: 0, many: 0, ceiling: 1, blur: 1 };

export function lookOf(rgba: Uint8Array): CoverLook {
	const n = Math.max(1, rgba.length / 4);
	const mean: [number, number, number] = [0, 0, 0];
	const hues = [0, 0, 0];
	let lumas = 0, lumaSquares = 0, chromas = 0, ranges = 0;
	for (let i = 0; i < rgba.length; i += 4) {
		const r = rgba[i] / 255, g = rgba[i + 1] / 255, b = rgba[i + 2] / 255;
		const luma = r * 0.299 + g * 0.587 + b * 0.114;
		mean[0] += r / n;
		mean[1] += g / n;
		mean[2] += b / n;
		hues[0] += r - luma;
		hues[1] += g - luma;
		hues[2] += b - luma;
		chromas += Math.hypot(r - luma, g - luma, b - luma);
		ranges += Math.max(r, g, b) - Math.min(r, g, b);
		lumas += luma;
		lumaSquares += luma * luma;
	}
	const luma = lumas / n;
	const contrast = Math.sqrt(Math.max(0, lumaSquares / n - luma * luma));
	const dark = 1 - step(0.06, 0.20, luma);
	// The share of the colour that gets lost when everything is mixed
	const lost = 1 - Math.hypot(hues[0], hues[1], hues[2]) / Math.max(1e-3 * n, chromas);
	const many = step(0.15, 0.45, lost) * step(0.03, 0.09, chromas / n);
	return {
		mean,
		light: step(0.50, 0.72, luma),
		one: (1 - step(0.08, 0.17, contrast)) * (1 - step(0.40, 0.58, luma)) * (1 - dark),
		dark,
		many,
		ceiling: Math.min(1, ((0.23 * n) / Math.max(1e-3 * n, ranges)) ** 2),
		blur: Math.max(1 + 0.35 * step(0.22, 0.36, contrast), 1 + 0.5 * many),
	};
}

/** On the way from one look to the next. */
function between(a: CoverLook, b: CoverLook, t: number): CoverLook {
	return {
		mean: [mix(a.mean[0], b.mean[0], t), mix(a.mean[1], b.mean[1], t), mix(a.mean[2], b.mean[2], t)],
		light: mix(a.light, b.light, t),
		one: mix(a.one, b.one, t),
		dark: mix(a.dark, b.dark, t),
		many: mix(a.many, b.many, t),
		ceiling: mix(a.ceiling, b.ceiling, t),
		blur: mix(a.blur, b.blur, t),
	};
}

export interface SceneParams {
	motion: MotionState;
	saturation: number;
	/** Pull together on a beat instead of swelling. */
	inward: boolean;
	dt: number;
}

interface Pass {
	program: WebGLProgram;
	at: (name: string) => WebGLUniformLocation | null;
}

interface Target {
	texture: WebGLTexture;
	buffer: WebGLFramebuffer;
}

/** Draws with the context and the full screen quad (attribute 0) of its owner. */
export class CoverScene {
	private readonly scene: Pass | null;
	private readonly blur: Pass | null;
	private readonly grade: Pass | null;
	private before: WebGLTexture | null = null;
	private now: WebGLTexture | null = null;
	private a: Target | null = null;
	private b: Target | null = null;
	private width = 0;
	private height = 0;
	private fade = 1;
	private look = NO_LOOK;
	private lookBefore = NO_LOOK;
	/** Texel type of the pictures in between. Half floats keep wide, dark gradients free of bands. */
	private readonly halfFloat: number | null;

	constructor(
		private readonly gl: WebGLRenderingContext,
		link: (fragment: string) => WebGLProgram | null,
	) {
		const pass = (fragment: string): Pass | null => {
			const program = link(fragment);
			if (!program) return null;
			const found = new Map<string, WebGLUniformLocation | null>();
			return {
				program,
				at: (name) => {
					if (!found.has(name)) found.set(name, gl.getUniformLocation(program, name));
					return found.get(name) ?? null;
				},
			};
		};
		this.scene = pass(SCENE_SHADER);
		this.blur = pass(BLUR_SHADER);
		this.grade = pass(GRADE_SHADER);
		const half = gl.getExtension("OES_texture_half_float");
		const usable = half && gl.getExtension("OES_texture_half_float_linear") && gl.getExtension("EXT_color_buffer_half_float");
		this.halfFloat = usable ? half.HALF_FLOAT_OES : null;
	}

	get isReady(): boolean {
		return !!(this.scene && this.blur && this.grade && this.now);
	}

	/** 0 to 1, how far the change to the latest cover is. */
	get transition(): number {
		return this.fade;
	}

	/** RGBA, COVER_SIZE squared, first row on top. */
	setCover(pixels: Uint8Array): void {
		const { gl } = this;
		const texture = gl.createTexture();
		if (!texture) return;
		gl.bindTexture(gl.TEXTURE_2D, texture);
		this.smoothEdges();
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, COVER_SIZE, COVER_SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);

		if (this.before) gl.deleteTexture(this.before);
		this.before = this.now;
		this.now = texture;
		this.lookBefore = this.look;
		this.look = lookOf(pixels);
		this.fade = this.before ? 0 : 1;
	}

	render(displayWidth: number, displayHeight: number, params: SceneParams): boolean {
		const { gl, scene, blur, grade } = this;
		const { motion } = params;
		if (!scene || !blur || !grade || !this.now) return false;

		const short = Math.min(displayWidth, displayHeight);
		const w = Math.max(1, Math.round((displayWidth / short) * SCENE_SIDE));
		const h = Math.max(1, Math.round((displayHeight / short) * SCENE_SIDE));
		if (!this.resize(w, h) || !this.a || !this.b) return false;

		this.fade = Math.min(1, this.fade + params.dt / FADE_SEC);
		const fade = this.fade * this.fade * (3 - 2 * this.fade);
		const look = between(this.lookBefore, this.look, fade);
		const wide = w > h;

		gl.useProgram(scene.program);
		this.bind(0, this.before ?? this.now, scene.at("before"));
		this.bind(1, this.now, scene.at("now"));
		gl.uniform1f(scene.at("uFade"), fade);
		gl.uniform1f(scene.at("uWide"), wide ? 1 : 0);
		gl.uniform2f(scene.at("uSize"), wide ? h : w, wide ? w : h);
		gl.uniform1f(scene.at("uFlow"), motion.flow);
		gl.uniform1f(scene.at("uLow"), motion.low);
		gl.uniform1f(scene.at("uVoice"), motion.voice);
		gl.uniform1f(scene.at("uEnergy"), motion.energy);
		gl.uniform1f(scene.at("uSway"), motion.sway);
		gl.uniform1f(scene.at("uBeat"), motion.light);
		gl.uniform1f(scene.at("uSwell"), params.inward ? -1 : 1);
		this.draw(this.a.buffer, w, h);

		const spread = SCENE_SIDE * BLUR * look.blur;
		gl.useProgram(blur.program);
		this.bind(0, this.a.texture, blur.at("content"));
		gl.uniform2f(blur.at("uSpread"), spread / w, 0);
		this.draw(this.b.buffer, w, h);
		this.bind(0, this.b.texture, blur.at("content"));
		gl.uniform2f(blur.at("uSpread"), 0, spread / h);
		this.draw(this.a.buffer, w, h);

		gl.useProgram(grade.program);
		this.bind(0, this.a.texture, grade.at("content"));
		gl.uniform2f(grade.at("uSize"), gl.drawingBufferWidth, gl.drawingBufferHeight);
		gl.uniform3f(grade.at("uMean"), look.mean[0], look.mean[1], look.mean[2]);
		gl.uniform3f(grade.at("uLook"), look.light, look.one, look.dark);
		gl.uniform2f(grade.at("uMany"), look.many, look.ceiling);
		gl.uniform1f(grade.at("uLight"), motion.light);
		gl.uniform1f(grade.at("uSaturation"), params.saturation);
		this.draw(null, gl.drawingBufferWidth, gl.drawingBufferHeight);
		gl.bindTexture(gl.TEXTURE_2D, null);
		return true;
	}

	destroy(): void {
		const { gl } = this;
		for (const pass of [this.scene, this.blur, this.grade]) if (pass) gl.deleteProgram(pass.program);
		for (const texture of [this.before, this.now]) if (texture) gl.deleteTexture(texture);
		this.before = this.now = null;
		this.freeTargets();
	}

	private bind(unit: number, texture: WebGLTexture, at: WebGLUniformLocation | null): void {
		const { gl } = this;
		gl.activeTexture(gl.TEXTURE0 + unit);
		gl.bindTexture(gl.TEXTURE_2D, texture);
		gl.uniform1i(at, unit);
	}

	private draw(buffer: WebGLFramebuffer | null, width: number, height: number): void {
		const { gl } = this;
		gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
		gl.viewport(0, 0, width, height);
		gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
	}

	private smoothEdges(): void {
		const { gl } = this;
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
	}

	private resize(width: number, height: number): boolean {
		if (this.a && this.b && width === this.width && height === this.height) return true;
		this.freeTargets();
		this.width = width;
		this.height = height;
		this.a = this.target(width, height);
		this.b = this.target(width, height);
		return !!(this.a && this.b);
	}

	private target(width: number, height: number): Target | null {
		const { gl } = this;
		for (const type of this.halfFloat ? [this.halfFloat, gl.UNSIGNED_BYTE] : [gl.UNSIGNED_BYTE]) {
			const texture = gl.createTexture();
			const buffer = gl.createFramebuffer();
			if (texture && buffer) {
				gl.bindTexture(gl.TEXTURE_2D, texture);
				this.smoothEdges();
				gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, type, null);
				gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
				gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
				const isComplete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
				gl.bindFramebuffer(gl.FRAMEBUFFER, null);
				if (isComplete) return { texture, buffer };
			}
			gl.deleteTexture(texture);
			gl.deleteFramebuffer(buffer);
		}
		return null;
	}

	private freeTargets(): void {
		for (const target of [this.a, this.b]) {
			if (!target) continue;
			this.gl.deleteTexture(target.texture);
			this.gl.deleteFramebuffer(target.buffer);
		}
		this.a = this.b = null;
	}
}
