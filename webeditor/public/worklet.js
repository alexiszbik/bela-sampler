// Runs the engine of the board in the audio thread.
import { createHost, kOutputCount } from './engine-host.js';

const kMeterBlocks = 8; // Render quanta between two meter updates

class EngineProcessor extends AudioWorkletProcessor {
	constructor({ processorOptions }) {
		super();
		this.host = null;
		this.blocks = 0;
		this.peaks = new Float32Array(kOutputCount);
		createHost(processorOptions.wasm, sampleRate).then(host => {
			this.host = host;
			this.port.postMessage({ ready: true });
		}, error => this.port.postMessage({ error: `Moteur audio : ${error.message}` }));

		this.port.onmessage = ({ data }) => {
			try {
				if (data.stop) { this.host.stop(); return; }
				this.host.load(data);
				this.host.playSlot(data.index);
			} catch (error) {
				this.port.postMessage({ error: error.message });
			}
		};
	}

	process(inputs, [[left, right]]) {
		if (!this.host) return true;
		const mix = this.host.process(left.length);
		for (let i = 0; i < left.length; i++) {
			const at = i * kOutputCount;
			// Same stereo downmix as HeadlessSampler::audioCallback
			const mono = mix[at] + mix[at + 1] + mix[at + 2] + mix[at + 3];
			left[i] = mix[at + 4] + mix[at + 6] + mono;
			right[i] = mix[at + 5] + mix[at + 7] + mono;
			for (let c = 0; c < kOutputCount; c++) this.peaks[c] = Math.max(this.peaks[c], Math.abs(mix[at + c]));
		}
		if (++this.blocks === kMeterBlocks) {
			this.port.postMessage({ peaks: this.peaks });
			this.peaks.fill(0);
			this.blocks = 0;
		}
		return true;
	}
}

registerProcessor('sampler-engine', EngineProcessor);
