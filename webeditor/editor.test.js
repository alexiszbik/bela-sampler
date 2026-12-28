import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseWav, writeWav } from './public/wav.js';
import { clampEdit, defaultEdit, findSound, renderEdit } from './public/edit.js';
import { fromJson, headerFileName, kDefaultTempo, newProgramLayers, parseNotesToStop, pickFolderSamples, tempoFromJson, toHeaderText, toJsonText, validate } from './public/model.js';
import { gridStep, snapToGrid } from './public/waveform.js';
import { startFrom } from './public/player.js';

const programDir = new URL('../program/', import.meta.url);

test('programs are rewritten byte for byte', () => {
	for (const name of fs.readdirSync(programDir)) {
		if (!name.endsWith('.json') || name === 'program_map.json') continue;
		const text = fs.readFileSync(new URL(name, programDir), 'utf8');
		const data = JSON.parse(text);
		const layers = fromJson(data);
		assert.ok(Number.isFinite(data.tempo), `${name} has a tempo`);
		assert.equal(validate(layers), null);
		assert.equal(toJsonText(layers, tempoFromJson(data)), text, name);
	}
});

test('the tempo is written, with a default for files that have none', () => {
	const slots = [{ midiNote: 36, layers: [{ sample: 'a.wav', mode: 'poly' }] }];
	assert.equal(tempoFromJson({ slots }), kDefaultTempo);
	assert.equal(tempoFromJson({ tempo: 0, slots }), kDefaultTempo);
	assert.equal(tempoFromJson({ tempo: 127.5, slots }), 127.5);
	assert.equal(JSON.parse(toJsonText(fromJson({ slots }), 127.5)).tempo, 127.5);
	assert.ok(toJsonText(fromJson({ slots }), 140).startsWith('{\r\n  "tempo": 140,\r\n  "slots": ['));
});

test('stop lists are kept, also on a layer without sample', () => {
	const slots = [{ midiNote: 36, layers: [{ mode: 'poly', notesToStop: [40, 41] }, { sample: 'a.wav', mode: 'mono' }] }];
	const layers = fromJson({ slots });
	assert.equal(validate(layers), null);
	assert.deepEqual(layers[1].notesToStop, []);
	assert.match(toJsonText(layers), /"notesToStop": \[40, 41\]/);
	assert.deepEqual(JSON.parse(toJsonText(layers)).slots, slots);
	assert.deepEqual(parseNotesToStop('41, 40 41 x 200'), [40, 41]);
	assert.match(validate(fromJson({ slots: [{ midiNote: 36, layers: [{ mode: 'poly' }] }] })), /stop/);
});

test('tempoAdapt is only written when it is on', () => {
	const text = tempoAdapt => toJsonText(fromJson({ slots: [{ midiNote: 36, layers: [{ sample: 'a.wav', mode: 'poly', tempoAdapt }] }] }));
	assert.equal(JSON.parse(text(true)).slots[0].layers[0].tempoAdapt, true);
	assert.ok(!text(false).includes('tempoAdapt'));
});

test('WAV round trip is lossless', () => {
	for (const bits of [16, 24, 32]) {
		const scale = bits === 24 ? 0x800000 : 0x8000;
		const channels = [Float32Array.of(0, -1, 0.5, (scale - 1) / scale), Float32Array.of(-0.25, 1 / scale, -1 / scale, 0)];
		const wav = parseWav(writeWav({ channels, sampleRate: 44100, bits }));
		assert.deepEqual(wav, { channels, sampleRate: 44100, bits, length: 4 });
	}
});

test('trim, fades and normalize', () => {
	const data = new Float32Array(44100);
	data.fill(0.25, 10000, 20000);
	const sound = findSound([data], 44100, -60);
	assert.deepEqual(sound, { start: 10000 - 44, end: 20000 + 441 });
	assert.equal(findSound([new Float32Array(10)], 44100, -60), null);

	const edit = { ...defaultEdit(44100), start: 10000, end: 20000, fadeIn: 100, fadeOut: 100, normalize: true, targetDb: 0 };
	const [out] = renderEdit([data], clampEdit(edit, 44100));
	assert.equal(out.length, 10000);
	assert.equal(out[0], 0);
	assert.equal(out.at(-1), 0);
	assert.equal(out[5000], 1);
	assert.ok(Math.abs(out[50] - 0.5) < 1e-6);
});

test('header export: one constant per layer, also without sample', () => {
	const layers = fromJson({ slots: [
		{ midiNote: 36, layers: [{ sample: 'bibimbap/BBB_kick-hi 2.WAV', mode: 'poly' }, { mode: 'poly', notesToStop: [40] }] },
		{ midiNote: 37, layers: [{ sample: 'other/bbb_KICK_hi_2.wav', mode: 'poly' }] },
		{ midiNote: 38, layers: [{ sample: '808 snare.wav', mode: 'poly' }] },
		{ midiNote: 39, layers: [{ refPc: 3, refMidiNote: 50 }] },
		{ midiNote: 40, layers: [{ mode: 'mono', muteGroup: 'B' }] },
		{ midiNote: 41, layers: [{ mode: 'mono', muteGroup: 'B', notesToStop: [36, 37] }] },
	] });
	const other = { pc: 3, layers: fromJson({ slots: [{ midiNote: 50, layers: [{ sample: 'x/Ride.wav', mode: 'poly' }] }] }) };
	const program = { pc: 0, name: 'loveRiot', layers };
	assert.equal(headerFileName(program.name), 'LoveriotSamples.h');
	assert.equal(toHeaderText(program, [program, other]), ('#pragma once\n\n#include <cstdint>\n\nnamespace Loveriot {\n\n'
		+ 'constexpr uint8_t bbbKickHi2 = 36;\n\nconstexpr uint8_t stop40 = 36;\n\nconstexpr uint8_t bbbKickHi22 = 37;\n\nconstexpr uint8_t n808Snare = 38;\n\n'
		+ 'constexpr uint8_t ride = 39;\n\nconstexpr uint8_t muteB = 40;\n\nconstexpr uint8_t muteB2 = 41;\n\n}\n').replaceAll('\n', '\r\n'));
	assert.equal(toHeaderText({ name: 'a', layers: [] }, []), null);
});

test('new program: one layer per sample from note 36, at +6 dB', () => {
	const names = ['b10.wav', '.hidden.wav', 'b2.WAV', 'notes.txt', 'tom.mp3', 'TOM.wav', 'a.aif'];
	assert.deepEqual(pickFolderSamples(names).map(i => names[i]), ['a.aif', 'b2.WAV', 'b10.wav', 'TOM.wav']);
	const layers = newProgramLayers(['kit/a.wav', 'kit/b.wav']);
	assert.deepEqual(layers.map(layer => [layer.midiNote, layer.sample, layer.volume]), [[36, 'kit/a.wav', 6], [37, 'kit/b.wav', 6]]);
	assert.equal(validate(layers), null);
	assert.deepEqual(JSON.parse(toJsonText(layers)).slots[1], { midiNote: 37, layers: [{ sample: 'kit/b.wav', mode: 'poly', volume: 6 }] });
});

test('snap to the visible grid', () => {
	assert.deepEqual([1, 3, 6, 20, 28, 56, 500, 9999].map(width => gridStep(width, 4)), [8, 4, 1, 1, 0.5, 0.25, 0.0625, 0.0625]);
	assert.equal(snapToGrid(1240, 100, 500, 10000), 1100);
	assert.equal(snapToGrid(1360, 100, 500, 10000), 1600);
	assert.equal(snapToGrid(20, 300, 500, 10000), 0); // Start of the file
	assert.equal(snapToGrid(9950, 100, 500, 10000), 10000); // End of the file
});

test('starting elsewhere in a sample', () => {
	const from = (mode, reversed) => [...startFrom([new Float32Array([0, 1, 2, 3])], 1, { mode, reversed })[0]];
	assert.deepEqual(from('poly', 0), [1, 2, 3]);
	assert.deepEqual(from('poly', 1), [0, 1]); // Read backwards: 1, 0
	assert.deepEqual(from('gate', 0), [1, 2, 3, 0]);
	assert.deepEqual(from('gate', 1), [2, 3, 0, 1]); // Read backwards: 1, 0, 3, 2
});

// Needs ./scripts/build_web_engine.sh
const wasmFile = new URL('./public/engine/engine.wasm', import.meta.url);
test('the C++ engine sends a layer to the expected outputs', { skip: !fs.existsSync(wasmFile) }, async () => {
	const { createHost } = await import('./public/engine-host.js');
	const host = await createHost(fs.readFileSync(wasmFile), 44100);
	const wav = count => writeWav({ channels: Array.from({ length: count }, () => new Float32Array(4410).fill(0.5)), sampleRate: 44100, bits: 16 });
	const samples = [{ name: 'k/mono.wav', bytes: wav(1) }, { name: 'k/stereo.wav', bytes: wav(2) }];
	const outputs = fields => {
		const layer = { mode: 'poly', ...fields };
		host.load({ clear: true, samples, program: toJsonText(fromJson({ slots: [{ midiNote: 36, layers: [layer] }] })) });
		host.playSlot(0);
		const frame = host.process(128).slice(100 * 8, 101 * 8);
		return [...frame].map(value => Number(value.toFixed(3))).join(' ');
	};
	assert.equal(outputs({ sample: 'k/stereo.wav' }), '0 0 0 0 0.25 0.25 0 0');
	assert.equal(outputs({ sample: 'k/stereo.wav', dispatch: 'rear' }), '0 0 0 0 0 0 0.25 0.25');
	assert.equal(outputs({ sample: 'k/mono.wav', dispatch: 'all' }), '0 0 0 0 0.5 0.5 0.5 0.5');
	// 1 s ramp at 100 BPM: its level tells how far it was read. The tempo changes to 150 BPM after half a second.
	const ramp = Float32Array.from({ length: 44100 }, (_, i) => i / 44100);
	const readAfter = fields => {
		const program = toJsonText(fromJson({ slots: [{ midiNote: 36, layers: [{ sample: 'k/ramp.wav', mode: 'poly', ...fields }] }] }), 100);
		host.load({ clear: true, samples: [{ name: 'k/ramp.wav', bytes: writeWav({ channels: [ramp], sampleRate: 44100, bits: 16 }) }], program });
		host.setTempo(100);
		host.playSlot(0);
		for (let block = 0; block < 172; block++) host.process(128);
		host.setTempo(150);
		for (let block = 0; block < 68; block++) host.process(128);
		return host.process(128)[4] / 0.501;
	};
	const steady = 240 * 128 / 44100;
	const adapted = (172 + 68 * 1.5) * 128 / 44100;
	assert.ok(Math.abs(readAfter({}) - steady) < 0.001);
	assert.ok(Math.abs(readAfter({ tempoAdapt: true }) - adapted) < 0.001);
	assert.ok(Math.abs(readAfter({ playmode: 'granular' }) - steady) < 0.03);
	assert.ok(Math.abs(readAfter({ playmode: 'granular', tempoAdapt: true }) - adapted) < 0.05);

	// A slowed down tone keeps its level, whatever the speed
	const tone = Float32Array.from({ length: 44100 }, (_, i) => 0.5 * Math.sin(2 * Math.PI * 220 * i / 44100));
	for (const granularSpeed of [0.25, 0.5, 1, 1.5]) {
		const program = toJsonText(fromJson({ slots: [{ midiNote: 36, layers: [{ sample: 'k/tone.wav', mode: 'gate', playmode: 'granular', granularSpeed }] }] }));
		host.load({ clear: true, samples: [{ name: 'k/tone.wav', bytes: writeWav({ channels: [tone], sampleRate: 44100, bits: 16 }) }], program });
		host.playSlot(0);
		for (let block = 0; block < 60; block++) {
			let peak = 0;
			for (let i = 0; i < 4; i++) peak = Math.max(peak, ...host.process(128).map(Math.abs));
			assert.ok(peak > 0.22 && peak < 0.26, `speed ${granularSpeed}, block ${block}: ${peak}`);
		}
	}

	host.stop();
	assert.ok(host.process(128).every(value => value === 0));
	assert.throws(() => host.load({ clear: false, samples: [{ name: 'bad', bytes: new ArrayBuffer(10) }], program: null }));
});
