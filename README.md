# bela-sampler

Early-stage Bela Gem sampler. Loads WAV files from `samplesfolder/` and plays them in loop.

## Deploy (Bela)

```bash
./scripts/deploy.sh
```

Requires SSH access to the board (`root@bela.local` by default).

If it crashes after a code change, delete the compiled files on the board and rebuild everything:

```bash
./scripts/deploy.sh --clean
```

To see the CPU load while the sampler is running, in another terminal (`q` to quit):

```bash
./scripts/deploy.sh --cpu
```

In order to connect to Bela you can type :

```bash
ssh root@bela.local
```

## Run on the desktop

```bash
./scripts/run_local.sh
```

Press Space to start recording and Space again to stop. Each output of the board goes to its own mono WAV file (44.1 kHz, 16 bits), all the same length, in `recordings/<date>_<time>/`.

Other keys: `r` reloads the samples and the programs, `q` quits (and ends the recording properly).

## Sample editor

Edit the programs and the samples in the browser:

```bash
./scripts/edit.sh
```

This rebuilds the audio engine if needed, starts the server and opens the page.
Writing a sample keeps the previous version in `webeditor/backups/`.

### First time on a new machine

```bash
brew install node emscripten cmake
./scripts/install_local_deps.sh
```

### Audio engine

The sound comes from the same C++ engine as the board (`src/`), compiled to WebAssembly in `webeditor/public/engine/` (generated, not in git).

After a change in `src/` while the editor is open, save your programs, then run this and reload the page:

```bash
./scripts/build_web_engine.sh
```

- It does nothing when the engine is already up to date. To force a full rebuild, delete `webeditor/public/engine/` first.
- If the build fails, `edit.sh` still opens the editor, with the previous engine or without sound.
- New `.cpp` files in `src/` are picked up automatically. For the headless sampler, add them to `headless/CMakeLists.txt`.

### Interface

The JS in `webeditor/public/` has no build step: edit a file and reload the page.

Run the tests with:

```bash
cd webeditor && npm test
```
