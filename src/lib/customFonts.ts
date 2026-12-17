import {
	type CustomFont,
	getCustomFonts,
	hasFont,
	isValidFont,
	parseFontFamilyFromImport,
	readCustomFonts,
	registeredFontFaceName,
	updateCustomFonts,
} from "./customFontStore";

export {
	type CustomFont,
	FontSettingsError,
	getCustomFonts,
	parseFontFamilyFromImport,
} from "./customFontStore";

export class DuplicateFontError extends Error {
	constructor(fontName: string) {
		super(`Font "${fontName}" has already been added`);
		this.name = "DuplicateFontError";
	}
}

type FontLoad = {
	link: HTMLLinkElement;
	promise: Promise<void>;
	cancel: () => void;
};
const loads = new Map<string, FontLoad>();

const listeners = new Set<(family: string) => void>();
export function onCustomFontChanged(family: string, listener: () => void) {
	const key = family.toLowerCase();
	const onChange = (changed: string) => {
		if (changed.toLowerCase() === key) listener();
	};
	listeners.add(onChange);
	return () => {
		listeners.delete(onChange);
	};
}

function discard(id: string) {
	const task = loads.get(id);
	if (!task) return;
	loads.delete(id);
	task.link.remove();
	task.cancel();
}

export function removeCustomFont(fontId: string): CustomFont[] {
	let removed: string | undefined;
	const fonts = updateCustomFonts((current) => {
		removed = current.find((item) => item.id === fontId)?.fontFamily;
		return current.filter((item) => item.id !== fontId);
	});
	discard(fontId);
	if (removed) for (const listener of listeners) listener(removed);
	return fonts;
}

export async function addCustomFont(font: CustomFont, signal?: AbortSignal): Promise<CustomFont[]> {
	if (!isValidFont(font)) throw new Error("Invalid Google Font");
	const ensureUnique = (fonts: CustomFont[]) => {
		if (hasFont(fonts, font)) throw new DuplicateFontError(font.name);
	};
	signal?.throwIfAborted();
	ensureUnique(readCustomFonts());
	await loadFont(font, signal);
	try {
		signal?.throwIfAborted();
		const fonts = updateCustomFonts((current) => {
			ensureUnique(current);
			return [...current, font];
		});
		for (const listener of listeners) listener(font.fontFamily);
		return fonts;
	} catch (error) {
		discard(font.id);
		throw error;
	}
}

// A rejected FontFace stays rejected. Recreate only its CSS rules, so
// already-decoded ranges remain available to other previews and exports.
function retryFailedRanges(link: HTMLLinkElement, failed: FontFace[]) {
	const sheet = link.sheet;
	if (!sheet) throw new Error("Font stylesheet unavailable");
	const key = (range: string, weight: string, style: string) =>
		[
			(range || "U+0-10FFFF").replace(/\s+/g, "").toLowerCase(),
			(weight || "normal").replace(/^normal$/, "400").replace(/^bold$/, "700"),
			style || "normal",
		].join("/");
	const retry = new Set(failed.map((face) => key(face.unicodeRange, face.weight, face.style)));
	for (const [index, rule] of Array.from(sheet.cssRules).entries()) {
		if (!(rule instanceof CSSFontFaceRule)) continue;
		const style = rule.style;
		if (
			!retry.has(
				key(style.getPropertyValue("unicode-range"), style.fontWeight, style.fontStyle),
			)
		)
			continue;
		sheet.insertRule(rule.cssText, index + 1);
		sheet.deleteRule(index);
	}
}

export function loadFont(font: CustomFont, signal?: AbortSignal): Promise<void> {
	if (!isValidFont(font)) return Promise.reject(new Error("Invalid Google Font"));
	if (signal?.aborted) return Promise.reject(signal.reason);
	const family = registeredFontFaceName(font);
	const matches = (name: string) =>
		name.replace(/^["']|["']$/g, "").toLowerCase() === family.toLowerCase();
	const existing = loads.get(font.id);
	if (existing && existing.link.href === new URL(font.importUrl).href) {
		const failed = Array.from(document.fonts).filter(
			(face) => matches(face.family) && face.status === "error",
		);
		if (failed.length) {
			try {
				retryFailedRanges(existing.link, failed);
			} catch (error) {
				return Promise.reject(error);
			}
		}
		return existing.promise;
	}
	if (existing) discard(font.id);
	const link = document.createElement("link");
	if (family !== font.fontFamily) link.media = "not all";
	link.rel = "stylesheet";
	link.href = font.importUrl;
	link.referrerPolicy = "no-referrer";
	link.crossOrigin = "anonymous";
	const before = new Set(document.fonts);
	let cancel!: () => void;
	let cleanup: () => void = () => undefined;
	const promise = new Promise<void>((resolve, reject) => {
		cancel = () => reject(new DOMException("Font load cancelled", "AbortError"));
		link.onerror = () => reject(new Error("Font stylesheet unavailable"));
		link.onload = () => {
			if (family !== font.fontFamily) {
				// The link stays inactive until every colliding CSS face has its
				// own name. Google Fonts enables anonymous cross-origin CSSOM.
				try {
					let registered = false;
					for (const rule of Array.from(link.sheet?.cssRules ?? [])) {
						if (!(rule instanceof CSSFontFaceRule)) continue;
						if (
							rule.style.fontFamily.replace(/^["']|["']$/g, "").toLowerCase() !==
							font.fontFamily.toLowerCase()
						)
							throw new Error("Unexpected font family");
						rule.style.fontFamily = `"${family}"`;
						registered = true;
					}
					if (!registered) throw new Error("Missing font rules");
					link.media = "all";
				} catch (error) {
					reject(error);
					return;
				}
			}
			// Directly decode one newly registered face, including italic-only
			// and non-Latin ranges. A generic text probe could match a bundled
			// font instead, or return no faces for a valid emoji stylesheet.
			const face = Array.from(document.fonts)
				.reverse()
				.find((candidate) => !before.has(candidate) && matches(candidate.family));
			if (!face) {
				reject(new Error("Font file unavailable"));
				return;
			}
			face.load().then((decoded) => {
				if (decoded.status === "loaded") resolve();
				else reject(new Error("Font file unavailable"));
			}, reject);
		};
		const timer = setTimeout(() => reject(new Error("Font load timeout")), 12000);
		signal?.addEventListener("abort", cancel, { once: true });
		cleanup = () => {
			clearTimeout(timer);
			link.onerror = link.onload = null;
			signal?.removeEventListener("abort", cancel);
		};
		document.head.appendChild(link);
	})
		.finally(() => cleanup())
		.catch((error) => {
			if (loads.get(font.id)?.link === link) loads.delete(font.id);
			link.remove();
			throw error;
		});
	loads.set(font.id, { link, promise, cancel });
	return promise;
}

export async function loadAllCustomFonts(): Promise<void> {
	await Promise.allSettled(getCustomFonts({ migrate: true }).map((font) => loadFont(font)));
}

export function isValidGoogleFontsUrl(url: string): boolean {
	return parseFontFamilyFromImport(url) !== null;
}
