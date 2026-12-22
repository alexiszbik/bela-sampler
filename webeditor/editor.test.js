import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseWav, writeWav } from './public/wav.js';
import { clampEdit, defaultEdit, findSound, renderEdit, renderGranular } from './public/edit.js';
import { fromJson, headerFileName, kDefaultTempo, newProgramLayers, parseNotesToStop, pickFolderSamples, tempoFromJson, toHeaderText, toJsonText, validate } from './public/model.js';
import { outputGains, resolveQuad } from './public/routing.js';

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

test('granular speed changes the length, not the level', () => {
	const [out] = renderGranular([new Float32Array(44100).fill(0.5)], 44100, 1, 1, false);
	assert.ok(Math.abs(out[20000] - 0.5) < 1e-3);
	assert.ok(renderGranular([new Float32Array(44100)], 44100, 0.5, 1, false)[0].length > 88200);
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

test('outputs of a layer', () => {
	const layer = fields => ({ volume: 0, pan: 0, bus: 'master', dispatch: 'front', dispatchGroup: '', ...fields });
	const outputs = (fields, isMono) => {
		const item = layer(fields);
		return outputGains(item, isMono, resolveQuad(item, isMono, () => 0)).map(({ output, side }) => `${output + 1}${'LR'[side]}`).join(' ');
	};
	assert.equal(outputs({ bus: 'snare', dispatch: 'rear' }, false), '2L');
	assert.equal(outputs({}, false), '5L 6R');
	assert.equal(outputs({ bus: 'sample', dispatch: 'rear' }, true), '7L 8L');
	assert.equal(outputs({ dispatch: 'sideLeft' }, false), '5L 8R');
	assert.equal(outputs({ dispatch: 'sideRight' }, false), '6L 7R');
	assert.equal(outputs({ dispatch: 'all' }, false), '5L 6R 7L 8R');
	assert.equal(outputs({ dispatch: 'all' }, true), '5L 6L 7L 8L');
	assert.deepEqual([1, 2, 3, 4, 5].map(() => outputs({ dispatch: 'forward', dispatchGroup: 'A' }, true)), ['5L', '6L', '7L', '8L', '5L']);
	assert.deepEqual([1, 2].map(() => outputs({ dispatch: 'backward', dispatchGroup: 'B' }, false)), ['8L 5R', '7L 8R']);
	assert.equal(outputs({ dispatch: 'random', dispatchGroup: 'C' }, true), '6L');
	const [left, right] = outputGains(layer({ volume: 6, pan: 50 }), false, [0, 1]);
	assert.ok(Math.abs(left.gain - 10 ** 0.3 * 0.25 * 0.501) < 1e-9 && Math.abs(right.gain - 10 ** 0.3 * 0.501) < 1e-9);
});
