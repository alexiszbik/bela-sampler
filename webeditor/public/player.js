// Single preview voice, same gains as SamplerPreviewEngine / SamplerVoice in stereo.
import { dbToGain, renderEdit, renderGranular } from './edit.js';

let context = null;
let voice = null;

export function audioContext() {
	context ??= new AudioContext({ sampleRate: 44100, latencyHint: 'interactive' });
	return context;
}

const balance = pan => ((100 - Math.max(0, Math.min(100, pan))) / 100) ** 2;

function gainsFor(layer, isMono) {
	const gain = dbToGain(layer.volume) * (layer.dispatch === 'all' ? 0.707 : 0.501);
	const left = gain * balance(layer.pan);
	return [left, isMono ? left : gain * balance(-layer.pan)];
}

export function stop() {
	if (!voice) return;
	voice.source.onended = null;
	voice.source.stop();
	voice.output.disconnect();
	voice = null;
}

// from: optional start position in the source sample.
export function play(layer, wav, edit, from = null) {
	stop();
	const ctx = audioContext();
	ctx.resume();

	let channels = renderEdit(wav.channels.slice(0, 2), edit);
	const isMono = channels.length === 1;
	const isGranular = layer.playmode === 'granular';
	const length = channels[0].length;
	const pitch = 2 ** (layer.pitch / 12);
	if (isGranular) channels = renderGranular(channels, wav.sampleRate, layer.granularSpeed, pitch, layer.reversed);
	else if (layer.reversed) channels.forEach(data => data.reverse());

	const buffer = ctx.createBuffer(2, channels[0].length, wav.sampleRate);
	buffer.copyToChannel(channels[0], 0);
	buffer.copyToChannel(channels[1] ?? channels[0], 1);

	const source = new AudioBufferSourceNode(ctx, { buffer, loop: layer.mode === 'gate' });
	const splitter = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 });
	const output = new ChannelMergerNode(ctx, { numberOfInputs: 2 });
	const sides = gainsFor(layer, isMono).map((gain, side) => {
		const node = new GainNode(ctx, { gain });
		splitter.connect(node, side);
		node.connect(output, 0, side);
		return node;
	});
	source.connect(splitter);
	output.connect(ctx.destination);

	const rate = isGranular ? layer.granularSpeed : pitch;
	if (!isGranular) source.playbackRate.value = pitch;
	let offset = 0;
	if (from !== null) {
		offset = Math.max(0, Math.min(length - 1, from - edit.start));
		if (layer.reversed) offset = length - 1 - offset;
	}
	source.start(0, offset / rate / wav.sampleRate * (isGranular ? 1 : rate));
	source.onended = () => { voice = null; };
	voice = {
		layer, source, sides, output, isMono, isGranular, length, rate, offset, time: ctx.currentTime,
		start: edit.start, sampleRate: wav.sampleRate, reversed: layer.reversed, loop: layer.mode === 'gate',
	};
}

export const isPlaying = layer => voice !== null && (!layer || voice.layer === layer);

// Volume, pan and pitch can be changed while the sample is playing.
export function updateLive(layer) {
	if (!isPlaying(layer)) return;
	gainsFor(layer, voice.isMono).forEach((gain, side) => {
		voice.sides[side].gain.setTargetAtTime(gain, context.currentTime, 0.005);
	});
	if (voice.isGranular) return;
	advance();
	voice.rate = 2 ** (layer.pitch / 12);
	voice.source.playbackRate.value = voice.rate;
}

function advance() {
	const now = context.currentTime;
	voice.offset += (now - voice.time) * voice.rate * voice.sampleRate;
	voice.time = now;
}

// Playhead position in the source sample, or null.
export function playhead() {
	if (!voice) return null;
	advance();
	const offset = voice.loop ? voice.offset % voice.length : Math.min(voice.offset, voice.length);
	return voice.start + (voice.reversed ? voice.length - offset : offset);
}
