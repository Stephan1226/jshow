// Only the recording smoke test launches this file. Intercept the inputs
// before loading the real compiled main process, including its early imports.
const assert = require("node:assert/strict");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const child = require("node:child_process");
const { promisify } = require("node:util");
const { app, desktopCapturer, shell, systemPreferences, screen } = require("electron");
const root = path.resolve(__dirname, "../..");
const profile = process.env.JSHOW_FIXTURE_PROFILE;
assert(profile && app.getPath("userData") === profile, "A private profile is required");
const fixture = path.join(profile, "native-tools", "jshow-screencapturekit-helper");
app.getAppPath = () => root;
app.setName("jshow");
const source = {
	id: "screen:1:0",
	name: "Generated pattern",
	display_id: "1",
	sourceType: "screen",
};
const state = { source, events: [], errors: [], revealed: null };
globalThis.recordingFixture = state;
desktopCapturer.getSources = async () => [source];
systemPreferences.getMediaAccessStatus = (key) => (key === "screen" ? "granted" : "denied");
systemPreferences.askForMediaAccess = async () => false;
systemPreferences.isTrustedAccessibilityClient = () => true;
shell.showItemInFolder = (file) => {
	state.revealed = file;
};
shell.openExternal = async () => {
	throw new Error("External URLs are outside this test");
};
app.whenReady().then(() => {
	screen.getCursorScreenPoint = () => ({ x: 90, y: 100 });
});
const hook = new EventEmitter();
hook.start = hook.stop = () => undefined;
const id = require.resolve("uiohook-napi");
require.cache[id] = { exports: { uIOhook: hook }, loaded: true, filename: id };

const originalError = console.error;
console.error = (...args) => {
	state.errors.push(args.map(String).join(" ").slice(0, 240));
	originalError(...args);
};
const spawn = child.spawn;
const allowed = new Set(["ffmpeg", "ffmpeg.ffprobe", "jshow-system-cursors", "jshow-render"]);
function checkTool(file) {
	if (!allowed.has(path.basename(file)))
		throw new Error("Unexpected subprocess " + path.basename(file));
}
// A development build can resolve the helper in its installation directory
// or userData. Never launch the system capture helper in either case.
for (const op of ["spawn", "execFile", "execFileSync", "spawnSync", "exec", "execSync"]) {
	const launch = child[op];
	child[op] = function (file, ...args) {
		const name = path.basename(file);
		if (op === "spawn" && name === "jshow-screencapturekit-helper") {
			const config = JSON.parse(args[0][0]);
			assert.equal(path.dirname(config.outputPath), path.join(profile, "recordings"));
			assert(!config.capturesSystemAudio && !config.capturesMicrophone);
			const recorder = spawn(fixture, ...args);
			recorder.stdout.on("data", (chunk) => state.events.push(chunk.toString().trim()));
			recorder.stderr.on("data", (chunk) =>
				state.errors.push(chunk.toString().slice(0, 200)),
			);
			return recorder;
		}
		if (op === "spawn" && name === "jshow-native-cursor-monitor")
			return spawn("/usr/bin/true", [], args[1]);
		checkTool(file);
		return launch.call(child, file, ...args);
	};
	// Preserve the stdout/stderr object expected by the media validator.
	if (launch[promisify.custom])
		child[op][promisify.custom] = async (file, ...args) => {
			// Avoid activating other apps to bring this test's editor to front.
			if (path.basename(file) === "osascript") return { stdout: "", stderr: "" };
			checkTool(file);
			return launch[promisify.custom].call(child, file, ...args);
		};
}
require("node:module").syncBuiltinESMExports();
require(path.join(root, "dist-electron", "main.cjs"));
