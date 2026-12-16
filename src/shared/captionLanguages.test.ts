import { expect, it } from "vitest";
import { SUPPORTED_LOCALES } from "../i18n/config";
import {
	initialCaptionModel,
	WHISPER_LANGUAGES,
	whisperLanguage,
	whisperLanguageOptions,
} from "./captionLanguages";

it("chooses a model for the initial locale unless the user has chosen one", () => {
	for (const locale of ["ko", "ko-KR", "ja", "zh-CN", "zh-Hant-TW", "vi", "tr"]) {
		expect(initialCaptionModel(null, locale)).toBe("whisper-base");
		expect(initialCaptionModel("invalid", locale)).toBe("whisper-base");
		expect(initialCaptionModel("parakeet-v3", locale)).toBe("parakeet-v3");
	}
	for (const locale of ["en", "nl", "fr", "pt-BR", "de", "it", "es"]) {
		expect(initialCaptionModel(undefined, locale)).toBe("parakeet-v3");
		expect(initialCaptionModel("whisper-small", locale)).toBe("whisper-small");
	}
});
it("limits CLI inputs to the multilingual Base/Small vocabulary", () => {
	expect(new Set(WHISPER_LANGUAGES).size).toBe(99);
	for (const code of WHISPER_LANGUAGES) expect(whisperLanguage(code)).toBe(code);
	expect(whisperLanguage("ko_KR")).toBe("ko");
	expect(whisperLanguage(" ZH-Hant-TW ")).toBe("zh");
	expect(whisperLanguage("jv")).toBe("jw");
	for (const raw of [
		"auto",
		null,
		undefined,
		{},
		42,
		"yue",
		"--help",
		"en\0foo",
		"ko --help",
		"ko-random",
		"ko-12345",
		"a".repeat(100),
	])
		expect(whisperLanguage(raw)).toBe("auto");
});
it.each(
	SUPPORTED_LOCALES,
)("offers all choices with the interface language first in %s", (locale) => {
	const options = whisperLanguageOptions(locale);
	expect(options[0].code).toBe(whisperLanguage(locale));
	expect(options.map((o) => o.code).sort()).toEqual([...WHISPER_LANGUAGES].sort());
	expect(options.every((o) => o.label.length)).toBe(true);
});
