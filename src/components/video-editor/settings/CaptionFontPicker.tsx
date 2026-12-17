import { useState } from "react";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { useScopedT } from "@/contexts/I18nContext";
import { findCustomFont, googleFontFaceName } from "@/lib/customFontStore";
import { getCustomFonts } from "@/lib/customFonts";
import { AddCustomFontDialog } from "../AddCustomFontDialog";
import {
	availableCaptionFont,
	captionChoiceFamily,
	LOCAL_CAPTION_FONTS,
	normalizeCaptionFontChoice,
} from "../captionFontChoices";

export function CaptionFontPicker({
	value,
	onChange,
}: {
	value?: string;
	onChange: (font?: string) => void;
}) {
	const t = useScopedT("settings");
	const [custom, setCustom] = useState(getCustomFonts);
	const label = t("captions.fontFamily", "Font");
	const choice = normalizeCaptionFontChoice(value);
	const registered = choice?.startsWith("google:")
		? findCustomFont(custom, captionChoiceFamily(choice))
		: undefined;
	const missing =
		choice && (!availableCaptionFont(choice) || (choice.startsWith("google:") && !registered));
	return (
		<div className="flex flex-col gap-1.5">
			<div className="flex items-center justify-between gap-2">
				<span className="text-xs text-muted-foreground">{label}</span>
				<div className="flex min-w-0 items-center gap-1">
					<Select
						aria-label={label}
						value={
							registered ? `google:${registered.fontFamily}` : (choice ?? "preset")
						}
						onOpenChange={(open) => {
							if (open) setCustom(getCustomFonts());
						}}
						onValueChange={(id) => onChange(normalizeCaptionFontChoice(id))}
					>
						<SelectTrigger className="h-8 w-36 min-w-0 text-xs">
							<SelectValue className="truncate" />
						</SelectTrigger>
						<SelectContent className="max-h-72">
							<SelectItem value="preset">
								{t("captions.defaultFont", "Default")}
							</SelectItem>
							{choice && missing && (
								<SelectItem value={choice} disabled>
									{captionChoiceFamily(choice)}
								</SelectItem>
							)}
							{LOCAL_CAPTION_FONTS.filter(availableCaptionFont).map((font) => (
								<SelectItem
									key={font}
									value={font}
									style={{ fontFamily: `"${font}"` }}
								>
									{font}
								</SelectItem>
							))}
							{custom.map((font) => (
								<SelectItem
									key={font.id}
									value={`google:${font.fontFamily}`}
									textValue={
										LOCAL_CAPTION_FONTS.some((name) => name === font.name)
											? `${font.name} · Google Fonts`
											: font.name
									}
									aria-label={`${font.name} · Google Fonts`}
									style={{
										fontFamily: `"${googleFontFaceName(font.fontFamily)}"`,
									}}
								>
									{font.name}
									<span className="text-[10px] text-muted-foreground">
										Google Fonts
									</span>
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<AddCustomFontDialog
						compact
						onFontAdded={(font) => {
							setCustom(getCustomFonts());
							onChange(`google:${font.fontFamily}`);
						}}
					/>
				</div>
			</div>
			{missing && (
				<p className="text-xs text-muted-foreground">{t("captions.fontFallback")}</p>
			)}
		</div>
	);
}
