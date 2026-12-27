#!/bin/bash
# Start the web editor for program/ and samplesfolder/ and open it in the browser.
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
"$ROOT/scripts/build_web_engine.sh" || echo "The editor will start without sound." >&2
exec node "$ROOT/webeditor/server.js" --open
