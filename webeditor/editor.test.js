import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseWav, writeWav } from './public/wav.js';
import { clampEdit, defaultEdit, findSound, renderEdit, renderGranular } from './public/edit.js';
import { fromJson, parseNotesToStop, toJsonText, validate } from './public/model.js';

const programDir = new URL('../program/', import.meta.url);

test('programs are rewritten byte for byte', () => {
	for (const name of fs.readdirSync(programDir)) {
		if (!name.endsWith('.json') || name === 'program_map.json') continue;
		const text = fs.readFileSync(new URL(name, programDir), 'utf8');
		const layers = fromJson(JSON.parse(text));
		assert.equal(validate(layers), null);
		assert.equal(toJsonText(layers), text, name);
	}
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
