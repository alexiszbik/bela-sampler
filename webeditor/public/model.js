// Program data: the JSON layout read by src/program/ProgramJson.cpp.

export const options = {
	mode: ['poly', 'mono', 'gate'],
	bus: ['master', 'sample', 'kick', 'snare', 'toms', 'hats'],
	dispatch: ['front', 'rear', 'sideLeft', 'sideRight', 'all', 'random', 'forward', 'backward'],
	group: ['', 'A', 'B', 'C', 'D'],
	playmode: ['normal', 'granular'],
};

const defaults = {
	sample: '', mode: 'poly', volume: 0, pitch: 0, pan: 0, reversed: 0, playmode: 'normal', granularSpeed: 1, tempoAdapt: false,
	muteGroup: '', bus: 'master', dispatch: 'front', dispatchGroup: '', notesToStop: [],
};
const floatKeys = new Set(['volume', 'pitch', 'pan', 'granularSpeed']);

export const kDefaultTempo = 120;
export const kBeatsPerBar = 4;
// Tempo of a program file in BPM; files written before the tempo existed get the default.
export const tempoFromJson = data => (Number.isFinite(data.tempo) && data.tempo > 0 ? data.tempo : kDefaultTempo);

export const isRef = layer => layer.refPc !== undefined;
export const newLayer = (midiNote, sample = '') => ({ ...defaults, notesToStop: [], midiNote, sample });

// One flat list of layers, every field filled in.
export function fromJson(data) {
	return data.slots.flatMap(slot => slot.layers.map(layer => {
		if (isRef(layer)) return { midiNote: slot.midiNote, refPc: layer.refPc, refMidiNote: layer.refMidiNote ?? 0 };
		const full = { ...newLayer(slot.midiNote), ...layer };
		full.notesToStop = [...full.notesToStop];
		full.bus = typeof full.bus === 'number' ? options.bus[full.bus] : full.bus.toLowerCase();
		return full;
	}));
}

export function sortByNote(layers) {
	layers.sort((a, b) => a.midiNote - b.midiNote);
}

function layerEntries(layer) {
	if (isRef(layer)) return [['refPc', layer.refPc], ['refMidiNote', layer.refMidiNote]];
	return Object.keys(defaults).filter(key => {
		if (key === 'mode') return true;
		if (key === 'playmode' || key === 'granularSpeed') return layer.playmode === 'granular';
		if (key === 'notesToStop') return layer.notesToStop.length > 0;
		return layer[key] !== defaults[key];
	}).map(key => [key, layer[key]]);
}

function formatValue(key, value) {
	if (key === 'notesToStop') return `[${value.join(', ')}]`;
	return floatKeys.has(key) && Number.isInteger(value) ? value.toFixed(1) : JSON.stringify(value);
}

// Notes typed as "40, 41 42": kept in range, unique and sorted.
export function parseNotesToStop(text) {
	const notes = (text.match(/\d+/g) ?? []).map(Number).filter(note => note <= 127);
	return [...new Set(notes)].sort((a, b) => a - b);
}

export function toJsonText(layers, tempo = kDefaultTempo) {
	const notes = [...new Set(layers.map(layer => layer.midiNote))];
	const slots = notes.map(note => {
		const blocks = layers.filter(layer => layer.midiNote === note).map(layer => {
			const lines = layerEntries(layer).map(([key, value]) => `          "${key}": ${formatValue(key, value)}`);
			return `        {\n${lines.join(',\n')}\n        }`;
		});
		return `    {\n      "midiNote": ${note},\n      "layers": [\n${blocks.join(',\n')}\n      ]\n    }`;
	});
	return `{\n  "tempo": ${tempo},\n  "slots": [\n${slots.join(',\n')}\n  ]\n}`.replaceAll('\n', '\r\n');
}

// The C++ parser rejects the whole file in these cases.
export function validate(layers) {
	if (!layers.length) return 'A program must contain at least one layer';
	const empty = layers.find(layer => !isRef(layer) && !layer.sample && !layer.muteGroup && !layer.notesToStop.length);
	if (empty) return `Note ${empty.midiNote}: needs a sample, a mute group or a stop list`;
	return null;
}

// Follow refs to the first real layer, or null.
export function resolveLayer(layer, programs) {
	for (let pass = 0; layer && isRef(layer); pass++) {
		if (pass === 8) return null;
		const { refPc, refMidiNote } = layer;
		layer = programs.find(program => program.pc === refPc)?.layers.find(other => other.midiNote === refMidiNote);
	}
	return layer ?? null;
}

const noteNames = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const noteName = note => noteNames[note % 12] + (Math.floor(note / 12) - 2);

// --- Header of note constants for GigaSeq ---

const lower = text => text.replace(/[A-Z]/g, letter => letter.toLowerCase());
const capitalize = text => lower(text).replace(/^[a-z]/, letter => letter.toUpperCase());
const stem = path => path.slice(path.lastIndexOf('/') + 1).replace(/\.[^.]*$/, '');

function identifier(samplePath) {
	const [first = '', ...others] = stem(samplePath).split(/[_\- ]/).filter(Boolean);
	const camel = lower(first) + others.map(capitalize).join('');
	const clean = (/^\d/.test(camel) ? `n${camel}` : camel).replace(/[^A-Za-z0-9_]/g, '');
	if (!clean) return 'sample';
	return /^\d/.test(clean) ? `n${clean}` : clean;
}

export const headerNamespace = programName => capitalize(programName) || 'Program';
export const headerFileName = programName => `${headerNamespace(programName)}Samples.h`;

// Name of a layer without sample, from what it does: muteA, stop40_41.
function actionIdentifier(layer) {
	if (layer.muteGroup) return `mute${layer.muteGroup}`;
	if (layer.notesToStop.length) return `stop${layer.notesToStop.join('_')}`;
	return null;
}

// One constant per layer, also for the layers without sample. null when there is nothing to export.
export function toHeaderText(program, programs) {
	const used = new Map();
	const lines = program.layers.flatMap(layer => {
		const real = resolveLayer(layer, programs);
		const base = real && (real.sample ? identifier(real.sample) : actionIdentifier(real));
		if (!base) return [];
		const count = (used.get(base) ?? 0) + 1;
		used.set(base, count);
		return [`constexpr uint8_t ${count === 1 ? base : base + count} = ${layer.midiNote};\n\n`];
	});
	if (!lines.length) return null;
	// CRLF like the headers already in GigaSeq, so that git only shows the lines that changed.
	return `#pragma once\n\n#include <cstdint>\n\nnamespace ${headerNamespace(program.name)} {\n\n${lines.join('')}}\n`.replaceAll('\n', '\r\n');
}

// --- New program from a folder of samples ---

export const kFirstNote = 36;
export const kNewProgramVolume = 6;
const audioFile = /\.(wav|aiff?|mp3|flac|ogg|m4a)$/i;

// Audio files directly in the folder, in natural order, one per name (the WAV when there are several formats).
// names: file names; returns indexes into names.
export function pickFolderSamples(names) {
	const byStem = new Map();
	names.forEach((name, index) => {
		if (name.startsWith('.') || !audioFile.test(name)) return;
		const key = stem(name).toLowerCase();
		if (!byStem.has(key) || (/\.wav$/i.test(name) && !/\.wav$/i.test(names[byStem.get(key)]))) byStem.set(key, index);
	});
	return [...byStem.values()]
		.sort((a, b) => names[a].localeCompare(names[b], undefined, { numeric: true, sensitivity: 'base' }))
		.slice(0, 127 - kFirstNote + 1);
}

export const newProgramLayers = samplePaths => samplePaths.map((path, i) => ({ ...newLayer(kFirstNote + i, path), volume: kNewProgramVolume }));
