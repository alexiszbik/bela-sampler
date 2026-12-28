// Plays the layers with the audio engine of the board, see worklet.js.
import { renderEdit } from './edit.js';
import { toJsonText } from './model.js';
import { writeWav } from './wav.js';

export const outputNames = ['Kick', 'Snare', 'Toms', 'Hats', 'Front L', 'Front R', 'Rear R', 'Rear L'];

let context = null;
let node = null; // Promise of the worklet node
let voice = null; // What is being played, to draw the playhead
let levels = outputNames.map(() => 0);
let sentProgram = null;
const sentSamples = new Map(); // path -> key of the content the engine has
let onError = () => {};

export const setErrorHandler = handler => { onError = handler; };

export function audioContext() {
	// Same rate as the board
	context ??= new AudioContext({ sampleRate: 44100, latencyHint: 'interactive' });
	return context;
}

async function createNode() {
	const ctx = audioContext();
	const response = await fetch('/engine/engine.wasm');
	if (!response.ok) throw new Error('Audio engine not found: run ./scripts/build_web_engine.sh, then reload the page');
	const wasm = await response.arrayBuffer();
	await ctx.audioWorklet.addModule('/worklet.js');
	const worklet = new AudioWorkletNode(ctx, 'sampler-engine', { numberOfInputs: 0, outputChannelCount: [2], processorOptions: { wasm } });
	await new Promise((resolve, reject) => {
		worklet.port.onmessage = ({ data }) => {
			if (data.peaks) levels = [...data.peaks];
			else if (data.ready) resolve();
			else {
				// Send everything again next time
				sentSamples.clear();
				sentProgram = null;
				reject(new Error(data.error));
				onError(data.error);
			}
		};
	});
	worklet.connect(ctx.destination);
	return worklet;
}

export function prepare() {
	node ??= createNode().catch(error => { node = null; throw error; });
	return node;
}

export function stop() {
	if (!voice) return;
	voice = null;
	node.then(worklet => worklet.port.postMessage({ stop: true }));
}

// The engine always starts at the beginning of a sample (at the end when reversed): move the audio to start elsewhere.
export function startFrom(channels, position, { mode, reversed }) {
	const split = reversed ? position + 1 : position;
	return channels.map(data => {
		const before = data.subarray(0, split);
		const after = data.subarray(split);
		if (mode !== 'gate') return reversed ? before : after;
		const out = new Float32Array(data.length);
		out.set(after);
		out.set(before, after.length);
		return out;
	});
}

// layers: the program without references, ordered by note. samples: Map path -> { wav, edit, version }.
// owner: identifies the layer for isPlaying. from: optional start position in the source sample.
export async function play(layers, tempo, index, samples, owner, from = null) {
	const worklet = await prepare();
	const layer = layers[index];
	const { wav, edit } = samples.get(layer.sample);
	const length = edit.end - edit.start;
	const start = from === null ? null : Math.max(0, Math.min(length - 1, Math.round(from - edit.start)));

	const clear = [...sentSamples.keys()].some(path => !samples.has(path));
	if (clear) sentSamples.clear();
	const changed = [];
	let isNew = clear;
	for (const [path, sample] of samples) {
		const startHere = path === layer.sample ? start : null;
		const key = JSON.stringify([sample.version, sample.edit, startHere, startHere === null ? null : [layer.mode, layer.reversed]]);
		if (sentSamples.get(path) === key) continue;
		isNew ||= !sentSamples.has(path);
		sentSamples.set(path, key);
		let channels = renderEdit(sample.wav.channels, sample.edit);
		if (startHere !== null) channels = startFrom(channels, startHere, layer);
		changed.push({ name: path, bytes: writeWav({ ...sample.wav, channels }) });
	}
	// Loading the program again restarts the random, forward and backward dispatch: only when needed.
	const text = toJsonText(layers, tempo);
	const program = isNew || text !== sentProgram ? text : null;
	sentProgram = text;

	context.resume();
	worklet.port.postMessage({ clear, samples: changed, program, index }, changed.map(({ bytes }) => bytes));

	const reversed = Boolean(layer.reversed);
	voice = {
		owner, length, reversed, start: edit.start, loop: layer.mode === 'gate', time: context.currentTime,
		offset: start === null ? 0 : reversed ? length - 1 - start : start,
		speed: (layer.playmode === 'granular' ? layer.granularSpeed : 2 ** (layer.pitch / 12)) * wav.sampleRate,
	};
}

function offsetNow() {
	if (!voice) return null;
	const offset = voice.offset + (context.currentTime - voice.time) * voice.speed;
	if (voice.loop) return offset % voice.length;
	return offset < voice.length ? offset : null;
}

export const isPlaying = owner => offsetNow() !== null && (!owner || voice.owner === owner);

// Playhead position in the source sample, or null.
export function playhead() {
	const offset = offsetNow();
	return offset === null ? null : voice.start + (voice.reversed ? voice.length - offset : offset);
}

// Peak of each output of the board, 1 is full scale.
export const outputLevels = () => levels;
