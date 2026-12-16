// Pin the source archive as well as the tag. Matches the source distributed
// alongside the macOS CLI. The Windows prebuilt zip has its own digest.
export const whisperVersion = "v1.8.4";
export const whisperSourceSha256 =
	"b26f30e52c095ccb75da40b168437736605eb280de57381887bf9e2b65f31e66";
export const whisperSourceUrl = `https://github.com/ggml-org/whisper.cpp/archive/refs/tags/${whisperVersion}.tar.gz`;
