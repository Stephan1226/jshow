import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// Pin the source archive as well as the tag. Matches the source distributed
// alongside the macOS CLI. The Windows prebuilt zip has its own digest.
export const whisperVersion = "v1.8.4";
export const whisperSourceSha256 =
	"b26f30e52c095ccb75da40b168437736605eb280de57381887bf9e2b65f31e66";
export const whisperSourceUrl = `https://github.com/ggml-org/whisper.cpp/archive/refs/tags/${whisperVersion}.tar.gz`;

export const whisperSourceRevision = "9386f239401074690479731c1e41683fbbeac557";
export const whisperLicenseDigests = {
	LICENSE: "94f29bbed6a22c35b992c5c6ebf0e7c92f13b836b90f36f461c9cf2f0f1d010d",
	"LICENSE-YaRN": "c3ec00ded224ebaaa673373961babc2d79f3081914897f3325cb7927a76234c1",
	"LICENSE-miniaudio": "b0a9515143c7f11214ddbe094d85ce5a66cb6164a9ae1eb7b2eb78ee106c8aad",
	"LICENSE-stb_vorbis": "7169810d8b6cf25c9bc0d1067ecce30bbff74a1ccafdfe37ccbe1ee7849d5c36",
};
export const whisperRecipeSha256 = createHash("sha256")
	.update(readFileSync(new URL("./build-whisper-runtime.mjs", import.meta.url)))
	.update(readFileSync(new URL("./whisper-source.mjs", import.meta.url)))
	.digest("hex");
