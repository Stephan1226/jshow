export interface CustomFont {
	id: string;
	name: string;
	fontFamily: string;
	importUrl: string;
}

const KEY = "jshow.customFonts.v1";
const STORAGE_KEY = "jshow_custom_fonts";
const LEGACY_KEY = "openscreen_custom_fonts";
const MAX_FONTS = 128;

export function isGoogleFontFamily(value: string) {
	return (
		value.length <= 128 &&
		value === value.trim() &&
		/^[\p{L}\p{N}][\p{L}\p{M}\p{N} -]*$/u.test(value)
	);
}

export function parseFontFamilyFromImport(importUrl: string): string | null {
	if (typeof importUrl !== "string" || importUrl.length > 2048) return null;
	try {
		const url = new URL(importUrl);
		if (
			url.origin !== "https://fonts.googleapis.com" ||
			url.protocol !== "https:" ||
			url.username ||
			url.password ||
			!/^\/css2?$/.test(url.pathname) ||
			url.hash
		)
			return null;
		const families = url.searchParams.getAll("family");
		if (families.length !== 1 || families[0].includes("|")) return null;
		// Accept one family with optional CSS1/CSS2 style or variable-axis selectors.
		const family = families[0].split(":")[0].trim().replace(/ +/g, " ");
		return isGoogleFontFamily(family) ? family : null;
	} catch {
		return null;
	}
}

// Do not let Google stylesheets replace bundled UI or caption fonts.
const bundled = new Set(["inter", "dm sans", "tiktok sans"]);
export function googleFontFaceName(name: string): string {
	return bundled.has(name.toLowerCase()) ? `jshow web ${name}` : name;
}

// A digit cannot begin an unquoted CSS identifier, even after a space.
// Keep stored family names stable and leave existing CSS font stacks alone.
export function annotationFontFamily(name: string): string {
	if (typeof name !== "string") return "sans-serif";
	if (bundled.has(name.toLowerCase())) return `"${googleFontFaceName(name)}", "${name}"`;
	return /(?:^| )-?[0-9]/.test(name) && /^[\p{L}\p{M}\p{N} -]+$/u.test(name) ? `"${name}"` : name;
}

export function isValidFont(value: unknown): value is CustomFont {
	if (!value || typeof value !== "object") return false;
	const font = value as Partial<CustomFont>;
	return (
		typeof font.id === "string" &&
		!!font.id &&
		font.id.length <= 256 &&
		typeof font.name === "string" &&
		!!font.name.trim() &&
		font.name.length <= 128 &&
		typeof font.fontFamily === "string" &&
		typeof font.importUrl === "string" &&
		parseFontFamilyFromImport(font.importUrl) === font.fontFamily
	);
}

type Snapshot = { fonts: CustomFont[]; expected?: { found: boolean; value: unknown } };
export class FontSettingsError extends Error {
	constructor() {
		super("Could not read or save custom fonts");
		this.name = "FontSettingsError";
	}
}

function readList(value: unknown): CustomFont[] {
	if (!Array.isArray(value) || value.length > MAX_FONTS) throw new FontSettingsError();
	const fonts: CustomFont[] = [];
	for (const entry of value) {
		if (!isValidFont(entry) || hasFont(fonts, entry)) continue;
		const { id, name, fontFamily, importUrl } = entry;
		fonts.push({ id, name, fontFamily, importUrl });
	}
	return fonts;
}

export function hasFont(fonts: CustomFont[], font: CustomFont) {
	return fonts.some(
		(existing) =>
			existing.id === font.id ||
			existing.fontFamily.toLowerCase() === font.fontFamily.toLowerCase(),
	);
}

// The local renderer uses a new loopback port on each launch. Only the
// Electron profile spans origins. Never fall back to a stale copy on a read error.
function readSnapshot(): Snapshot {
	try {
		const settings = window.electronAPI?.getAppSettingWithStatus?.(KEY);
		if (settings && !settings.success) throw new FontSettingsError();
		const expected = settings && { found: settings.found, value: settings.value };
		if (settings?.found) return { fonts: readList(settings.value), expected };
		const stored = localStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(LEGACY_KEY);
		return { fonts: stored === null ? [] : readList(JSON.parse(stored)), expected };
	} catch {
		throw new FontSettingsError();
	}
}

function writeSnapshot(fonts: CustomFont[], { expected }: Snapshot): boolean {
	if (fonts.length > MAX_FONTS) throw new FontSettingsError();
	try {
		if (expected) return window.electronAPI.setAppSetting(KEY, fonts, expected);
		localStorage.setItem(STORAGE_KEY, JSON.stringify(fonts));
		return true;
	} catch {
		throw new FontSettingsError();
	}
}

export function updateCustomFonts(change: (fonts: CustomFont[]) => CustomFont[]): CustomFont[] {
	// Re-read after downloads and retry concurrent edit conflicts without
	// overwriting another editor's newly saved fonts.
	for (let attempt = 0; attempt < 3; attempt++) {
		const snapshot = readSnapshot();
		const next = change(snapshot.fonts);
		if (writeSnapshot(next, snapshot)) return next;
	}
	throw new FontSettingsError();
}

export function readCustomFonts(): CustomFont[] {
	return readSnapshot().fonts;
}

export function getCustomFonts({ migrate = false }: { migrate?: boolean } = {}): CustomFont[] {
	try {
		const snapshot = readSnapshot();
		if (migrate && snapshot.expected && !snapshot.expected.found && snapshot.fonts.length) {
			if (!writeSnapshot(snapshot.fonts, snapshot)) return readSnapshot().fonts;
		}
		return snapshot.fonts;
	} catch {
		return [];
	}
}
