// Loads the C++ engine compiled from src/ and gives it a program and samples. Used by the audio worklet and by the tests.
import createEngine from './engine/engine.js';

export const kOutputCount = 8;

export async function createHost(wasmBinary, sampleRate) {
	// locateFile: the default one needs URL, which does not exist in an audio worklet
	const module = await createEngine({ wasmBinary, locateFile: path => path });
	const { FS } = module;
	FS.mkdir('/program');
	FS.writeFile('/program/program_map.json', JSON.stringify({ defaultPc: 0, programs: [{ pc: 0, file: 'program.json' }] }));
	module._engineInit(sampleRate);

	return {
		stop: () => module._engineStop(),

		// samples: list of { name, bytes } (WAV files). program: JSON text of the program, or null to keep the current one.
		load({ clear, samples, program }) {
			module._engineStop();
			if (clear) module._engineClearSamples();
			for (const { name, bytes } of samples) {
				FS.writeFile('/sample.wav', new Uint8Array(bytes));
				if (!module.ccall('engineLoadSample', 'number', ['string', 'string'], ['/sample.wav', name])) throw new Error(`${name}: the engine cannot read this WAV file`);
			}
			if (program === null) return;
			FS.writeFile('/program/program.json', program);
			if (!module.ccall('engineLoadProgram', 'number', ['string'], ['/program'])) throw new Error('The engine rejected this program');
		},

		playSlot: (index, velocity = 127) => module._enginePlaySlot(index, velocity),

		setTempo: tempo => module._engineSetTempo(tempo),

		// Interleaved view, only valid until the next call. At most 128 frames.
		process(frameCount) {
			const start = module._engineProcess(frameCount) / 4;
			return module.HEAPF32.subarray(start, start + frameCount * kOutputCount);
		},
	};
}
