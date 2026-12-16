import { type CaptionModelId, isCaptionModelId } from "./captionModels";

// These are the language tokens 0–98 in the multilingual Base and Small
// vocabularies. Preserve Whisper's original codes for the command line.
export const WHISPER_LANGUAGES =
	"en zh de es ru ko fr ja pt tr pl ca nl ar sv it id hi fi vi he uk el ms cs ro da hu ta no th ur hr bg lt la mi ml cy sk te fa lv bn sr az sl kn et mk br eu is hy ne mn bs kk sq sw gl mr pa si km sn yo so af oc ka be tg sd gu am yi lo uz fo ht ps tk nn mt sa lb my bo tl mg as tt haw ln ha ba jw su".split(
		" ",
	);
const languages = new Set(WHISPER_LANGUAGES);

// Match the language list from the NVIDIA Parakeet TDT 0.6B v3 model card.
const parakeet = new Set(
	"bg hr cs da nl en et fi fr de el hu it lv lt mt pl pt ro sk sl es sv ru uk".split(" "),
);
function primaryLanguage(raw: unknown) {
	if (typeof raw !== "string" || raw.length > 32) return "";
	const code = raw.trim().toLowerCase().replace(/_/g, "-");
	if (!/^[a-z]{2,3}(?:-[a-z]{4})?(?:-[a-z]{2}|-[0-9]{3})?$/.test(code)) return "";
	const language = code.split("-")[0];
	return language === "jv" ? "jw" : language;
}

export function initialCaptionModel(saved: unknown, locale: string): CaptionModelId {
	if (isCaptionModelId(saved)) return saved;
	return parakeet.has(primaryLanguage(locale)) ? "parakeet-v3" : "whisper-base";
}

export function whisperLanguage(raw: unknown): string {
	const code = primaryLanguage(raw);
	return languages.has(code) ? code : "auto";
}

const optionsByLocale = new Map<string, ReadonlyArray<{ code: string; label: string }>>();
export function whisperLanguageOptions(locale: string) {
	const cached = optionsByLocale.get(locale);
	if (cached) return cached;
	const names = new Intl.DisplayNames([locale], { type: "language" });
	const collator = new Intl.Collator(locale);
	const local = primaryLanguage(locale);
	const options = WHISPER_LANGUAGES.map((code) => ({ code, label: names.of(code) ?? code })).sort(
		(a, b) =>
			Number(b.code === local) - Number(a.code === local) ||
			collator.compare(a.label, b.label),
	);
	optionsByLocale.set(locale, options);
	return options;
}
