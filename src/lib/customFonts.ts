import {
	type CustomFont,
	getCustomFonts,
	googleFontFaceName,
	hasFont,
	isValidFont,
	parseFontFamilyFromImport,
	readCustomFonts,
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

const listeners = new Set<() => void>();
export function onCustomFontsChanged(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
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
	const fonts = updateCustomFonts((current) => current.filter((item) => item.id !== fontId));
	discard(fontId);
	for (const listener of listeners) listener();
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
		for (const listener of listeners) listener();
		return fonts;
	} catch (error) {
		discard(font.id);
		throw error;
	}
}

export function loadFont(font: CustomFont, signal?: AbortSignal): Promise<void> {
	if (!isValidFont(font)) return Promise.reject(new Error("Invalid Google Font"));
	if (signal?.aborted) return Promise.reject(signal.reason);
	const family = googleFontFaceName(font.fontFamily);
	const matches = (name: string) =>
		name.replace(/^["']|["']$/g, "").toLowerCase() === family.toLowerCase();
	const existing = loads.get(font.id);
	if (existing) {
		// A stylesheet can pass its first probe but later fail a Korean
		// subset. FontFace.load() cannot retry an already rejected face.
		const failed = Array.from(document.fonts).some(
			(face) => matches(face.family) && face.status === "error",
		);
		if (!failed && existing.link.href === new URL(font.importUrl).href) return existing.promise;
		discard(font.id);
	}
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
