import { copyTextToClipboard } from "@/lib/clipboard";
import { collectFeedbackDiagnostics, redactDiagnostic } from "./diagnostics";

export async function buildErrorReport(
	error: string,
	context = "application",
	format: "mp4" | "gif" | "unknown" = "unknown",
) {
	return {
		format,
		context,
		error: redactDiagnostic(error) || "Unknown error",
		logs: await collectFeedbackDiagnostics(),
	};
}

/** Explicit local copy only. No diagnostics or recordings leave the device. */
export async function reportError(
	error: string,
	context = "application",
	format: "mp4" | "gif" | "unknown" = "unknown",
	prepareReport = () => buildErrorReport(error, context, format),
) {
	const { logs, ...report } = await prepareReport();
	await copyTextToClipboard(JSON.stringify({ ...report, logs: JSON.parse(logs) }, null, 2));
}
