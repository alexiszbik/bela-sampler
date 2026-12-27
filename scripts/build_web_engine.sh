#!/bin/bash
# Compile src/ to WebAssembly for the web editor. Does nothing when it is already up to date.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/webeditor/public/engine"
DR_LIBS="$ROOT/headless/build/_deps/dr_libs-src"
cd "$ROOT"

if [ -f "$OUT/engine.wasm" ] && [ -f "$OUT/engine.js" ] \
	&& [ -z "$(find src platform webeditor/engine scripts/build_web_engine.sh -type f ! -name .DS_Store -newer "$OUT/engine.wasm" | head -1)" ]; then
	exit 0
fi

command -v emcc >/dev/null || { echo "emcc not found. Install it with: brew install emscripten" >&2; exit 1; }
[ -f "$DR_LIBS/dr_wav.h" ] || { echo "dr_wav.h not found. Run ./scripts/install_local_deps.sh first." >&2; exit 1; }

INCLUDES=(-Iplatform -I"$DR_LIBS")
while IFS= read -r dir; do INCLUDES+=("-I$dir"); done < <(find src -type d)
SOURCES=(webeditor/engine/WebEngine.cpp platform/SamplerLog.cpp)
# MidiInput.cpp is the only source that needs the Bela
while IFS= read -r file; do SOURCES+=("$file"); done < <(find src -name '*.cpp' ! -name MidiInput.cpp | sort)

echo "→ Building the audio engine for the web editor..."
mkdir -p "$OUT"
em++ -std=c++17 -O3 -DSAMPLER_HEADLESS=1 "${INCLUDES[@]}" "${SOURCES[@]}" -o "$OUT/engine.js" \
	-sMODULARIZE -sEXPORT_ES6 -sENVIRONMENT=web,worker,node -sALLOW_MEMORY_GROWTH -sFORCE_FILESYSTEM -sINCOMING_MODULE_JS_API=wasmBinary,locateFile \
	-sEXPORTED_RUNTIME_METHODS=ccall,FS,HEAPF32
