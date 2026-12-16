import { Description, Modal } from "@heroui/react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { FolderOpen } from "@/components/ui/icons";
import { toast } from "@/components/ui/toast";
import { useI18n } from "@/contexts/I18nContext";

export function RevealSourceButton({ source }: { source: string }) {
	const { t } = useI18n();
	const [originals, setOriginals] = useState<Array<{ name: string; combined: boolean }> | null>(
		null,
	);
	const [busy, setBusy] = useState(false);
	const [missing, setMissing] = useState(false);
	const reveal = async (choice?: number | "combined") => {
		if (busy) return;
		setBusy(true);
		setMissing(false);
		try {
			const result = await window.electronAPI.revealSourceRecording(source, choice);
			if (result.success) {
				setOriginals(result.originals ?? null);
				return;
			}
		} catch {
			// A volume may have gone offline since the project was opened.
		} finally {
			setBusy(false);
		}
		if (originals) setMissing(true);
		else toast.error(t("ui.revealSourceFailed"));
	};
	return (
		<>
			<span className="contents" title={t("ui.revealSourceHint")}>
				<Button
					type="button"
					variant="ghost"
					className="editor-header-icon-button inline-flex h-9 min-w-9 shrink-0 items-center justify-center gap-2 px-2.5"
					aria-label={t("ui.revealSource")}
					aria-busy={busy}
					onClick={() => void reveal()}
				>
					<FolderOpen className="size-4" aria-hidden="true" />
					<span className="editor-header-button-label">{t("ui.revealSource")}</span>
				</Button>
			</span>
			{originals && (
				<Modal
					isOpen
					onOpenChange={(open) => {
						if (!open) setOriginals(null);
					}}
				>
					<Modal.Backdrop variant="transparent" className="bg-black/15" isDismissable>
						<Modal.Container size="sm" placement="center" scroll="inside">
							<Modal.Dialog className="w-full max-w-md gap-4 p-5">
								<Modal.CloseTrigger aria-label={t("common.actions.close")} />
								<Modal.Header className="pr-7">
									<Modal.Heading className="text-base font-semibold">
										{t("ui.originalRecordings")}
									</Modal.Heading>
								</Modal.Header>
								<Modal.Body className="flex flex-col gap-1">
									{originals.length === 0 && (
										<Description>{t("ui.originalListMissing")}</Description>
									)}
									{originals.map((clip, index) => (
										<Button
											key={index + "-" + clip.name}
											variant="ghost"
											disabled={busy}
											className="min-h-10 w-full shrink-0 justify-start gap-2 px-2"
											onClick={() => void reveal(index)}
										>
											<FolderOpen
												className="size-4 shrink-0"
												aria-hidden="true"
											/>
											<span className="shrink-0 text-xs text-muted-foreground">
												{index + 1}
											</span>
											<bdi className="min-w-0 truncate">
												{clip.combined ? t("ui.showCombined") : clip.name}
											</bdi>
										</Button>
									))}
								</Modal.Body>
								{missing && (
									<p role="alert" className="text-sm text-danger">
										{t("ui.revealSourceFailed")}
									</p>
								)}
								<Modal.Footer>
									<Button
										variant="secondary"
										disabled={busy}
										onClick={() => void reveal("combined")}
									>
										{t("ui.showCombined")}
									</Button>
								</Modal.Footer>
							</Modal.Dialog>
						</Modal.Container>
					</Modal.Backdrop>
				</Modal>
			)}
		</>
	);
}
