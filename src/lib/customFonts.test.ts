import { afterEach, describe, expect, it, vi } from "vitest";
import {
	type CustomFont,
	FontSettingsError,
	getCustomFonts,
	parseFontFamilyFromImport,
	updateCustomFonts,
} from "./customFontStore";

const ko: CustomFont = {
	id: "ko",
	name: "한글",
	fontFamily: "Noto Sans KR",
	importUrl: "https://fonts.googleapis.com/css2?family=Noto+Sans+KR:wght@400;700&display=swap",
};
const en: CustomFont = {
	id: "en",
	name: "Western",
	fontFamily: "Fjalla One",
	importUrl: "https://fonts.googleapis.com/css?family=Fjalla+One",
};

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.resetModules();
});

function store(initial: unknown = null) {
	const local = new Map<string, string>();
	let value = initial;
	const get = vi.fn(() => ({ success: true, found: value !== null, value }));
	const set = vi.fn((_key: string, next: unknown, previous: unknown) => {
		expect(previous).toEqual({ found: value !== null, value });
		value = next;
		return true;
	});
	vi.stubGlobal("localStorage", {
		getItem: (key: string) => local.get(key) ?? null,
		setItem: (k: string, v: string) => local.set(k, v),
	});
	vi.stubGlobal("window", { electronAPI: { getAppSettingWithStatus: get, setAppSetting: set } });
	return {
		local,
		get,
		set,
		replace: (v: unknown) => {
			value = v;
		},
		current: () => value,
	};
}

describe("Google Fonts settings", () => {
	it("extracts one family from Google Fonts only", () => {
		expect(parseFontFamilyFromImport(ko.importUrl)).toBe(ko.fontFamily);
		expect(parseFontFamilyFromImport(en.importUrl)).toBe(en.fontFamily);
		for (const url of [
			"http://fonts.googleapis.com/css2?family=One",
			"https://fonts.googleapis.com.example.org/css2?family=One",
			"https://fonts.googleapis.com:8443/css2?family=One",
			"https://user@fonts.googleapis.com/css2?family=One",
			"https://fonts.googleapis.com/foo?family=One",
			en.importUrl + "&family=Two",
			en.importUrl + "|Two",
			en.importUrl + "%22%29",
			en.importUrl + "%27",
			en.importUrl + ",serif",
			en.importUrl + "#other",
			en.importUrl + "a".repeat(2048),
		])
			expect(parseFontFamilyFromImport(url)).toBeNull();
	});
	it.each([
		"openscreen_custom_fonts",
		"jshow_custom_fonts",
	])("migrates safe, unique entries from %s", (key) => {
		const { local, set, current } = store();
		local.set(
			key,
			JSON.stringify([
				null,
				{},
				ko,
				{ ...ko, id: "other" },
				{ ...en, importUrl: "https://example.org/css?family=Fjalla+One" },
				{ ...en, fontFamily: "Wrong" },
				en,
			]),
		);
		expect(getCustomFonts({ migrate: true })).toEqual([ko, en]);
		expect(current()).toEqual([ko, en]);
		expect(getCustomFonts()).toEqual([ko, en]);
		expect(set).toHaveBeenCalledTimes(1);
	});
	it("keeps authoritative empty lists and fails closed on unreadable settings", () => {
		const { local, replace, get, set } = store([]);
		local.set("jshow_custom_fonts", JSON.stringify([en]));
		expect(getCustomFonts()).toEqual([]);
		replace("corrupt");
		expect(() => updateCustomFonts(() => [ko])).toThrow(FontSettingsError);
		get.mockReturnValue({ success: false, found: false, value: null });
		expect(getCustomFonts()).toEqual([]);
		expect(() => updateCustomFonts(() => [ko])).toThrow(FontSettingsError);
		expect(set).not.toHaveBeenCalled();
	});
	it("merges with concurrent changes and surfaces persistent write failures", () => {
		const { set, replace, current } = store();
		set.mockImplementationOnce(() => {
			replace([en]);
			return false;
		});
		expect(updateCustomFonts((fonts) => [...fonts, ko])).toEqual([en, ko]);
		expect(current()).toEqual([en, ko]);
		set.mockReturnValue(false);
		expect(() => updateCustomFonts(() => [])).toThrow(FontSettingsError);
		expect(current()).toEqual([en, ko]);
	});
	it("supports a browser-only editor", () => {
		store();
		vi.stubGlobal("window", {});
		updateCustomFonts(() => [ko]);
		expect(getCustomFonts()).toEqual([ko]);
	});
});

async function harness() {
	const saved = store();
	const links: HTMLLinkElement[] = [];
	const faces = new Set();
	const load = vi.fn(async () => ({ status: "loaded" }));
	vi.stubGlobal("document", {
		fonts: Object.assign(faces, { check: () => true }),
		head: { appendChild: (link: HTMLLinkElement) => links.push(link) },
		createElement: () => ({ remove: vi.fn() }),
	});
	const cssReady = (index = 0, family: string | null = ko.fontFamily) => {
		if (family) faces.add({ family, load });
		links[index].onload?.(new Event("load"));
	};
	return { ...saved, links, load, cssReady, ...(await import("./customFonts")) };
}

describe("Google Fonts loading", () => {
	it("only refreshes active subscribers of the changed family", async () => {
		const { addCustomFont, removeCustomFont, onCustomFontChanged, cssReady } = await harness();
		const active = vi.fn();
		const unsubscribe = onCustomFontChanged("NOTO sans KR", active);
		const other = addCustomFont(en);
		cssReady(0, en.fontFamily);
		await other;
		removeCustomFont(en.id);
		expect(active).not.toHaveBeenCalled();
		const first = addCustomFont(ko);
		cssReady(1);
		await first;
		expect(active).toHaveBeenCalledTimes(1);
		removeCustomFont(ko.id);
		removeCustomFont(ko.id);
		expect(active).toHaveBeenCalledTimes(2);
		unsubscribe();
		const next = addCustomFont(ko);
		cssReady(2);
		await next;
		expect(active).toHaveBeenCalledTimes(2);
	});
	it("does not save missing or unrelated faces, and can retry", async () => {
		const { load, cssReady, addCustomFont, links, current } = await harness();
		for (const family of [null, "Other", ko.fontFamily]) {
			if (family === ko.fontFamily) load.mockResolvedValueOnce({ status: "error" });
			const task = addCustomFont(ko);
			cssReady(links.length - 1, family);
			await expect(task).rejects.toThrow();
			expect(links.at(-1)?.remove).toHaveBeenCalled();
			expect(current()).toBeNull();
		}
		const retry = addCustomFont(ko);
		cssReady(links.length - 1);
		await expect(retry).resolves.toEqual([ko]);
		expect(current()).toEqual([ko]);
	});
	it("shares startup loads, waits for decoding and unloads removed styles", async () => {
		const { addCustomFont, loadFont, load, cssReady, links, removeCustomFont, current } =
			await harness();
		const task = addCustomFont(ko);
		const pending = loadFont(ko);
		expect(loadFont(ko)).toBe(pending);
		expect(links).toHaveLength(1);
		expect(load).not.toHaveBeenCalled();
		cssReady();
		expect(current()).toBeNull();
		await task;
		expect(links[0]).toMatchObject({
			rel: "stylesheet",
			referrerPolicy: "no-referrer",
			crossOrigin: "anonymous",
			href: ko.importUrl,
		});
		await expect(addCustomFont({ ...ko, id: "dup" })).rejects.toMatchObject({
			name: "DuplicateFontError",
		});
		expect(removeCustomFont(ko.id)).toEqual([]);
		expect(links[0].remove).toHaveBeenCalled();
	});
	it("never leaves a failed write or cancelled attempt installed", async () => {
		const { addCustomFont, links, current, set, cssReady } = await harness();
		const controller = new AbortController();
		const cancelled = addCustomFont(ko, controller.signal);
		controller.abort();
		await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
		expect(links[0].remove).toHaveBeenCalled();
		set.mockReturnValue(false);
		const retry = addCustomFont(ko);
		cssReady(1);
		await expect(retry).rejects.toMatchObject({ name: "FontSettingsError" });
		expect(links[1].remove).toHaveBeenCalled();
		expect(current()).toBeNull();
	});
	it("removes timed-out styles before retry", async () => {
		const { addCustomFont, links, cssReady } = await harness();
		vi.useFakeTimers();
		const timeout = expect(addCustomFont(ko)).rejects.toThrow(/timeout/);
		await vi.advanceTimersByTimeAsync(12001);
		await timeout;
		expect(links[0].remove).toHaveBeenCalled();
		const retry = addCustomFont(ko);
		cssReady(1);
		await expect(retry).resolves.toEqual([ko]);
	});
});
