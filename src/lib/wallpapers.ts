import { DESKTOP_WALLPAPER, getDesktopWallpaperPath } from "./desktopWallpaper";

export interface BuiltInWallpaper {
	id: string;
	label: string;
	relativePath: string;
	publicPath: string;
}

const IMAGE_FILE_PATTERN = /\.(avif|gif|jpe?g|png|svg|webp)$/i;
const VIDEO_FILE_PATTERN = /\.(avi|m4v|mkv|mov|mp4|webm)$/i;

export const BUILT_IN_WALLPAPERS: BuiltInWallpaper[] = [
	createWallpaperEntry("golden-gate-day-no-vignette.png", "Morning Harbor"),
	createWallpaperEntry("windows-11-bloom.jpg", "Cobalt Shell"),
	createWallpaperEntry("tahoe-light.jpg", "Tide Light"),
	createWallpaperEntry("tahoe-dark.jpg", "Tide Dark"),
	createWallpaperEntry("macos-hello-black.jpg", "Night Orbit"),
	createWallpaperEntry("ipad-17-dark.jpg", "Orchid Steps"),
	createWallpaperEntry("jshow-hero.png", "jshow Arc"),
	createWallpaperEntry("sequoia-blue.jpg", "Alpine Blue"),
	createWallpaperEntry("sequoia-blue-orange.jpg", "Tangerine Arc"),
	createWallpaperEntry("ventura.jpg", "Sunset Shell"),
	createWallpaperEntry("sonoma-clouds.jpg", "Lilac Mist"),
	createWallpaperEntry("sonoma-light.jpg", "Jade Lake"),
	createWallpaperEntry("sonoma-dark.jpg", "Moonlit Lake"),
	createWallpaperEntry("glassmorphism-4.jpg", "Wisteria Steps"),
	createWallpaperEntry("energy-19.jpg", "Solar Orbit"),
	createWallpaperEntry("wallpaper3.jpg", "Dusk Harbor"),
	createWallpaperEntry("wallpaper4.jpg", "Apricot Mist"),
	createWallpaperEntry("levels.jpg", "Lagoon Steps"),
	createWallpaperEntry("wallpaper10.jpg", "Ocean Orbit"),
	createWallpaperEntry("ventura-dark.jpg", "Mulberry Shell"),
	createWallpaperEntry("sonoma-evening.jpg", "Ember Harbor"),
	createWallpaperEntry("sonoma-horizon.jpg", "Coral Peaks"),
	createWallpaperEntry("energy-17.jpg", "Sorbet Tide"),
	createWallpaperEntry("wispysky.mp4", "Wispy Sky"),
];

export const WALLPAPER_PATHS = BUILT_IN_WALLPAPERS.map((wallpaper) => wallpaper.publicPath);
export const WALLPAPER_RELATIVE_PATHS = BUILT_IN_WALLPAPERS.map(
	(wallpaper) => wallpaper.relativePath,
);
export const DEFAULT_WALLPAPER_PATH = "/wallpapers/tahoe-light.jpg";
export const DEFAULT_WALLPAPER_RELATIVE_PATH = "wallpapers/tahoe-light.jpg";

function safeDecodeFileName(fileName: string) {
	try {
		return decodeURIComponent(fileName);
	} catch {
		return fileName;
	}
}

function getBundledWallpaperFileName(value: string) {
	if (!value.startsWith("/wallpapers/")) {
		return null;
	}

	const normalizedValue = value.split(/[?#]/)[0] ?? value;
	const fileName = normalizedValue.split("/").filter(Boolean).pop();
	return fileName ? safeDecodeFileName(fileName) : null;
}

export async function resolveAvailableWallpaperPath(wallpaper: string): Promise<string> {
	const bundledFileName = getBundledWallpaperFileName(wallpaper);
	if (
		!bundledFileName ||
		typeof window === "undefined" ||
		!window.electronAPI?.listAssetDirectory
	) {
		return wallpaper;
	}

	try {
		const result = await window.electronAPI.listAssetDirectory("wallpapers");
		if (!result.success || !result.files?.length) {
			return wallpaper;
		}

		return result.files.includes(bundledFileName) ? wallpaper : DEFAULT_WALLPAPER_PATH;
	} catch {
		return wallpaper;
	}
}

export function isVideoWallpaperSource(value: string): boolean {
	if (!value) {
		return false;
	}

	const normalizedValue = value.split("?")[0]?.toLowerCase() ?? value.toLowerCase();
	return VIDEO_FILE_PATTERN.test(normalizedValue);
}

function toWallpaperId(fileName: string) {
	return fileName
		.replace(/\.[^.]+$/, "")
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
}

function toWallpaperLabel(fileName: string) {
	const baseName = fileName.replace(/\.[^.]+$/, "").trim();
	if (!baseName) {
		return "Wallpaper";
	}

	return baseName
		.replace(/[_-]+/g, " ")
		.replace(/\s+/g, " ")
		.replace(/\b\w/g, (match) => match.toUpperCase());
}

function createWallpaperEntry(
	fileName: string,
	label = toWallpaperLabel(fileName),
): BuiltInWallpaper {
	const encodedFileName = encodeURIComponent(fileName);
	return {
		id: toWallpaperId(fileName) || `wallpaper-${encodedFileName.toLowerCase()}`,
		label,
		relativePath: `wallpapers/${fileName}`,
		publicPath: `/wallpapers/${encodedFileName}`,
	};
}

async function getAvailableBuiltInWallpapers(): Promise<BuiltInWallpaper[]> {
	const fallbackWallpapers = BUILT_IN_WALLPAPERS;

	if (typeof window === "undefined" || !window.electronAPI?.listAssetDirectory) {
		return fallbackWallpapers;
	}

	try {
		const result = await window.electronAPI.listAssetDirectory("wallpapers");
		if (!result.success || !result.files?.length) {
			return fallbackWallpapers;
		}

		const discoveredFiles = new Set(
			result.files.filter(
				(fileName) =>
					IMAGE_FILE_PATTERN.test(fileName) || VIDEO_FILE_PATTERN.test(fileName),
			),
		);

		if (discoveredFiles.size === 0) {
			return fallbackWallpapers;
		}

		const curatedWallpapers = fallbackWallpapers.filter((wallpaper) =>
			discoveredFiles.has(wallpaper.relativePath.replace(/^wallpapers\//, "")),
		);

		return curatedWallpapers.length > 0 ? curatedWallpapers : fallbackWallpapers;
	} catch {
		return fallbackWallpapers;
	}
}

export async function getAvailableWallpapers(): Promise<BuiltInWallpaper[]> {
	const [wallpapers, desktopPath] = await Promise.all([
		getAvailableBuiltInWallpapers(),
		getDesktopWallpaperPath(),
	]);
	return desktopPath
		? [
				{
					id: DESKTOP_WALLPAPER,
					label: "Desktop wallpaper",
					relativePath: desktopPath,
					publicPath: desktopPath,
				},
				...wallpapers,
			]
		: wallpapers;
}
