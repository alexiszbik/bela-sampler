// Waveform view: draws the edited result and lets the user drag start, end and fades.
import { clampEdit, fadeGain, normalizeGain } from './edit.js';

const kBlock = 256;
const kHandle = 9;
const kGridMinGap = 6; // pixels
const kSubdivisionMinGap = 14; // pixels
const kFinestStep = 1 / 16; // of a beat: 1/64 note

// Beats between two lines for a zoom level: subdivisions when there is room, then quarters, bars, every other bar...
export function gridStep(beatWidth, beatsPerBar) {
	let step = 1;
	if (beatWidth < kGridMinGap) {
		step = beatsPerBar;
		while (beatWidth * step < kGridMinGap) step *= 2;
		return step;
	}
	while (step > kFinestStep && beatWidth * step / 2 >= kSubdivisionMinGap) step /= 2;
	return step;
}

// Nearest line of the grid, or end of the file when it is closer.
export function snapToGrid(position, origin, spacing, length) {
	const line = origin + Math.round((position - origin) / spacing) * spacing;
	return [line, 0, length]
		.filter(target => target >= 0 && target <= length)
		.sort((a, b) => Math.abs(a - position) - Math.abs(b - position))[0];
}

export class Waveform {
	constructor(canvas, { onEdit, onEditDone, onSeek }) {
		this.canvas = canvas;
		Object.assign(this, { onEdit, onEditDone, onSeek });
		this.base = document.createElement('canvas');
		this.playhead = null;
		this.grid = null; // { beat: length of a beat in samples, beatsPerBar }
		this.gridOrigin = null; // Keeps the grid still while the start is dragged
		this.snap = true; // Start and end stick to the visible grid
		new ResizeObserver(() => this.draw()).observe(canvas);
		canvas.addEventListener('pointerdown', event => this.pointerDown(event));
		canvas.addEventListener('pointermove', event => {
			if (!event.buttons) canvas.style.cursor = this.handleAt(event) ? 'ew-resize' : 'default';
		});
		canvas.addEventListener('dblclick', () => this.showAll());
		canvas.addEventListener('wheel', event => this.wheel(event), { passive: false });
	}

	setSample(wav, edit) {
		if (wav !== this.wav) {
			this.wav = wav;
			this.view = wav && { from: 0, to: wav.length };
			this.blocks = wav && wav.channels.map(buildBlocks);
		}
		this.edit = edit;
		this.draw();
	}

	showAll() {
		if (!this.wav) return;
		this.view = { from: 0, to: this.wav.length };
		this.draw();
	}

	toX(position) { return (position - this.view.from) / (this.view.to - this.view.from) * this.canvas.clientWidth; }
	toPosition(x) { return this.view.from + x / this.canvas.clientWidth * (this.view.to - this.view.from); }

	// Fades are grabbed in the top part, start and end anywhere else.
	handleAt({ offsetX, offsetY }) {
		if (!this.wav) return null;
		const { start, end, fadeIn, fadeOut } = this.edit;
		const candidates = offsetY < 22
			? [['fadeIn', start + fadeIn], ['fadeOut', end - fadeOut]]
			: [['start', start], ['end', end]];
		const near = candidates
			.map(([name, position]) => ({ name, distance: Math.abs(this.toX(position) - offsetX) }))
			.sort((a, b) => a.distance - b.distance)[0];
		return near.distance <= kHandle ? near.name : null;
	}

	pointerDown(event) {
		if (!this.wav || event.button !== 0) return;
		const handle = this.handleAt(event);
		if (!handle) {
			this.onSeek(this.toPosition(event.offsetX));
			return;
		}
		const { canvas, edit, wav } = this;
		canvas.setPointerCapture(event.pointerId);
		this.gridOrigin = edit.start;
		const move = ({ offsetX, metaKey }) => {
			let position = this.toPosition(offsetX);
			// Cmd does the opposite of the current mode
			if ((handle === 'start' || handle === 'end') && this.snap !== metaKey) position = this.snapped(position);
			if (handle === 'start') edit.start = Math.min(position, edit.end - 1);
			if (handle === 'end') edit.end = position;
			if (handle === 'fadeIn') edit.fadeIn = Math.min(position - edit.start, edit.end - edit.start - edit.fadeOut);
			if (handle === 'fadeOut') edit.fadeOut = edit.end - position;
			clampEdit(edit, wav.length);
			this.onEdit();
		};
		const up = () => {
			canvas.removeEventListener('pointermove', move);
			canvas.removeEventListener('pointerup', up);
			canvas.removeEventListener('pointercancel', up);
			this.gridOrigin = null;
			this.draw();
			this.onEditDone();
		};
		canvas.addEventListener('pointermove', move);
		canvas.addEventListener('pointerup', up);
		canvas.addEventListener('pointercancel', up);
	}

	// Vertical wheel zooms around the pointer, horizontal wheel scrolls.
	wheel(event) {
		if (!this.wav) return;
		event.preventDefault();
		const { length } = this.wav;
		const size = this.view.to - this.view.from;
		let from;
		let newSize = size;
		if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
			from = this.view.from + event.deltaX / this.canvas.clientWidth * size;
		} else {
			newSize = Math.min(length, Math.max(Math.min(64, length), size * 1.01 ** event.deltaY));
			const anchor = this.toPosition(event.offsetX);
			from = anchor - (anchor - this.view.from) * newSize / size;
		}
		from = Math.max(0, Math.min(length - newSize, from));
		this.view = { from, to: from + newSize };
		this.draw();
	}

	draw() {
		this.drawWave();
		this.drawPlayhead();
	}

	// Beats between two visible lines, or null without a grid.
	visibleStep() {
		if (!this.grid || !(this.grid.beat > 0)) return null;
		return gridStep(this.grid.beat / (this.view.to - this.view.from) * this.canvas.clientWidth, this.grid.beatsPerBar);
	}

	snapped(position) {
		const step = this.visibleStep();
		return step ? snapToGrid(position, this.gridOrigin ?? this.edit.start, step * this.grid.beat, this.wav.length) : position;
	}

	// Tempo grid, counted from the start of the sample: a clear line on bars, fainter ones on quarter notes and subdivisions.
	drawGrid(g, width, height) {
		const beatsPerLine = this.visibleStep();
		if (!beatsPerLine) return;
		const { beat, beatsPerBar } = this.grid;
		const origin = this.gridOrigin ?? this.edit.start;
		const first = Math.ceil((this.view.from - origin) / beat / beatsPerLine) * beatsPerLine;
		for (let index = first; origin + index * beat <= this.view.to; index += beatsPerLine) {
			g.fillStyle = index % beatsPerBar === 0 ? '#ffffffc0' : Number.isInteger(index) ? '#ffffff66' : '#ffffff2e';
			g.fillRect(Math.round(this.toX(origin + index * beat)), 0, 1, height);
		}
	}

	// The waveform is kept in a separate canvas: only the playhead is redrawn during playback.
	drawPlayhead() {
		const { canvas, base } = this;
		if (!base.width || !base.height) return;
		canvas.width = base.width;
		canvas.height = base.height;
		const g = canvas.getContext('2d');
		g.drawImage(base, 0, 0);
		if (!this.wav || this.playhead === null) return;
		g.fillStyle = '#7dff9b';
		g.fillRect(this.toX(this.playhead) * devicePixelRatio, 0, devicePixelRatio, canvas.height);
	}

	drawWave() {
		const { canvas, base, wav, edit } = this;
		const scale = devicePixelRatio;
		const width = canvas.clientWidth;
		const height = canvas.clientHeight;
		base.width = width * scale;
		base.height = height * scale;
		const g = base.getContext('2d');
		g.scale(scale, scale);
		if (!wav) return;

		const gain = normalizeGain(wav.channels, edit);
		const lane = height / wav.channels.length;
		const step = (this.view.to - this.view.from) / width;
		wav.channels.forEach((data, channel) => {
			const middle = lane * (channel + 0.5);
			g.fillStyle = '#2a2d31';
			g.fillRect(0, middle, width, 1);
			for (let x = 0; x < width; x++) {
				const from = Math.floor(this.view.from + x * step);
				const to = Math.min(wav.length, Math.floor(this.view.from + (x + 1) * step) + 1);
				if (from >= wav.length) break;
				const inside = from >= edit.start && from < edit.end;
				const level = inside ? gain * fadeGain(edit, from) : 1;
				const [min, max] = range(data, this.blocks[channel], from, to);
				const half = lane * 0.48;
				const top = middle - Math.min(1, max * level) * half;
				const bottom = middle - Math.max(-1, min * level) * half;
				g.fillStyle = inside ? '#f0a83c' : '#4a4d52';
				g.fillRect(x, top, 1, Math.max(1, bottom - top));
			}
		});

		this.drawGrid(g, width, height);

		const startX = this.toX(edit.start);
		const endX = this.toX(edit.end);
		const fadeInX = this.toX(edit.start + edit.fadeIn);
		const fadeOutX = this.toX(edit.end - edit.fadeOut);
		g.fillStyle = '#0008';
		g.fillRect(0, 0, startX, height);
		g.fillRect(endX, 0, width - endX, height);
		g.strokeStyle = '#8fd3ff';
		g.beginPath();
		g.moveTo(startX, height);
		g.lineTo(fadeInX, 6);
		g.lineTo(fadeOutX, 6);
		g.lineTo(endX, height);
		g.stroke();
		g.fillStyle = '#8fd3ff';
		g.fillRect(fadeInX - 5, 1, 10, 10);
		g.fillRect(fadeOutX - 5, 1, 10, 10);
		g.fillStyle = '#fff';
		g.fillRect(startX - 1, 0, 2, height);
		g.fillRect(endX - 1, 0, 2, height);
	}
}

// Min/max per block of samples, so that long files stay fast to draw.
function buildBlocks(data) {
	const blocks = new Float32Array(Math.ceil(data.length / kBlock) * 2);
	for (let block = 0; block * 2 < blocks.length; block++) {
		let min = 1;
		let max = -1;
		for (let i = block * kBlock; i < Math.min(data.length, (block + 1) * kBlock); i++) {
			if (data[i] < min) min = data[i];
			if (data[i] > max) max = data[i];
		}
		blocks[block * 2] = min;
		blocks[block * 2 + 1] = max;
	}
	return blocks;
}

function range(data, blocks, from, to) {
	let min = 1;
	let max = -1;
	if (to - from > kBlock * 2) {
		for (let block = Math.floor(from / kBlock); block * kBlock < to; block++) {
			min = Math.min(min, blocks[block * 2]);
			max = Math.max(max, blocks[block * 2 + 1]);
		}
	} else {
		for (let i = from; i < to; i++) {
			if (data[i] < min) min = data[i];
			if (data[i] > max) max = data[i];
		}
	}
	return [min, max];
}
