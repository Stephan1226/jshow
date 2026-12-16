import { Modal } from "@heroui/react";
import { useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ArrowLeft, ArrowRight, ClosedCaptioning, UploadSimple } from "@/components/ui/icons";
import { Input, TextArea } from "@/components/ui/input";
import { useI18n, useScopedT } from "@/contexts/I18nContext";
import type { CaptionCue } from "../types";
import {
	captionDraftIssue,
	captionDrafts,
	displayTimestamp,
	editCueText,
	MAX_CAPTION_LENGTH,
	MAX_SUBTITLE_BYTES,
	parseSubtitleFile,
	replaceInDrafts,
	shiftCaptionTimes,
	TranscriptLimitError,
} from "./subtitleFile";

export interface CaptionEditorActions {
	mediaDurationMs: () => number;
	apply: (cues: CaptionCue[], imported: boolean) => void;
}

type Props = { cues: CaptionCue[]; actions: CaptionEditorActions; disabled: boolean };
const PAGE_SIZE = 30;

export function CaptionTools(props: Props) {
	const [open, setOpen] = useState(false);
	const t = useScopedT("settings");
	return (
		<>
			<Button
				type="button"
				variant="secondary"
				className="h-9 w-full gap-2 px-2 text-xs"
				disabled={props.disabled}
				onClick={() => setOpen(true)}
			>
				<ClosedCaptioning className="size-4 shrink-0" aria-hidden="true" />
				{t("captions.tools.title")}
			</Button>
			{open && <Editor {...props} close={() => setOpen(false)} />}
		</>
	);
}

function Editor({ cues, actions, disabled, close }: Props & { close: () => void }) {
	const { t } = useI18n();
	const ts = useScopedT("settings");
	const initial = useRef(cues);
	const fileInput = useRef<HTMLInputElement>(null);
	const list = useRef<HTMLDivElement>(null);
	const [rows, setRows] = useState(() => captionDrafts(cues));
	const [fileName, setFileName] = useState("");
	const [reading, setReading] = useState(false);
	const [problem, setProblem] = useState("");
	const [query, setQuery] = useState("");
	const [replacement, setReplacement] = useState("");
	const [shift, setShift] = useState("0");
	const [page, setPage] = useState(0);
	const [selected, setSelected] = useState<number | null>(null);
	const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
	const pageStart = page * PAGE_SIZE;
	const offset = /^[+-]?\d+$/.test(shift.trim()) ? Number(shift) : Number.NaN;
	const previewOffset = Number.isSafeInteger(offset) ? offset : 0;
	const positions = useMemo(
		() => (query ? rows.flatMap(({ text }, i) => (text.includes(query) ? [i] : [])) : []),
		[rows, query],
	);
	const dirty = !!fileName || offset !== 0 || rows.some((row) => row.cue.text !== row.text);
	const duration = actions.mediaDurationMs();
	const issue = useMemo(
		() => captionDraftIssue(rows, offset, duration, !!fileName),
		[rows, offset, duration, fileName],
	);
	const validation =
		issue === "limit"
			? ts("captions.tools.limit")
			: issue === "range"
				? ts("captions.tools.range")
				: issue === "invalidText"
					? ts("captions.tools.invalidText")
					: "";
	const stale = initial.current !== cues;
	const changePage = (index: number) => {
		setPage(index);
		if (list.current) list.current.scrollTop = 0;
	};
	const goTo = (pos: number) => {
		setSelected(pos);
		changePage(Math.floor(pos / PAGE_SIZE));
		requestAnimationFrame(() =>
			list.current
				?.querySelector('[data-row="' + pos + '"]')
				?.scrollIntoView({ block: "nearest" }),
		);
	};
	const readFile = async (file: File) => {
		setReading(true);
		setProblem("");
		try {
			if (!/\.(srt|vtt)$/i.test(file.name) || file.size > MAX_SUBTITLE_BYTES)
				throw new Error("Unsupported file");
			const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
			const parsed = parseSubtitleFile(text);
			setRows(captionDrafts(parsed));
			setFileName(file.name);
			setShift("0");
			setQuery("");
			setReplacement("");
			setSelected(null);
			changePage(0);
		} catch (error) {
			setProblem(
				error instanceof TranscriptLimitError
					? ts("captions.tools.limit")
					: ts("captions.tools.invalidFile"),
			);
		} finally {
			setReading(false);
		}
	};
	const apply = () => {
		if (stale || !dirty || !rows.length || disabled || reading || problem || issue) return;
		actions.apply(
			rows.map(({ cue, text }) => shiftCaptionTimes(editCueText(cue, text), offset)),
			!!fileName,
		);
		close();
	};
	const status = stale
		? ts("captions.tools.stale")
		: problem || (rows.length && dirty ? validation : "");
	return (
		<Modal
			isOpen
			onOpenChange={(open) => {
				if (!open) close();
			}}
		>
			<Modal.Backdrop isDismissable={false} className="bg-black/25">
				<Modal.Container size="lg" placement="center" scroll="inside">
					<Modal.Dialog
						data-caption-tools
						className="max-h-[92vh] w-[min(92vw,740px)] max-w-none gap-0 overflow-hidden p-0"
					>
						<Modal.CloseTrigger aria-label={t("common.actions.close")} />
						<Modal.Header className="gap-3 px-5 pt-5 pb-4">
							<Modal.Heading className="pr-9 text-lg font-semibold">
								{ts("captions.tools.title")}
							</Modal.Heading>
							<p className="text-xs leading-relaxed text-muted-foreground">
								{ts("captions.tools.hint")}
							</p>
							<div className="flex flex-wrap items-center gap-2">
								<input
									type="file"
									ref={fileInput}
									hidden
									accept=".srt,.vtt"
									aria-label={ts("captions.tools.import")}
									onChange={(e) => {
										const file = e.currentTarget.files?.[0];
										e.currentTarget.value = "";
										if (file) void readFile(file);
									}}
								/>
								<Button
									type="button"
									variant="secondary"
									size="sm"
									className="gap-1.5"
									disabled={reading || disabled}
									onClick={() => fileInput.current?.click()}
								>
									<UploadSimple aria-hidden="true" />
									{ts("captions.tools.import")}
								</Button>
								<bdi className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
									{fileName}
								</bdi>
								{rows.length > 0 && (
									<label className="flex items-center gap-2 text-xs">
										{ts("captions.tools.offset")}
										<Input
											value={shift}
											aria-label={ts("captions.tools.offset")}
											type="text"
											maxLength={12}
											className="h-8 w-24 min-w-0 px-2 text-right font-mono text-xs"
											onChange={(e) => {
												setShift(e.target.value);
												setProblem("");
											}}
										/>
									</label>
								)}
							</div>
							{rows.length > 0 && (
								<div className="flex flex-wrap items-center gap-2">
									<Input
										aria-label={ts("captions.tools.find")}
										placeholder={ts("captions.tools.find")}
										value={query}
										maxLength={MAX_CAPTION_LENGTH}
										className="h-9 min-w-24 flex-1 text-sm"
										onChange={(event) => {
											const value = event.target.value;
											setQuery(value);
											setProblem("");
											const next = value
												? rows.findIndex((row) => row.text.includes(value))
												: -1;
											if (next >= 0) goTo(next);
											else setSelected(null);
										}}
										onKeyDown={(event) => {
											if (
												event.key === "Enter" &&
												!event.nativeEvent.isComposing &&
												positions.length
											) {
												event.preventDefault();
												goTo(
													positions.find((i) => i > (selected ?? -1)) ??
														positions[0],
												);
											}
										}}
									/>
									{query && (
										<span
											role="status"
											className="text-xs tabular-nums text-muted-foreground"
										>
											{positions.length} / {rows.length}
										</span>
									)}
									<Input
										aria-label={ts("captions.tools.replace")}
										placeholder={ts("captions.tools.replace")}
										className="h-9 min-w-24 flex-1 text-sm"
										maxLength={MAX_CAPTION_LENGTH}
										value={replacement}
										onChange={(e) => {
											setReplacement(e.target.value);
											setProblem("");
										}}
									/>
									<Button
										type="button"
										size="sm"
										variant="secondary"
										disabled={!positions.length || reading}
										onClick={() => {
											try {
												setRows(replaceInDrafts(rows, query, replacement));
												setSelected(null);
												setProblem("");
											} catch (error) {
												setProblem(
													error instanceof TranscriptLimitError
														? ts("captions.tools.limit")
														: ts("captions.tools.invalidText"),
												);
											}
										}}
									>
										{ts("captions.tools.replaceAll")}
									</Button>
								</div>
							)}
						</Modal.Header>
						<Modal.Body
							ref={list}
							className="min-h-0 gap-0 overflow-y-auto border-y border-border bg-default/25 p-0"
						>
							{!rows.length && (
								<div className="flex flex-col items-center gap-2 p-9 text-sm text-muted-foreground">
									<ClosedCaptioning className="size-8" />
									{ts("captions.empty")}
								</div>
							)}
							{rows
								.slice(pageStart, pageStart + PAGE_SIZE)
								.map(({ cue, text }, k) => {
									const pos = pageStart + k;
									const start = displayTimestamp(cue.startMs + previewOffset);
									return (
										<div
											key={cue.id}
											data-row={pos}
											className={
												"flex items-center gap-4 border-b border-border px-5 py-2 last:border-0 " +
												(selected === pos ? "bg-accent/10" : "")
											}
										>
											<span className="w-6 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
												{pos + 1}
											</span>
											<span className="flex shrink-0 flex-col gap-1 font-mono text-[11px] tabular-nums">
												<span>{start}</span>
												<span className="text-muted-foreground">
													{displayTimestamp(cue.endMs + previewOffset)}
												</span>
											</span>
											<TextArea
												aria-label={pos + 1 + " · " + start}
												value={text}
												maxLength={MAX_CAPTION_LENGTH}
												rows={2}
												className="min-h-14 min-w-0 flex-1 resize-y px-3 py-2 text-sm"
												onChange={(event) => {
													const value = event.target.value;
													setRows((previous) =>
														previous.map((item, i) =>
															i === pos
																? { ...item, text: value }
																: item,
														),
													);
													setProblem("");
												}}
											/>
										</div>
									);
								})}
						</Modal.Body>
						{status && (
							<p
								role="alert"
								className="px-5 pt-3 text-xs leading-relaxed text-danger"
							>
								{status}
							</p>
						)}
						<Modal.Footer className="flex flex-wrap items-center justify-between gap-2 p-4">
							<div className="flex items-center gap-2 text-xs text-muted-foreground">
								{pageCount === 1 ? (
									rows.length === 1 ? (
										ts("captions.oneCaption")
									) : (
										ts("captions.cueCount", undefined, { count: rows.length })
									)
								) : (
									<>
										<Button
											type="button"
											variant="ghost"
											size="icon"
											disabled={page === 0}
											aria-label={ts("captions.tools.previous")}
											onClick={() => changePage(page - 1)}
										>
											<ArrowLeft />
										</Button>
										<span className="tabular-nums">
											{page + 1} / {pageCount}
										</span>
										<Button
											type="button"
											variant="ghost"
											size="icon"
											disabled={page + 1 === pageCount}
											aria-label={ts("captions.tools.next")}
											onClick={() => changePage(page + 1)}
										>
											<ArrowRight />
										</Button>
									</>
								)}
							</div>
							<div className="flex gap-2">
								<Button type="button" variant="ghost" onClick={close}>
									{t("common.actions.cancel")}
								</Button>
								<Button
									type="button"
									disabled={
										stale ||
										reading ||
										disabled ||
										!dirty ||
										!rows.length ||
										!!status
									}
									onClick={apply}
								>
									{t("common.actions.apply")}
								</Button>
							</div>
						</Modal.Footer>
					</Modal.Dialog>
				</Modal.Container>
			</Modal.Backdrop>
		</Modal>
	);
}
