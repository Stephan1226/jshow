import {
	type PointerEventHandler,
	type RefObject,
	useCallback,
	useLayoutEffect,
	useRef,
} from "react";

export function useHudStateTransition(
	barRef: RefObject<HTMLDivElement | null>,
	state: string,
	docked: boolean,
) {
	const previous = useRef<{
		node: HTMLDivElement;
		width: number;
		radius: string;
		state: string;
		docked: boolean;
	} | null>(null);
	const animations = useRef<Animation[]>([]);
	const press = useRef<AbortController | null>(null);
	const onPointerDownCapture = useCallback<PointerEventHandler<HTMLDivElement>>((event) => {
		// The webcam dock and the nested bar both see the same press.
		if (press.current) return;
		const button = event.target instanceof Element ? event.target.closest("button") : null;
		if (!button || event.button !== 0) {
			// Dragging the bar or camera needs its final dimensions.
			for (const animation of animations.current) animation.finish();
			animations.current = [];
			return;
		}
		const active = animations.current.filter((animation) => animation.playState === "running");
		if (!active.length) return;

		// Snapping the expanding bar to full width on pointerdown can put
		// another button under the pointer before pointerup. Keep the hit
		// target still without capturing a drag off the button as a click.
		for (const animation of active) {
			const position = animation.currentTime;
			animation.pause();
			if (position !== null) animation.currentTime = position;
		}
		const { pointerId } = event;
		const controller = new AbortController();
		press.current = controller;
		const resume = () => {
			controller.abort();
			press.current = null;
			for (const animation of active) animation.play();
		};
		const end = (up: PointerEvent) => {
			if (up.pointerId === pointerId) resume();
		};
		const { signal } = controller;
		window.addEventListener("pointerup", end, { capture: true, signal });
		window.addEventListener("pointercancel", end, { capture: true, signal });
		window.addEventListener("blur", resume, { signal });
		button.addEventListener("pointerleave", end, { signal });
	}, []);

	useLayoutEffect(() => {
		press.current?.abort();
		press.current = null;
		const node = barRef.current;
		if (!node) return;
		const origin = previous.current;
		const interrupted = animations.current.some(
			(animation) => animation.playState === "running" || animation.playState === "paused",
		);
		const fromWidth = interrupted ? node.getBoundingClientRect().width : origin?.width;
		const fromRadius = interrupted ? getComputedStyle(node).borderRadius : origin?.radius;
		for (const animation of animations.current) animation.cancel();
		animations.current = [];
		const width = node.getBoundingClientRect().width;
		const radius = getComputedStyle(node).borderRadius;
		previous.current = { node, width, radius, state, docked };
		if (
			!origin ||
			origin.node !== node ||
			origin.state === state ||
			origin.docked !== docked ||
			origin.width === width ||
			window.matchMedia("(prefers-reduced-motion: reduce)").matches
		)
			return;
		animations.current.push(
			node.animate(
				[
					{ width: `${fromWidth}px`, borderRadius: fromRadius },
					{ width: `${width}px`, borderRadius: radius },
				],
				{ duration: 240, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
			),
		);
		const content = node.firstElementChild;
		if (content)
			animations.current.push(
				content.animate(
					[
						{ opacity: 0.35, transform: "translateY(3px)" },
						{ opacity: 1, transform: "translateY(0)" },
					],
					{ duration: 180, easing: "ease-out" },
				),
			);
	}, [barRef, state, docked]);

	useLayoutEffect(
		() => () => {
			press.current?.abort();
			for (const animation of animations.current) animation.cancel();
		},
		[],
	);

	return onPointerDownCapture;
}
