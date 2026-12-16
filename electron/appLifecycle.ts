// Electron only closes windows that exist when quit starts. A late IPC or
// async permission result must not create a new window during that pass.
export let isAppQuitting = false;

export function setAppQuitting(value: boolean) {
	isAppQuitting = value;
}
