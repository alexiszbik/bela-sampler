// Minimal WAV reader/writer: PCM 16/24 bits and 32 bits float.

export function parseWav(arrayBuffer) {
	const view = new DataView(arrayBuffer);
	const tag = offset => String.fromCharCode(...new Uint8Array(arrayBuffer, offset, 4));
	if (view.byteLength < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a WAV file');

	let format = null;
	let data = null;
	for (let offset = 12; offset + 8 <= view.byteLength;) {
		const id = tag(offset);
		const size = view.getUint32(offset + 4, true);
		const body = offset + 8;
		if (id === 'fmt ') {
			let code = view.getUint16(body, true);
			if (code === 0xfffe) code = view.getUint16(body + 24, true);
			format = {
				code,
				channelCount: view.getUint16(body + 2, true),
				sampleRate: view.getUint32(body + 4, true),
				bits: view.getUint16(body + 14, true),
			};
		} else if (id === 'data') {
			data = { offset: body, size: Math.min(size, view.byteLength - body) };
		}
		offset = body + size + (size & 1);
	}
	if (!format || !data) throw new Error('Incomplete WAV file');

	const { code, channelCount, sampleRate, bits } = format;
	const kind = `${code}/${bits}`;
	const read = {
		'1/16': o => view.getInt16(o, true) / 0x8000,
		'1/24': o => ((view.getUint8(o) | (view.getInt16(o + 1, true) << 8)) / 0x800000),
		'3/32': o => view.getFloat32(o, true),
	}[kind];
	if (!read) throw new Error(`Unsupported WAV format (${kind} bits)`);

	const bytes = bits / 8;
	const length = Math.floor(data.size / (bytes * channelCount));
	const channels = Array.from({ length: channelCount }, () => new Float32Array(length));
	let offset = data.offset;
	for (let i = 0; i < length; i++) {
		for (let c = 0; c < channelCount; c++, offset += bytes) channels[c][i] = read(offset);
	}
	return { channels, sampleRate, bits, length };
}

export function writeWav({ channels, sampleRate, bits }) {
	const channelCount = channels.length;
	const length = channels[0].length;
	const bytes = bits / 8;
	const dataSize = length * channelCount * bytes;
	const view = new DataView(new ArrayBuffer(44 + dataSize + (dataSize & 1)));
	const tag = (offset, text) => [...text].forEach((ch, i) => view.setUint8(offset + i, ch.charCodeAt(0)));

	tag(0, 'RIFF');
	view.setUint32(4, view.byteLength - 8, true);
	tag(8, 'WAVEfmt ');
	view.setUint32(16, 16, true);
	view.setUint16(20, bits === 32 ? 3 : 1, true);
	view.setUint16(22, channelCount, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * channelCount * bytes, true);
	view.setUint16(32, channelCount * bytes, true);
	view.setUint16(34, bits, true);
	tag(36, 'data');
	view.setUint32(40, dataSize, true);

	const quantize = (value, scale) => Math.max(-scale, Math.min(scale - 1, Math.round(value * scale)));
	const write = {
		16: (o, v) => view.setInt16(o, quantize(v, 0x8000), true),
		24: (o, v) => {
			const q = quantize(v, 0x800000);
			view.setUint8(o, q & 0xff);
			view.setInt16(o + 1, q >> 8, true);
		},
		32: (o, v) => view.setFloat32(o, v, true),
	}[bits];
	let offset = 44;
	for (let i = 0; i < length; i++) {
		for (let c = 0; c < channelCount; c++, offset += bytes) write(offset, channels[c][i]);
	}
	return view.buffer;
}
