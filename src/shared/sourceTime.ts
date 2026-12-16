/** Match Scene::source_us in the Rust compositor. Only correct arithmetic
 * noise at a half-microsecond tie, never a real sub-frame cut. */
export function sourceMicros(ms: number) {
	const us = ms * 1000;
	return Math.round(us + Number.EPSILON * us * 2);
}
