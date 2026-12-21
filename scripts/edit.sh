#!/bin/bash
# Start the web editor for program/ and samplesfolder/ and open it in the browser.
exec node "$(cd "$(dirname "$0")/.." && pwd)/webeditor/server.js" --open
