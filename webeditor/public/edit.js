// Sample edits are described by a small object and only rendered for preview or on apply.
// Positions and fade lengths are in samples, end is exclusive.

export const dbToGain = db => 10 ** (db / 20);
export const gainToDb = gain => 20 * Math.log10(gain);

export function defaultEdit(length) {
	return { start: 0, end: length, fadeIn: 0, fadeOut: 0, normalize: false, targetDb: -0.3 };
}

export function isIdentity(edit, length) {
	return edit.start === 0 && edit.end === length && !edit.fadeIn && !edit.fadeOut && !edit.normalize;
}

export function clampEdit(edit, length) {
	edit.start = Math.max(0, Math.min(length - 1, Math.round(edit.start)));
	edit.end = Math.max(edit.start + 1, Math.min(length, Math.round(edit.end)));
	const size = edit.end - edit.start;
	edit.fadeIn = Math.max(0, Math.min(size, Math.round(edit.fadeIn)));
	edit.fadeOut = Math.max(0, Math.min(size - edit.fadeIn, Math.round(edit.fadeOut)));
	return edit;
}

export function fadeGain(edit, position) {
	const fromStart = position - edit.start;
	const toEnd = edit.end - 1 - position;
	let gain = 1;
	if (fromStart < edit.fadeIn) gain *= fromStart / edit.fadeIn;
	if (toEnd < edit.fadeOut) gain *= toEnd / edit.fadeOut;
	return gain;
}

export function normalizeGain(channels, edit) {
	if (!edit.normalize) return 1;
	let peak = 0;
	for (const data of channels) {
		for (let i = edit.start; i < edit.end; i++) peak = Math.max(peak, Math.abs(data[i]) * fadeGain(edit, i));
	}
	return peak > 0 ? dbToGain(edit.targetDb) / peak : 1;
}

export function renderEdit(channels, edit) {
	const gain = normalizeGain(channels, edit);
	return channels.map(data => {
		const out = data.slice(edit.start, edit.end);
		for (let i = 0; i < out.length; i++) out[i] *= gain * fadeGain(edit, i + edit.start);
		return out;
	});
}

// Returns the region above the threshold, with a small margin, or null if everything is silent.
export function findSound(channels, sampleRate, thresholdDb) {
	const threshold = dbToGain(thresholdDb);
	const length = channels[0].length;
	const isLoud = i => channels.some(data => Math.abs(data[i]) > threshold);
	let start = 0;
	while (start < length && !isLoud(start)) start++;
	if (start === length) return null;
	let end = length;
	while (!isLoud(end - 1)) end--;
	return {
		start: Math.max(0, start - Math.round(sampleRate * 0.001)),
		end: Math.min(length, end + Math.round(sampleRate * 0.01)),
	};
}

// Offline port of SamplePlayer::nextSamplesGranular (the sample rate is the same in and out).
export function renderGranular(channels, sampleRate, speed, pitch, reversed) {
	const length = channels[0].length;
	const grainLength = sampleRate * 0.08;
	const hop = grainLength * 0.5;
	const outLength = Math.ceil(length / speed + grainLength);
	const direction = reversed ? -1 : 1;
	return channels.map(data => {
		const out = new Float32Array(outLength);
		let position = reversed ? length - 1 : 0;
		for (let at = 0; position >= 0 && position < length; at += hop / speed, position += hop * direction) {
			const first = Math.ceil(at);
			for (let i = 0; i < grainLength && first + i < outLength; i++) {
				const read = position + i * pitch * direction;
				if (read < 0 || read >= length) break;
				const index = Math.floor(read);
				const next = data[Math.min(index + 1, length - 1)];
				const envelope = 0.5 * (1 - Math.cos(2 * Math.PI * i / grainLength));
				out[first + i] += (data[index] + (next - data[index]) * (read - index)) * envelope;
			}
		}
		return out;
	});
}
