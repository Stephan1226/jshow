// Electron only closes windows that exist when quit starts. A late IPC or
// async permission result must not create a new window during that pass.
export let isAppQuitting = false;
let quitting = new AbortController();

// A canceled quit does not revive work from the previous window.
export function quitSignal() {
	return quitting.signal;
}

export function setAppQuitting(value: boolean) {
	isAppQuitting = value;
	if (value) quitting.abort();
	else if (quitting.signal.aborted) quitting = new AbortController();
}
