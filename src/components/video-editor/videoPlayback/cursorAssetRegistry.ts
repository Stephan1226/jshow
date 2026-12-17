import type { CursorStyle } from "../types";
import {
	createCursorPackAsset,
	createCursorStyleAsset,
	createInvertedCursorAsset,
	createPixelGloveAsset,
	createRasterizedCursorAsset,
} from "./cursorAssetRasterization";
import {
	BUILTIN_CURSOR_PACK_SOURCES,
	CursorAssetKey,
	CursorPackSource,
	CursorPackStyle,
	isStatefulCursorStyle,
	LoadedCursorAsset,
	LoadedCursorPackAssets,
	resolveCursorPackVariant,
	SingleCursorStyle,
	StatefulCursorStyle,
	SUPPORTED_CURSOR_KEYS,
} from "./cursorRenderConfig";
import { cursorSetAssets } from "./uploadedCursorAssets";

export let cursorAssetsPromise: Promise<void> | null = null;

export let cursorPackAssetsPromise: Promise<void> | null = null;

export let loadedCursorPackSourcesSignature = "";

export let loadedCursorAssets: Partial<Record<CursorAssetKey, LoadedCursorAsset>> = {};

export let loadedCursorSetAssets: Partial<
	Record<StatefulCursorStyle, Partial<Record<CursorAssetKey, LoadedCursorAsset>>>
> = {};

export let loadedCursorStyleAssets: Partial<Record<SingleCursorStyle, LoadedCursorAsset>> = {};

export let loadedCursorPackAssets: Partial<Record<string, LoadedCursorPackAssets>> = {};

export const warnedMissingCursorPackStyles = new Set<string>();

// Styles with at least one image that failed or timed out, so drawing them may use a stand-in.
const failedCursorSetStyles = new Set<string>();
const failedCursorPackStyles = new Set<string>();

/** Whether drawing this style may show a substitute because one of its images didn't load. */
export function hasCursorStyleLoadFailure(style: string): boolean {
	return failedCursorSetStyles.has(style) || failedCursorPackStyles.has(style);
}

export function getCursorPackSources(): Record<string, CursorPackSource> {
	return { ...BUILTIN_CURSOR_PACK_SOURCES };
}

export function buildCursorPackSourcesSignature(sources: Record<string, CursorPackSource>): string {
	return Object.entries(sources)
		.sort(([left], [right]) => left.localeCompare(right))
		.map(
			([style, source]) =>
				`${style}:${source.defaultUrl}:${source.pointerUrl}:${source.defaultAnchor.x}:${source.defaultAnchor.y}:${source.pointerAnchor.x}:${source.pointerAnchor.y}`,
		)
		.join("|");
}

export function getCursorAsset(key: CursorAssetKey): LoadedCursorAsset {
	return getStatefulCursorAsset("tahoe", key);
}

export function getAvailableCursorKeys(): CursorAssetKey[] {
	// Keep a sprite slot for keys that may still recover after preview startup.
	return SUPPORTED_CURSOR_KEYS.filter(
		(key) => cursorSetAssets.tahoe[key] || cursorSetAssets.windows11[key],
	);
}

export function getCursorStyleAsset(style: SingleCursorStyle) {
	return loadedCursorStyleAssets[style] ?? getCursorAsset("arrow");
}

export function getCursorPackStyleAsset(style: CursorPackStyle, key: CursorAssetKey) {
	const styleAssets = loadedCursorPackAssets[style];
	if (!styleAssets) {
		if (!warnedMissingCursorPackStyles.has(style)) {
			warnedMissingCursorPackStyles.add(style);
			console.warn(
				`[CursorRenderer] Missing cursor pack assets for ${style}; falling back to Tahoe cursors.`,
			);
		}
		return getStatefulCursorAsset("tahoe", key);
	}

	const variant = resolveCursorPackVariant(key);
	return styleAssets[variant] ?? styleAssets.default;
}

export function getStatefulCursorAsset(style: StatefulCursorStyle, key: CursorAssetKey) {
	const assetMap = loadedCursorSetAssets[style] ?? loadedCursorAssets;
	const asset =
		assetMap[key] ??
		(key === "move" ? assetMap["open-hand"] : undefined) ??
		assetMap.arrow ??
		loadedCursorAssets.arrow;
	if (!asset) {
		throw new Error(`Missing ${style} cursor asset for ${key}`);
	}

	return asset;
}

export async function ensureCursorPackAssetsLoaded() {
	const sources = getCursorPackSources();
	const signature = buildCursorPackSourcesSignature(sources);

	if (!cursorPackAssetsPromise || loadedCursorPackSourcesSignature !== signature) {
		loadedCursorPackSourcesSignature = signature;
		warnedMissingCursorPackStyles.clear();
		failedCursorPackStyles.clear();
		cursorPackAssetsPromise = (async () => {
			const cursorPackEntries = await Promise.all(
				Object.entries(sources).map(async ([style, source]) => {
					try {
						const [defaultAsset, pointerAsset] = await Promise.all([
							createCursorPackAsset(source.defaultUrl, source.defaultAnchor),
							createCursorPackAsset(source.pointerUrl, source.pointerAnchor),
						]);
						return [style, { default: defaultAsset, pointer: pointerAsset }] as const;
					} catch (error) {
						failedCursorPackStyles.add(style);
						console.warn(
							`[CursorRenderer] Failed to load cursor pack style for: ${style}`,
							error,
						);
						return null;
					}
				}),
			);

			loadedCursorPackAssets = Object.fromEntries(
				cursorPackEntries.filter(Boolean).map((entry) => entry!),
			) as Partial<Record<string, LoadedCursorPackAssets>>;
		})();
	}

	await cursorPackAssetsPromise;
}

async function loadOptionalCursorAsset<Key extends string>(
	key: Key,
	label: string,
	failedStyle: string,
	load: () => Promise<LoadedCursorAsset>,
) {
	try {
		return [[key, await load()] as const];
	} catch (error) {
		failedCursorSetStyles.add(failedStyle);
		console.warn(`[CursorRenderer] Failed to load cursor image for: ${label}`, error);
		return [];
	}
}

type CursorSet = Partial<Record<CursorAssetKey, LoadedCursorAsset>>;

async function loadCursorSet(
	style: StatefulCursorStyle,
	previous: CursorSet = {},
	tahoe: CursorSet = loadedCursorSetAssets.tahoe ?? {},
): Promise<CursorSet> {
	const assets = { ...previous };
	// An inverted asset can only be derived from the matching original.
	let failed = style === "tahoe-inverted" && failedCursorSetStyles.has("tahoe");
	await Promise.all(
		SUPPORTED_CURSOR_KEYS.map(async (key) => {
			if (assets[key]) return;
			try {
				if (style === "tahoe-inverted") {
					const original = tahoe[key];
					if (original) assets[key] = await createInvertedCursorAsset(original);
					return;
				}
				const source = cursorSetAssets[style][key];
				if (!source) return;
				assets[key] =
					style === "pixel-hand"
						? await createPixelGloveAsset(source.url, source.fallbackAnchor)
						: await createRasterizedCursorAsset(source.url, source.fallbackAnchor, {
								preserveCanvas: source.preserveCanvas,
								hasBakedShadow: source.hasBakedShadow,
							});
			} catch (error) {
				failed = true;
				console.warn(
					`[CursorRenderer] Failed to load cursor image for: ${style}/${key}`,
					error,
				);
			}
		}),
	);
	if (failed) failedCursorSetStyles.add(style);
	else failedCursorSetStyles.delete(style);
	return assets;
}

// A busy preview can time out on an individual bundled image. Give only
// the requested set one more attempt when exporting. Share the result with
// concurrent atlas builders and fallback encoders, including permanent failures.
const exportRetries = new Map<StatefulCursorStyle, Promise<void>>();

function recoverCursorSet(style: StatefulCursorStyle) {
	const pending = exportRetries.get(style);
	if (pending) return pending;
	if (!failedCursorSetStyles.has(style)) return;

	const retry = (async () => {
		if (style === "tahoe-inverted") await recoverCursorSet("tahoe");
		const restored = await loadCursorSet(style, loadedCursorSetAssets[style]);
		loadedCursorSetAssets[style] = restored;
		if (style === "tahoe") loadedCursorAssets = { ...loadedCursorAssets, ...restored };
	})();
	exportRetries.set(style, retry);
	return retry;
}

export async function preloadCursorAssets({ forExport }: { forExport?: CursorStyle } = {}) {
	if (!cursorAssetsPromise) {
		failedCursorSetStyles.clear();
		exportRetries.clear();
		cursorAssetsPromise = (async () => {
			const [
				macosAssets,
				tahoeAssets,
				windows11Assets,
				beeAssets,
				pastelAssets,
				linuxAssets,
				pixelAssets,
			] = await Promise.all([
				loadCursorSet("macos"),
				loadCursorSet("tahoe"),
				loadCursorSet("windows11"),
				loadCursorSet("bee"),
				loadCursorSet("catppuccin-pink"),
				loadCursorSet("breezex"),
				loadCursorSet("pixel-hand"),
			]);

			const arrow = [
				tahoeAssets,
				macosAssets,
				windows11Assets,
				linuxAssets,
				beeAssets,
				pastelAssets,
				pixelAssets,
			].find((assets) => assets.arrow)?.arrow;
			if (!arrow) throw new Error("Failed to initialize the fallback arrow cursor asset");
			const invertedAssets = await loadCursorSet("tahoe-inverted", {}, tahoeAssets);

			loadedCursorSetAssets = {
				bee: beeAssets,
				"catppuccin-pink": pastelAssets,
				breezex: linuxAssets,
				"pixel-hand": pixelAssets,
				macos: macosAssets,
				tahoe: tahoeAssets,
				windows11: windows11Assets,
				"tahoe-inverted": invertedAssets,
			};
			loadedCursorAssets = { ...tahoeAssets, arrow };

			const customStyleEntries = await Promise.all(
				(["dot", "figma"] as const).map((style) =>
					loadOptionalCursorAsset(style, style, style, () =>
						createCursorStyleAsset(style),
					),
				),
			);

			loadedCursorStyleAssets = Object.fromEntries(customStyleEntries.flat()) as Partial<
				Record<SingleCursorStyle, LoadedCursorAsset>
			>;
		})().catch((error) => {
			cursorAssetsPromise = null;
			throw error;
		});
	}

	await cursorAssetsPromise;
	await ensureCursorPackAssetsLoaded();
	if (forExport && isStatefulCursorStyle(forExport)) await recoverCursorSet(forExport);
}
