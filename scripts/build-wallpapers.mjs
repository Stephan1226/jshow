// jshow's original procedural backgrounds. Filenames are stable project
// keys inherited from previous editors. No input photos, fonts or OS art.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import ffmpeg from "ffmpeg-static";
import { guardPlaywright } from "./fixtures/desktop-access.mjs";

guardPlaywright();

// Sky, light, middle ground, accent, foreground and deep shadow.
const scenes = [
	["golden-gate-day-no-vignette.png", "harbor", "6fbac6 f9e8b9 b4bbb2 ef754f 367883 143954"],
	["windows-11-bloom.jpg", "shell", "c7f0fc 91cdf3 4b8fe2 6654d7 122d87 08114c"],
	["tahoe-light.jpg", "surf", "e7f6ee c3efe2 79d0c2 46aab1 197a8a 103e58"],
	["tahoe-dark.jpg", "surf", "0d1c36 31687d 37a4a2 216b7d 0d415b 07132a"],
	["macos-hello-black.jpg", "orbit", "1f203e fea06f f26361 b2427e 421951 090c17"],
	["ipad-17-dark.jpg", "steps", "5a4d8c f99078 b75989 653975 312858 131933"],
	["jshow-hero.png", "arch", "073740 fbeaca ff965c 9adbc8 26999d 08405a"],
	["sequoia-blue.jpg", "peaks", "77a7e6 fcead1 b4cdde 708fba 42578b 162246"],
	["sequoia-blue-orange.jpg", "arch", "20335c f5dab0 ff874c 60acd5 356ab3 182c68"],
	["ventura.jpg", "shell", "f9e5c4 f4b284 eb756f c34d77 773475 431f64"],
	["sonoma-clouds.jpg", "mist", "7f95ce e6e6ff eccfd4 a895dd 8585c7 484e9a"],
	["sonoma-light.jpg", "peaks", "86cabc fff0be c8d79f 90b682 4d8e78 255968"],
	["sonoma-dark.jpg", "peaks", "111c31 89b8b8 456885 284568 182944 0a1526"],
	["glassmorphism-4.jpg", "steps", "c1bbf8 f4ddea eeaacf bd8cca 8774c1 5557a4"],
	["energy-19.jpg", "orbit", "251b57 ffc069 ff9461 e85a71 9c4588 341758"],
	["wallpaper3.jpg", "harbor", "9883ce ffd2ac c490b1 fba074 6b588f 2a2757"],
	["wallpaper4.jpg", "mist", "91cfc3 f7f7cc f3cbc3 b3a4dc 7992be 534e98"],
	["levels.jpg", "steps", "17687a adede6 51c5b4 268993 12556a 062b44"],
	["wallpaper10.jpg", "orbit", "101c37 7ef9e4 23a8d9 104da2 0e294c 080f23"],
	["ventura-dark.jpg", "shell", "160f2d 774f91 c1578a 713356 421f49 190e2b"],
	["sonoma-evening.jpg", "harbor", "615489 f59473 ce746f fce793 533f70 241e42"],
	["sonoma-horizon.jpg", "peaks", "818cca ffe1bb ffae7b ea786e 9c536e 463454"],
	["energy-17.jpg", "surf", "fff6d8 fdc396 fe936a e8585a 902f59 391444"],
	["cityscape.jpg", "harbor", "17264e 706cab 46598c ff9868 2e396c 121937"],
	["glassmorphism-3.jpg", "shell", "eae1f5 fdc4db e096d2 8277cb 675ab0 393879"],
	["golden-gate.jpg", "harbor", "4a86b8 fbeccf a4bbce e65e49 4b7a93 193956"],
	["ipad-17-light.jpg", "steps", "bbd7f5 fceade ffc4a8 f78a81 bc6286 6f529b"],
	["iridescent-9.jpg", "arch", "8e76dd ffe1d2 ffd5a0 aae9df 7aa1e0 6c69cb"],
	["midnight-8.jpg", "mist", "070d22 194165 1d8486 693978 253558 0c1535"],
	["wallpaper1.jpg", "surf", "d8d9ff b5b0f4 8c84df 6551ae 443489 1e2451"],
	["wallpaper2.jpg", "orbit", "fcdbba fff6cf f88662 cb6273 994976 452a67"],
	["wispysky.mp4", "mist", "699bd2 f2ede4 e8d7e5 b9c6e2 8aa6cf 556fb7"],
];

function draw({ kind, colors, seed, phase = 0, video = false, format }) {
	const c = document.querySelector("canvas");
	const ctx = c.getContext("2d", { alpha: false });
	const r = video ? 1.2 : 2;
	c.width = 1600 * r;
	c.height = 900 * r;
	ctx.scale(r, r);
	const p = colors.split(" ").map((color) => "#" + color);
	let s = seed * 777 + 927;
	const random = () => {
		s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
		return s / 4294967296;
	};
	const { sin, cos, PI } = Math;
	const circle = 2 * PI;
	const gradient = (g, stops) => {
		stops.forEach((color, i) => g.addColorStop(i / (stops.length - 1), color));
		return g;
	};
	const linear = (x, y, u, v, ...stops) => gradient(ctx.createLinearGradient(x, y, u, v), stops);
	const disk = (x, y, radius, color) => {
		ctx.fillStyle = color;
		ctx.beginPath();
		ctx.arc(x, y, radius, 0, circle);
		ctx.fill();
	};
	const halo = (x, y, radius, color, opacity = 1) => {
		ctx.save();
		ctx.globalAlpha = opacity;
		disk(
			x,
			y,
			radius,
			gradient(ctx.createRadialGradient(x, y, 0, x, y, radius), [color, color + "00"]),
		);
		ctx.restore();
	};
	const rect = (x, y, w, h, color) => {
		ctx.fillStyle = color;
		ctx.fillRect(x, y, w, h);
	};
	const back = (...stops) => rect(0, 0, 1600, 900, linear(0, 0, 0, 900, ...stops));
	const shadow = (blur, y, alpha) => {
		ctx.shadowOffsetY = y * r;
		ctx.shadowBlur = blur * r;
		ctx.shadowColor = p[5] + alpha;
	};
	const end = (color, line = "#ffffff3d", width = 1) => {
		ctx.fillStyle = color;
		ctx.fill();
		ctx.shadowColor = "transparent";
		ctx.strokeStyle = line;
		ctx.lineWidth = width;
		ctx.stroke();
	};
	const mark = (x, y, u, v, width, color) => {
		ctx.beginPath();
		ctx.moveTo(x, y);
		ctx.lineTo(u, v);
		ctx.lineWidth = width;
		ctx.strokeStyle = color;
		ctx.stroke();
	};
	back(p[0], p[1]);
	if (kind === "surf") {
		for (let i = 0; i < 8; i++) {
			const h = 64 + i * 127;
			ctx.beginPath();
			ctx.moveTo(-20, h - 184);
			ctx.bezierCurveTo(422, h - 120 + i * 37, 645, h + 383 - i * 32, 1045, h + 122 - i * 24);
			ctx.bezierCurveTo(1300, h - 88 - i * 13, 1330, h - 230, 1620, h - 211);
			ctx.lineTo(1620, 1100);
			ctx.lineTo(-20, 1100);
			ctx.closePath();
			const n = Math.min(5, Math.floor((i + 1) * 0.72));
			shadow(55, -12, "3a");
			end(
				linear(
					80,
					h - 175,
					1610,
					h + 110,
					p[n],
					p[Math.max(0, n - 1)],
					p[n],
					p[Math.min(n + 1, 5)],
				),
				"#ffffff70",
				1.3,
			);
		}
		halo(355, 145, 720, "#ffffff", 0.18);
	} else if (kind === "arch") {
		back(p[0], p[5]);
		for (let i = 0; i < 9; i++) {
			const rad = 1270 - i * 122;
			const x = 1010 + 22 * i,
				y = 1090 - i * 9;
			ctx.beginPath();
			ctx.ellipse(x, y, rad, rad * 0.83, -0.63, 0, circle);
			const n = [5, 4, 3, 1, 2, 3, 4, 5, 0][i];
			shadow(39, -15, "6b");
			end(
				linear(x - rad, y, x + rad, y - rad, p[n], p[n], p[n], p[Math.abs(n - 1)]),
				"#ffffff77",
				1.55,
			);
		}
		halo(300, 60, 1100, p[1], 0.18);
	} else if (kind === "steps") {
		back(p[0], p[5]);
		ctx.save();
		ctx.translate(768, 450);
		ctx.rotate(-0.62);
		for (let i = 0; i < 13; i++) {
			const x = -1650 + i * 204;
			const y = -600 + i * 46;
			const n = [5, 4, 3, 2, 1, 2, 3, 4, 5, 4, 3, 2, 1][i];
			ctx.beginPath();
			ctx.roundRect(x, y - 290, 1550, 1600, 162);
			shadow(56, 21, "62");
			end(
				linear(x - 55, 510, x + 490, -430, p[Math.min(5, n + 1)], p[n], p[n], p[1]),
				"#ffffff50",
				2,
			);
		}
		ctx.restore();
	} else if (kind === "shell") {
		back(p[0], p[4]);
		for (let i = 0; i < 17; i++) {
			const a = -0.68 + i * 0.13;
			ctx.save();
			ctx.translate(835, 740);
			ctx.rotate(a);
			ctx.beginPath();
			ctx.moveTo(-72, 230);
			ctx.bezierCurveTo(-800, -305, -604, -948, -95, -1103);
			ctx.bezierCurveTo(345, -1232, 540, -856, 430, -419);
			ctx.bezierCurveTo(341, -36, 245, 18, -72, 230);
			const j = i % 7;
			shadow(47, 7, "80");
			end(
				linear(-505, -430, 510, -430, p[j < 4 ? 2 : 1], p[3], p[4], p[5], p[2]),
				"#ffffff50",
				1.1,
			);
			ctx.restore();
		}
		halo(880, 420, 420, p[1], 0.21);
	} else if (kind === "orbit") {
		back(p[0], p[5]);
		const x = 1000 + sin(seed * 11) * 300,
			y = 810;
		halo(x + 100, y - 320, 1150, p[2], 0.35);
		for (let i = 0; i < 310; i++) {
			const a = random() * 1600,
				b = random() * 715;
			disk(a, b, random() * 1.3 + 0.35, "#ffffff9a");
		}
		ctx.save();
		ctx.translate(x, y);
		ctx.rotate(-0.31);
		halo(0, 0, 884, p[1], 0.68);
		const planet = gradient(ctx.createRadialGradient(0, 0, 0, 0, 0, 644), [
			p[5],
			p[5],
			p[5],
			p[5],
			p[4],
			p[3],
		]);
		disk(0, 0, 645, planet);
		disk(0, 0, 645, linear(-150, -640, 10, -386, p[1], p[2] + "50", p[5] + "00"));
		ctx.beginPath();
		ctx.arc(0, 0, 644, PI, 2 * PI);
		ctx.strokeStyle = linear(-640, 0, 640, 0, p[1] + "00", p[1], p[1] + "00");
		ctx.lineWidth = 5;
		ctx.stroke();
		for (let i = 0; i < 38; i++) {
			ctx.beginPath();
			ctx.ellipse(0, -124, 1220 + i * 6, 190 + i * 2, 0, 0, PI);
			ctx.lineWidth = i === 19 ? 4 : 1.6;
			ctx.strokeStyle = linear(
				-1350,
				0,
				1380,
				0,
				p[1] + "46",
				p[1] + (i % 5 === 0 ? "d4" : "40"),
				p[2] + "00",
			);
			ctx.stroke();
		}
		ctx.restore();
		const moonX = x < 800 ? 1310 : 310;
		halo(moonX, 190, 66, p[1], 0.25);
		disk(moonX, 190, 8 + random() * 13, p[1]);
	} else if (kind === "mist") {
		const a = phase * circle;
		back(p[0], p[3], p[1]);
		halo(1370 + 120 * cos(a), 247 + 90 * sin(a), 1150, p[2], 0.92);
		halo(420 + 118 * sin(a), 405 + 97 * cos(a), 932, p[4], 0.86);
		halo(249 + 158 * cos(a), 773 + 100 * sin(a), 748, p[1], 0.9);
		for (let i = 0; i < 7; i++) {
			const y = 515 + i * 81;
			ctx.beginPath();
			ctx.moveTo(-180, y + 58 * sin(a + i));
			ctx.bezierCurveTo(
				175,
				y - 240 - 78 * cos(a + i),
				846,
				y + 266 + 110 * cos(a),
				1800,
				y - 325 + 68 * sin(a + i * 0.2),
			);
			ctx.lineTo(1710, 1300);
			ctx.lineTo(-180, 1300);
			ctx.closePath();
			ctx.save();
			ctx.filter = "blur(" + Math.round((20 + i * 3) * r) + "px)";
			ctx.fillStyle = linear(0, y + 38, 1600, y - 166, p[2] + "9f", p[1] + "ad", p[5] + "ca");
			ctx.fill();
			ctx.restore();
		}
	} else {
		const city = kind === "harbor";
		const horizon = 558 + random() * 60;
		const sunX = 300 + random() * 965;
		const sunY = 239 + random() * 146;
		rect(0, 0, 1600, horizon, linear(0, 0, 0, horizon, p[0], p[1]));
		halo(sunX, sunY, 634, p[1], 0.93);
		halo(sunX, sunY, 204, "#fff1cc", 0.46);
		disk(sunX, sunY, 47 + random() * 33, "#fff6da");
		for (let i = 0; i < 5; i++) {
			const a = random() * 9;
			const h = horizon - (4 - i) * 48;
			ctx.beginPath();
			ctx.moveTo(-10, 950);
			for (let x = -10; x < 1620; x += 2) {
				const roughness =
					sin(x * 0.014 + a) +
					sin(x * 0.027 - a) * 0.4 +
					sin(x * 0.059 + a * 4) * 0.21 +
					sin(x * 0.092 + a) * 0.09 +
					random() * 0.09;
				const y =
					h +
					sin(a + x * 0.0038) * 67 +
					cos(x * 0.007 - a) * 31 -
					(city ? 15 : 29) * roughness +
					(city ? 50 : 34) -
					Math.abs(x - 800) * (city ? 0.06 : 0.153);
				ctx.lineTo(x, y);
			}
			ctx.lineTo(1620, 950);
			ctx.closePath();
			ctx.fillStyle = linear(0, h - 152, 0, h + 85, p[i < 2 ? 2 : 4], p[i < 2 ? 1 : 2]);
			ctx.globalAlpha = 0.42 + i * 0.13;
			ctx.fill();
			ctx.globalAlpha = 1;
		}
		rect(0, horizon, 1600, 910 - horizon, linear(0, horizon, 0, 905, p[2], p[4], p[5]));
		for (let i = 0; i < 4200; i++) {
			const t = random();
			const x = random() * 1600;
			const y = horizon + t * 354;
			const lit = Math.abs(x - sunX) < random() * (45 + t * 195);
			rect(x, y, 3 + random() * 45, 0.5 + t * 1.7, lit ? "#ffebc66a" : "#ffffff13");
		}
		if (city) {
			for (let j = 0; j < 3; j++) {
				for (let x = -5; x < 1630; ) {
					const w = 9 + random() * 56;
					const h = (22 + random() ** 2 * 131) * (1 - j * 0.24);
					rect(
						x,
						horizon - h,
						w,
						h,
						linear(0, horizon - h, 0, horizon, p[4], j === 0 ? p[2] : p[5]),
					);
					if (j === 2)
						for (let i = 0; i < (w * h) / 92; i++)
							rect(x + random() * w, horizon - random() * h, 2, 1.2, "#ffdda6a1");
					x += w + 1;
				}
			}
			const towers = [259, 1094];
			const deck = 558;
			const top = 191;
			for (const x of towers) {
				rect(x - 30, deck - 9, 60, 115, p[5]);
				rect(
					x - 18,
					top,
					36,
					deck - top,
					linear(x - 18, top, x + 18, top, p[3], p[3], p[4]),
				);
				rect(x - 8, top - 9, 16, 10, p[1]);
			}
			for (let x = -2; x < 1603; x++) {
				const t = (x - towers[0]) / (towers[1] - towers[0]);
				const y =
					t < 0
						? top + 24 - 1.06 * (x - towers[0])
						: t > 1
							? top + 24 + 0.61 * (x - towers[1])
							: top + 24 + 1060 * t * (1 - t);
				rect(x, y, 1.8, 6, p[3]);
				if (x % 26 === 0) mark(x, y, x, deck, 1.65, p[3]);
			}
			rect(0, deck - 5, 1600, 13, p[5]);
			rect(0, deck - 5, 1600, 4, p[3]);
			for (let i = 0; i < 1600; i += 24) rect(i, deck - 7, 6, 3, "#ffe0ba");
		}
		for (const side of [-1, 1]) {
			ctx.save();
			if (side < 0) {
				ctx.translate(1600, 0);
				ctx.scale(-1, 1);
			}
			const y = 599 + random() * 150;
			ctx.beginPath();
			ctx.moveTo(-20, y);
			ctx.bezierCurveTo(315, y + 45, 290, 851, 830, 916);
			ctx.lineTo(-20, 930);
			ctx.closePath();
			ctx.fillStyle = p[5];
			ctx.fill();
			ctx.restore();
		}
		for (let i = 0; i < 6; i++) {
			const x = 260 + i * 44 + random() * 60,
				y = sunY - 100 + random() * 81;
			ctx.beginPath();
			ctx.moveTo(x - 9, y);
			ctx.quadraticCurveTo(x - 3, y - 1, x, y + 5);
			ctx.quadraticCurveTo(x + 3, y - 1, x + 9, y - 2);
			ctx.strokeStyle = p[5] + "92";
			ctx.lineWidth = 1.4;
			ctx.stroke();
		}
	}
	return c.toDataURL(format, 0.94).split(",")[1];
}

// Complete all drawing before starting the encoder. The fixed eight-second
// sequence fits in memory and an error cannot strand FFmpeg waiting for stdin.
export async function renderWallpapers(page, out, encoder = ffmpeg) {
	await mkdir(out, { recursive: true });
	const stage = await mkdtemp(path.join(out, ".render-"));
	try {
		for (const [seed, [name, kind, colors]] of scenes.entries()) {
			const dest = path.join(stage, name);
			if (name.endsWith(".mp4")) {
				const frames = [];
				for (let i = 0; i < 192; i++) {
					const data = await page.evaluate(draw, {
						kind,
						colors,
						seed,
						phase: i / 192,
						video: true,
						format: "image/jpeg",
					});
					frames.push(Buffer.from(data, "base64"));
				}
				execFileSync(
					encoder,
					[
						"-v",
						"error",
						"-y",
						"-f",
						"image2pipe",
						"-framerate",
						"24",
						"-vcodec",
						"mjpeg",
						"-i",
						"pipe:0",
						"-an",
						"-c:v",
						"libx264",
						"-pix_fmt",
						"yuv420p",
						"-crf",
						"16",
						"-movflags",
						"+faststart",
						dest,
					],
					{
						input: Buffer.concat(frames),
						stdio: ["pipe", "ignore", "inherit"],
						timeout: 120000,
						killSignal: "SIGKILL",
					},
				);
			} else {
				const format = name.endsWith(".png") ? "image/png" : "image/jpeg";
				const data = await page.evaluate(draw, { kind, colors, seed, format });
				await writeFile(dest, Buffer.from(data, "base64"));
			}
		}
		for (const [name] of scenes) await rename(path.join(stage, name), path.join(out, name));
	} finally {
		await rm(stage, { recursive: true, force: true });
	}
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const out = path.resolve(process.argv[2] || "public/wallpapers");
	const browser = await chromium.launch({ args: ["--disable-gpu"] });
	try {
		const page = await browser.newPage();
		await page.setContent("<canvas></canvas>");
		await renderWallpapers(page, out);
		console.log("Created " + scenes.length + " wallpapers in " + out);
	} finally {
		await browser.close();
	}
}
