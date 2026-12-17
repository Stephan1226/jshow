// Only the recording smoke test launches this file. Intercept the inputs
// before loading the real compiled main process, including its early imports.
const assert = require("node:assert/strict");
assert.equal(process.env.JSHOW_ALLOW_DESKTOP_TESTS, "1", "A dedicated desktop is required");
const path = require("node:path");
const { writeFileSync } = require("node:fs");
const { EventEmitter } = require("node:events");
const { createInterface } = require("node:readline");
const child = require("node:child_process");
const { promisify } = require("node:util");
const {
	app,
	ipcMain,
	desktopCapturer,
	shell,
	systemPreferences,
	screen,
	session,
	globalShortcut,
} = require("electron");
const root = path.resolve(__dirname, "../..");
const profile = process.env.JSHOW_FIXTURE_PROFILE;
assert(profile && app.getPath("userData") === profile, "A private profile is required");
const fixture = path.join(profile, "native-tools", "jshow-screencapturekit-helper");
app.getAppPath = () => root;
app.setName("jshow");
app.setPath("temp", path.join(profile, "scratch"));
assert.equal(app.getPath("temp"), path.join(profile, "scratch"));
app.setAppLogsPath(path.join(profile, "logs"));
assert.equal(app.getPath("logs"), path.join(profile, "logs"));
globalShortcut.register = () => true;
globalShortcut.unregister = () => undefined;
globalShortcut.unregisterAll = () => undefined;
const source = {
	id: "screen:fixture:0",
	name: "Generated pattern",
	display_id: "fixture",
	sourceType: "screen",
};
const state = {
	source,
	events: [],
	helperStderr: [],
	pattern: [],
	errors: [],
	revealed: null,
	starts: 0,
	replies: [],
	countdowns: [],
};
globalThis.recordingFixture = state;
const promises = require("node:fs/promises");
const remove = promises.rm;
let delayedPath;
let finishRemoval;
promises.rm = async (file, ...args) => {
	if (file === delayedPath && delayedPath) {
		delayedPath = undefined;
		state.removing = true;
		await new Promise((resolve) => {
			const timer = setTimeout(resolve, state.quitWhileStarting ? 300 : 10000);
			finishRemoval = () => {
				clearTimeout(timer);
				resolve();
			};
		});
	}
	return remove(file, ...args);
};
desktopCapturer.getSources = async (options) => {
	if (
		state.pauseStart &&
		options?.thumbnailSize?.width === 1 &&
		options?.thumbnailSize?.height === 1
	) {
		state.pauseStart = false;
		state.waiting = true;
		await new Promise((resolve) => {
			globalThis.resumeSourceCheck = resolve;
		});
	}
	return [source];
};
// Observe the handler's reply even when its originating document has gone.
const handle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, listener) => {
	if (channel === "reserve-recording-session") {
		return handle(channel, async (...args) => {
			const pending = listener(...args);
			if (finishRemoval) {
				state.joinedCleanup = pending instanceof Promise;
				finishRemoval();
				finishRemoval = undefined;
			}
			return pending;
		});
	}
	if (channel === "start-countdown") {
		return handle(channel, async (event, seconds) => {
			// Give both test documents ample time to reload under a slow test runner.
			const result = await listener(event, state.countdowns.length >= 2 ? seconds : 120);
			state.countdowns.push(result);
			return result;
		});
	}
	if (channel === "start-native-screen-recording") {
		return handle(channel, async (...args) => {
			const result = await listener(...args);
			state.replies.push({
				success: result.success,
				canceled: result.captureCancelled === true,
			});
			return result;
		});
	}
	return handle(channel, listener);
};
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
	// The mock pointer must normalize to the same location on every display.
	const pointer = { x: 544, y: 90 };
	screen.getCursorScreenPoint = () => ({ ...pointer });
	const displayAt = screen.getDisplayNearestPoint.bind(screen);
	screen.getDisplayNearestPoint = (point) => {
		const display = displayAt(point);
		return point.x === pointer.x && point.y === pointer.y
			? { ...display, bounds: { x: 0, y: 0, width: 640, height: 360 } }
			: display;
	};
	// Deny browser capture as well, even if a future app change falls back
	// to getDisplayMedia/getUserMedia before the native helper starts.
	const isolated = session.defaultSession;
	isolated.setPermissionCheckHandler(() => false);
	isolated.setPermissionRequestHandler((_contents, permission, reply) => {
		state.errors.push("Unexpected permission request " + permission);
		reply(false);
	});
	isolated.setDisplayMediaRequestHandler((_request, reply) => {
		state.errors.push("Unexpected display media request");
		reply(null);
	});
	isolated.setPermissionCheckHandler = () => undefined;
	isolated.setPermissionRequestHandler = () => undefined;
	isolated.setDisplayMediaRequestHandler = () => undefined;
});
const hook = new EventEmitter();
hook.start = hook.stop = () => undefined;
const id = require.resolve("uiohook-napi");
require.cache[id] = { exports: { uIOhook: hook }, loaded: true, filename: id };

const warn = console.warn;
console.warn = (...args) => {
	if (String(args[0]).includes("Unable to send recording notification"))
		state.errors.push(args.map(String).join(" ").slice(0, 240));
	warn(...args);
};
const originalError = console.error;
console.error = (...args) => {
	state.errors.push(args.map(String).join(" ").slice(0, 240));
	originalError(...args);
};
const spawn = child.spawn;
const allowed = new Set(["ffmpeg", "ffmpeg.ffprobe", "jshow-system-cursors", "jshow-render"]);
function checkTool(file, args) {
	if (
		args.some(
			(arg) =>
				Array.isArray(arg) &&
				arg.some((value) =>
					/^(?:avfoundation|decklink|dshow|x11grab|gdigrab)$/i.test(String(value)),
				),
		)
	) {
		throw new Error("Physical capture disabled");
	}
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
			state.starts++;
			// Model a recorder that has opened its private output but is
			// waiting on an OS dialog and has not reported readiness.
			if (state.waitForReady) {
				state.waitForReady = false;
				delayedPath = config.outputPath;
				writeFileSync(config.outputPath, "unstarted", { flag: "wx" });
				const pending = spawn("/bin/sleep", ["120"], args[1]);
				pending.once("close", (_code, signal) => {
					state.incompleteClosed = signal;
				});
				return pending;
			}
			const recorder = spawn(fixture, ...args);
			const pattern = [];
			state.pattern = pattern;
			createInterface({ input: recorder.stdout }).on("line", (line) => {
				if (line.startsWith("Fixture ")) pattern.push(line);
				else state.events.push(line);
			});
			createInterface({ input: recorder.stderr }).on("line", (line) => {
				if (line.length) state.helperStderr.push(line.slice(0, 256));
			});
			return recorder;
		}
		if (op === "spawn" && name === "jshow-native-cursor-monitor")
			return spawn("/usr/bin/true", [], args[1]);
		checkTool(file, args);
		return launch.call(child, file, ...args);
	};
	// Preserve the stdout/stderr object expected by the media validator.
	if (launch[promisify.custom])
		child[op][promisify.custom] = async (file, ...args) => {
			// Avoid activating other apps to bring this test's editor to front.
			if (path.basename(file) === "osascript") return { stdout: "", stderr: "" };
			checkTool(file, args);
			return launch[promisify.custom].call(child, file, ...args);
		};
}
require("node:module").syncBuiltinESMExports();
require(path.join(root, "dist-electron", "main.cjs"));
