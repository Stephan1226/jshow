import { expect, type Page, test } from "@playwright/test";
import { installDesktopBridge } from "./bridge";

const srt =
	"1\n00:00:00,200 --> 00:00:01,800\n반가워요 jshow\n\n2\n00:00:02,100 --> 00:00:04,000\n다시 jshow";
export async function openTools(page: Page) {
	await page.getByRole("button", { name: "Edit & import captions", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "Edit & import captions", exact: true });
	await expect(dialog).toBeVisible();
	return dialog;
}
test.beforeEach(async ({ page }) => {
	await installDesktopBridge(page, "filmstrip.mp4");
	await page.goto("/?windowType=editor");
	await expect(page.locator('[data-variant="clip"]')).toHaveAttribute("data-end-ms", "6000", {
		timeout: 20000,
	});
	await page.getByRole("radio", { name: "Captions", exact: true }).click();
});
test("import UTF-8 SRT, replace and shift with one undoable apply", async ({ page }) => {
	const dialog = await openTools(page);
	const filePicker = page.waitForEvent("filechooser");
	await dialog.getByRole("button", { name: "Import SRT or VTT" }).click();
	await (await filePicker).setFiles({
		name: "테스트 영상.srt",
		mimeType: "application/x-subrip",
		buffer: Buffer.from(srt),
	});
	await expect(dialog.getByText("2 captions")).toBeVisible();
	await dialog.getByRole("textbox", { name: "Find", exact: true }).fill("jshow");
	await dialog.getByRole("textbox", { name: "Replace with" }).fill("저스트 쇼잉");
	await dialog.getByRole("button", { name: "Replace all" }).click();
	await dialog.getByRole("textbox", { name: "Shift all (ms)" }).fill("150");
	await expect(dialog.locator("textarea").first()).toHaveValue("반가워요 저스트 쇼잉");
	await expect(dialog.getByText("00:00:02.250")).toBeVisible();
	await dialog.locator("textarea").last().fill("다시 만나요");
	await page.screenshot({ path: "test-results/jshow-captions.png", animations: "disabled" });
	await dialog.getByRole("button", { name: "Apply" }).click();
	await expect(dialog).toHaveCount(0);
	await expect(page.locator('[data-variant="caption"]')).toHaveCount(2);
	await openTools(page);
	await expect(dialog.locator("textarea").last()).toHaveValue("다시 만나요");
	await expect(dialog.getByText("00:00:00.350")).toBeVisible();
	await dialog.getByRole("textbox", { name: "Find", exact: true }).fill("만나요");
	await dialog.getByRole("textbox", { name: "Replace with" }).fill("봐요");
	await dialog.getByRole("button", { name: "Replace all" }).click();
	await page.keyboard.press("Meta+z");
	await page.keyboard.press("Control+z");
	await expect(dialog.getByRole("alert")).toHaveCount(0);
	await expect(dialog.getByRole("button", { name: "Apply", exact: true })).toBeEnabled();
	await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
	const show = page.getByRole("switch", { name: "Show", exact: true });
	await expect(show).toBeChecked();
	await page.getByRole("button", { name: "Undo", exact: true }).click();
	await expect(show).not.toBeChecked();
	await expect(page.locator('[data-variant="caption"]')).toHaveCount(0);
	await page.getByRole("button", { name: "Redo", exact: true }).click();
	await expect(show).toBeChecked();
	await expect(page.locator('[data-variant="caption"]')).toHaveCount(2);
});
test("VTT import and failed edits leave live captions intact until Apply", async ({ page }) => {
	await page.setViewportSize({ width: 860, height: 640 });
	const dialog = await openTools(page);
	const file = dialog.locator("input[type=file]");
	const apply = dialog.getByRole("button", { name: "Apply", exact: true });
	await file.setInputFiles({
		name: "字幕.vtt",
		mimeType: "text/vtt",
		buffer: Buffer.from(
			"WEBVTT\n\nintro\n00:00.000 --> 00:01.500 align:start\n<b>안녕</b> &amp; hello",
		),
	});
	await expect(dialog.locator("textarea")).toHaveValue("안녕 & hello");
	await apply.click();
	await openTools(page);
	await file.setInputFiles({
		name: "broken.srt",
		mimeType: "text/plain",
		buffer: Buffer.from("1\ninvalid timing\nno"),
	});
	await expect(dialog.getByRole("alert")).toContainText("UTF-8");
	await expect(apply).toBeDisabled();
	await expect(dialog.locator("textarea")).toHaveValue("안녕 & hello");
	const shift = dialog.getByRole("textbox", { name: "Shift all (ms)" });
	await shift.fill("-500");
	await expect(apply).toBeDisabled();
	await expect(dialog.getByRole("alert")).toContainText("inside the original video");
	await shift.fill("300");
	await dialog.locator("textarea").fill("Changed locally");
	await expect(apply).toBeEnabled();
	await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
	await openTools(page);
	await expect(dialog.locator("textarea")).toHaveValue("안녕 & hello");
	await expect(dialog.getByText("00:00:00.000")).toBeVisible();
});

test("a search reaches another page without changing its time or losing edits on the first page", async ({
	page,
}) => {
	await page.emulateMedia({ colorScheme: "dark" });
	await page.setViewportSize({ width: 900, height: 650 });
	const dialog = await openTools(page);
	const time = (n: number) => "00:00:0" + Math.floor(n / 10) + "," + String(n % 10) + "00";
	const entries = Array.from(
		{ length: 50 },
		(_, i) =>
			i +
			1 +
			"\n" +
			time(i) +
			" --> " +
			time(i + 1) +
			"\n" +
			(i === 44 ? "Target section" : "Subtitle " + i),
	);
	await dialog.locator("input[type=file]").setInputFiles({
		name: "long.srt",
		mimeType: "text/plain",
		buffer: Buffer.from(entries.join("\n\n")),
	});
	await expect(dialog.locator("textarea")).toHaveCount(30);
	await dialog.locator("textarea").first().fill("한글로 변경");
	await dialog.getByRole("textbox", { name: "Find", exact: true }).fill("Target");
	const hit = dialog.getByRole("textbox", { name: "45 · 00:00:04.400" });
	await expect(hit).toBeInViewport();
	await expect(hit).toHaveValue("Target section");
	await hit.fill("두 번째 페이지");
	await dialog.getByRole("button", { name: "Previous page", exact: true }).click();
	await expect(dialog.locator("textarea").first()).toHaveValue("한글로 변경");
	await dialog.getByRole("button", { name: "Apply", exact: true }).click();
	await expect(dialog).toHaveCount(0);
	await openTools(page);
	await dialog.getByRole("button", { name: "Next page", exact: true }).click();
	await expect(hit).toHaveValue("두 번째 페이지");
});
