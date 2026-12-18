// Program data: same JSON layout as juce/platform/ProgramWriter.cpp.

export const options = {
	mode: ['poly', 'mono', 'gate'],
	bus: ['master', 'sample', 'kick', 'snare', 'toms', 'hats'],
	dispatch: ['front', 'rear', 'sideLeft', 'sideRight', 'all', 'random', 'forward', 'backward'],
	group: ['', 'A', 'B', 'C', 'D'],
	playmode: ['normal', 'granular'],
};

const defaults = {
	sample: '', mode: 'poly', volume: 0, pitch: 0, pan: 0, reversed: 0, playmode: 'normal', granularSpeed: 1,
	muteGroup: '', bus: 'master', dispatch: 'front', dispatchGroup: '', notesToStop: [],
};
const floatKeys = new Set(['volume', 'pitch', 'pan', 'granularSpeed']);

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

export function toJsonText(layers) {
	const notes = [...new Set(layers.map(layer => layer.midiNote))];
	const slots = notes.map(note => {
		const blocks = layers.filter(layer => layer.midiNote === note).map(layer => {
			const lines = layerEntries(layer).map(([key, value]) => `          "${key}": ${formatValue(key, value)}`);
			return `        {\n${lines.join(',\n')}\n        }`;
		});
		return `    {\n      "midiNote": ${note},\n      "layers": [\n${blocks.join(',\n')}\n      ]\n    }`;
	});
	return `{\n  "slots": [\n${slots.join(',\n')}\n  ]\n}`.replaceAll('\n', '\r\n');
}

// The C++ parser rejects the whole file in these cases.
export function validate(layers) {
	if (!layers.length) return 'Un programme doit contenir au moins un layer';
	const empty = layers.find(layer => !isRef(layer) && !layer.sample && !layer.muteGroup && !layer.notesToStop.length);
	if (empty) return `Note ${empty.midiNote} : il faut un sample, un mute group ou une liste de stop`;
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
