import { beforeEach, expect, it, vi } from "vitest";

const raster = vi.hoisted(() => ({
	createCursorPackAsset: vi.fn(),
	createCursorStyleAsset: vi.fn(),
	createInvertedCursorAsset: vi.fn(),
	createPixelGloveAsset: vi.fn(),
	createRasterizedCursorAsset: vi.fn(),
}));
vi.mock("./cursorAssetRasterization", () => raster);
vi.mock("./cursorRenderConfig", () => ({
	BUILTIN_CURSOR_PACK_SOURCES: {},
	SUPPORTED_CURSOR_KEYS: ["arrow", "pointer"],
	isStatefulCursorStyle: (style: string) => !["figma", "dot", "bold-outline"].includes(style),
	resolveCursorPackVariant: () => "default",
}));
vi.mock("./uploadedCursorAssets", () => ({
	cursorSetAssets: Object.fromEntries(
		["macos", "tahoe", "windows11", "bee", "catppuccin-pink", "breezex", "pixel-hand"].map(
			(style) => [
				style,
				{ arrow: { url: `${style}-arrow` }, pointer: { url: `${style}-pointer` } },
			],
		),
	),
}));

beforeEach(() => {
	vi.resetModules();
	for (const create of Object.values(raster))
		create.mockReset().mockResolvedValue({ texture: {} });
});

it.each([
	"dot",
	"figma",
] as const)("uses the arrow when the %s cursor asset fails", async (style) => {
	const registry = await import("./cursorAssetRegistry");
	raster.createCursorStyleAsset.mockImplementation(async (name) => {
		if (name === style) throw new Error("style did not load");
		return { texture: {} };
	});
	await expect(registry.preloadCursorAssets()).resolves.toBeUndefined();
	expect(registry.getCursorStyleAsset(style)).toBe(registry.getCursorAsset("arrow"));
});

it("uses another arrow when the Tahoe arrow fails", async () => {
	const registry = await import("./cursorAssetRegistry");
	const arrow = { texture: {} };
	raster.createRasterizedCursorAsset.mockImplementation(async (url) => {
		if (url === "tahoe-arrow") throw new Error("Tahoe did not load");
		return arrow;
	});
	await expect(registry.preloadCursorAssets()).resolves.toBeUndefined();
	expect(registry.getCursorAsset("arrow")).toBe(arrow);
});

it("keeps the fallback arrow when its inverted version fails", async () => {
	const registry = await import("./cursorAssetRegistry");
	raster.createInvertedCursorAsset.mockRejectedValueOnce(
		new Error("inverted cursor did not load"),
	);
	await expect(registry.preloadCursorAssets()).resolves.toBeUndefined();
	expect(registry.getStatefulCursorAsset("tahoe-inverted", "arrow")).toBe(
		registry.getCursorAsset("arrow"),
	);
});

it("retries cursor initialization when no fallback arrow loaded", async () => {
	const registry = await import("./cursorAssetRegistry");
	raster.createRasterizedCursorAsset.mockRejectedValue(new Error("cursor did not load"));
	raster.createPixelGloveAsset.mockRejectedValue(new Error("glove did not load"));
	const attempts = await Promise.allSettled([
		registry.preloadCursorAssets(),
		registry.preloadCursorAssets(),
	]);
	const failure = new Error("Failed to initialize the fallback arrow cursor asset");
	expect(attempts).toEqual([
		{ status: "rejected", reason: failure },
		{ status: "rejected", reason: failure },
	]);
	expect(registry.cursorAssetsPromise).toBeNull();
	raster.createRasterizedCursorAsset.mockResolvedValue({ texture: {} });
	await expect(registry.preloadCursorAssets()).resolves.toBeUndefined();
	expect(registry.getCursorAsset("arrow")).toBeDefined();
	expect(registry.getCursorStyleAsset("dot")).toBeDefined();
});

it("remembers which cursor styles had an image fail to load", async () => {
	const registry = await import("./cursorAssetRegistry");
	raster.createRasterizedCursorAsset.mockImplementation(async (url) => {
		if (url === "macos-arrow") throw new Error("macOS did not load");
		return { texture: {} };
	});
	raster.createCursorStyleAsset.mockImplementation(async (name) => {
		if (name === "dot") throw new Error("dot did not load");
		return { texture: {} };
	});
	await registry.preloadCursorAssets();
	expect(registry.hasCursorStyleLoadFailure("macos")).toBe(true);
	expect(registry.hasCursorStyleLoadFailure("dot")).toBe(true);
	expect(registry.hasCursorStyleLoadFailure("tahoe")).toBe(false);
	expect(registry.hasCursorStyleLoadFailure("figma")).toBe(false);
});

it("marks inverted Tahoe as affected when Tahoe itself fails", async () => {
	const registry = await import("./cursorAssetRegistry");
	raster.createRasterizedCursorAsset.mockImplementation(async (url) => {
		if (url === "tahoe-arrow") throw new Error("Tahoe did not load");
		return { texture: {} };
	});
	await registry.preloadCursorAssets();
	expect(registry.hasCursorStyleLoadFailure("tahoe")).toBe(true);
	expect(registry.hasCursorStyleLoadFailure("tahoe-inverted")).toBe(true);
});

it("forgets earlier cursor failures when initialization is retried", async () => {
	const registry = await import("./cursorAssetRegistry");
	raster.createRasterizedCursorAsset.mockRejectedValue(new Error("cursor did not load"));
	raster.createPixelGloveAsset.mockRejectedValue(new Error("glove did not load"));
	await expect(registry.preloadCursorAssets()).rejects.toThrow();
	expect(registry.hasCursorStyleLoadFailure("tahoe")).toBe(true);
	raster.createRasterizedCursorAsset.mockResolvedValue({ texture: {} });
	raster.createPixelGloveAsset.mockResolvedValue({ texture: {} });
	await registry.preloadCursorAssets();
	expect(registry.hasCursorStyleLoadFailure("tahoe")).toBe(false);
});

it("repairs only the missing image of the exported set and keeps the preview textures", async () => {
	const registry = await import("./cursorAssetRegistry");
	let fail = true;
	raster.createRasterizedCursorAsset.mockImplementation(async (url) => {
		if (fail && (url === "tahoe-arrow" || url === "macos-arrow"))
			throw new DOMException("busy", "TimeoutError");
		return { texture: {}, url };
	});
	await registry.preloadCursorAssets();
	const hand = registry.getStatefulCursorAsset("tahoe", "pointer");
	const initial = registry.getCursorAsset("arrow");
	expect(registry.hasCursorStyleLoadFailure("tahoe")).toBe(true);
	fail = false;
	raster.createRasterizedCursorAsset.mockClear();
	await registry.preloadCursorAssets();
	await registry.preloadCursorAssets({ forExport: "windows11" });
	expect(raster.createRasterizedCursorAsset).not.toHaveBeenCalled();
	await Promise.all([
		registry.preloadCursorAssets({ forExport: "tahoe" }),
		registry.preloadCursorAssets({ forExport: "tahoe" }),
	]);
	expect(raster.createRasterizedCursorAsset).toHaveBeenCalledOnce();
	expect(registry.hasCursorStyleLoadFailure("tahoe")).toBe(false);
	expect(registry.hasCursorStyleLoadFailure("macos")).toBe(true);
	expect(registry.getCursorAsset("arrow")).not.toBe(initial);
	expect(registry.getCursorAsset("arrow")).toMatchObject({ url: "tahoe-arrow" });
	expect(registry.loadedCursorAssets.arrow).toBe(registry.getCursorAsset("arrow"));
	expect(registry.getStatefulCursorAsset("tahoe", "pointer")).toBe(hand);
});

it("repairs an inverted cursor using the original image, without repeating the base retry", async () => {
	const registry = await import("./cursorAssetRegistry");
	let attempts = 0;
	raster.createRasterizedCursorAsset.mockImplementation(async (url) => {
		if (url === "tahoe-pointer" && attempts++ === 0) throw new Error("first image missing");
		return { texture: {}, url };
	});
	raster.createInvertedCursorAsset.mockImplementation(async (source) => ({
		texture: {},
		source,
	}));
	await registry.preloadCursorAssets();
	expect(registry.hasCursorStyleLoadFailure("tahoe-inverted")).toBe(true);
	const arrow = registry.getStatefulCursorAsset("tahoe-inverted", "arrow");
	await Promise.all([
		registry.preloadCursorAssets({ forExport: "tahoe-inverted" }),
		registry.preloadCursorAssets({ forExport: "tahoe" }),
	]);
	expect(attempts).toBe(2);
	expect(registry.hasCursorStyleLoadFailure("tahoe-inverted")).toBe(false);
	expect(registry.getStatefulCursorAsset("tahoe-inverted", "arrow")).toBe(arrow);
	expect(registry.getStatefulCursorAsset("tahoe-inverted", "pointer")).toMatchObject({
		source: { url: "tahoe-pointer" },
	});
});

it("retains warnings and the fallback arrow after a permanent failure", async () => {
	const registry = await import("./cursorAssetRegistry");
	let attempts = 0;
	raster.createRasterizedCursorAsset.mockImplementation(async (url) => {
		if (url === "tahoe-arrow") {
			attempts++;
			throw new Error("permanent");
		}
		return { texture: {}, url };
	});
	await registry.preloadCursorAssets();
	const fallback = registry.getCursorAsset("arrow");
	await registry.preloadCursorAssets({ forExport: "tahoe-inverted" });
	await registry.preloadCursorAssets({ forExport: "tahoe" });
	await registry.preloadCursorAssets({ forExport: "tahoe-inverted" });
	expect(attempts).toBe(2);
	expect(registry.hasCursorStyleLoadFailure("tahoe")).toBe(true);
	expect(registry.hasCursorStyleLoadFailure("tahoe-inverted")).toBe(true);
	expect(registry.getCursorAsset("arrow")).toBe(fallback);
});
