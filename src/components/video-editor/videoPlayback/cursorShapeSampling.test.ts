import { expect, it } from "vitest";
import type { CursorTelemetryPoint } from "../types";
import { findLatestStableCursorType } from "./cursorVisualState";

it("holds stable shapes across long legacy runs without type metadata", () => {
	const points: CursorTelemetryPoint[] = Array.from({ length: 50000 }, (_, i) => ({
		timeMs: i,
		cx: 0,
		cy: 0,
	}));
	points[5].cursorType = "text";
	points[60] = { ...points[60], interactionType: "click", cursorType: "pointer" };
	for (const i of [1000, 49999, 5, 100, 60])
		expect(findLatestStableCursorType(points, i)).toBe("text");
	expect(findLatestStableCursorType(points, 4)).toBe("arrow");
	points.push({ timeMs: 50000, cx: 0, cy: 0, interactionType: "mouseup", cursorType: "pointer" });
	expect(findLatestStableCursorType(points, 50000)).toBe("pointer");
	expect(findLatestStableCursorType([], 0)).toBe("arrow");
});
