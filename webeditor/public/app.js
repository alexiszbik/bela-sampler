import { parseWav, writeWav } from './wav.js';
import { clampEdit, defaultEdit, findSound, gainToDb, isIdentity, normalizeGain, renderEdit } from './edit.js';
import { fromJson, headerFileName, isRef, kBeatsPerBar, kDefaultTempo, kFirstNote, newLayer, newProgramLayers, noteName, options, parseNotesToStop, pickFolderSamples, resolveLayer, sortByNote, tempoFromJson, toHeaderText, toJsonText, validate } from './model.js';
import * as player from './player.js';
import { Waveform } from './waveform.js';

const ui = Object.fromEntries([...document.querySelectorAll('[id]')].map(element => [element.id, element]));

let programs = [];
let samplePaths = [];
const sizes = new Map(); // path -> size of the file in bytes
let program = null;
let selected = null;
let lastPlayed = null;
let writing = false;
const samples = new Map(); // path -> promise of { wav, edit, version, backups }
const loaded = new Map();  // path -> same object, once loaded

// --- Server ---

const kOffline = 'The editor is not responding: run ./scripts/edit.sh again and keep this page open, nothing is lost';

async function api(method, route, query = {}, body, version) {
	const response = await fetch(`/api/${route}?${new URLSearchParams(query)}`, {
		method, body, headers: version ? { 'X-Version': version } : {},
	}).catch(() => { throw new Error(kOffline); });
	if (ui.message.textContent.endsWith(kOffline)) message('');
	if (!response.ok) throw new Error((await response.json()).error);
	return response;
}
const apiJson = async (...args) => (await api(...args)).json();

function message(text, isError = false) {
	ui.message.textContent = text;
	ui.message.className = isError ? 'error' : '';
}

const guarded = action => async (...args) => {
	try { await action(...args); } catch (error) { message(error.message, true); }
};

// --- Samples ---

async function fetchSample(path) {
	const response = await api('GET', 'sample', { path });
	const bytes = await response.arrayBuffer();
	sizes.set(path, bytes.byteLength);
	refreshSizes();
	const wav = parseWav(bytes);
	if (!wav.length) throw new Error(`${path} is empty`);
	const sample = {
		path, wav, edit: defaultEdit(wav.length),
		version: response.headers.get('X-Version'), backups: Number(response.headers.get('X-Backups')),
	};
	loaded.set(path, sample);
	return sample;
}

function loadSample(path) {
	if (!samples.has(path)) {
		const promise = fetchSample(path);
		promise.catch(() => samples.delete(path));
		samples.set(path, promise);
	}
	return samples.get(path);
}

// Megabytes as shown by the Finder
const formatMb = bytes => `${(bytes / 1e6).toFixed(1)} MB`;
// Size of one file: kilobytes under a megabyte, so that small samples do not all show 0.0 MB
const formatSize = bytes => (bytes === undefined ? '–' : bytes < 999.5e3 ? `${Math.max(1, Math.round(bytes / 1e3))} kB` : formatMb(bytes));

function refreshSizes() {
	const used = new Set(program?.layers.map(layer => resolveLayer(layer, programs)?.sample).filter(Boolean));
	const sum = paths => [...paths].reduce((total, path) => total + (sizes.get(path) ?? 0), 0);
	ui.sizes.textContent = `Program ${formatMb(sum(used))} · Total ${formatMb(sum(sizes.keys()))}`;
	program?.layers.forEach((layer, i) => {
		const cell = ui.rows.children[i]?.querySelector('td.size');
		const path = resolveLayer(layer, programs)?.sample;
		if (cell) cell.textContent = path ? formatSize(sizes.get(path)) : '';
	});
}

const isEdited = path => loaded.has(path) && !isIdentity(loaded.get(path).edit, loaded.get(path).wav.length);
const selectedSample = () => loaded.get(selected && resolveLayer(selected, programs)?.sample);

async function play(layer, from = null) {
	lastPlayed = layer;
	const real = resolveLayer(layer, programs);
	if (!real?.sample) { player.stop(); return; }
	await loadSample(real.sample);
	const layers = await playableLayers();
	await player.prepare();
	if (lastPlayed !== layer) return; // Another row was triggered while loading.
	const used = new Map(layers.filter(({ sample }) => sample).map(({ sample }) => [sample, loaded.get(sample)]));
	await player.play(layers.map(item => item.data), program.tempo, layers.findIndex(item => item.layer === layer), used, real, from);
}

// The program as the engine plays it: references resolved, ordered by note, without the layers whose sample is missing.
async function playableLayers() {
	const layers = program.layers.map(layer => ({ layer, real: resolveLayer(layer, programs) })).filter(({ real }) => real);
	await Promise.allSettled(layers.filter(({ real }) => real.sample).map(({ real }) => loadSample(real.sample)));
	return layers
		.filter(({ real }) => (real.sample ? loaded.has(real.sample) : real.muteGroup || real.notesToStop.length))
		.map(({ layer, real }) => ({ layer, sample: real.sample, data: { ...real, midiNote: layer.midiNote } }))
		.sort((a, b) => a.data.midiNote - b.data.midiNote);
}

// The engine reads the settings of a layer when it starts: play it again shortly after a change.
let replayTimer = null;
function replay(layer) {
	clearTimeout(replayTimer);
	if (!lastPlayed || !player.isPlaying(resolveLayer(layer, programs))) return;
	replayTimer = setTimeout(() => { if (lastPlayed && player.isPlaying()) guarded(play)(lastPlayed); }, 150);
}

function togglePlay(layer) {
	const real = resolveLayer(layer, programs);
	if (real && player.isPlaying(real)) player.stop();
	else guarded(play)(layer);
}

// --- Program edits and undo ---

// Same key in a row (dragging a value) makes a single undo step.
function change(key, action) {
	if (key === null || key !== program.lastChange) {
		program.undo.push({ layers: structuredClone(program.layers), tempo: program.tempo, index: program.layers.indexOf(selected) });
	}
	program.lastChange = key;
	action();
	refreshDirty();
}

function undo() {
	const step = program.undo.pop();
	if (!step) return;
	player.stop();
	program.layers = step.layers;
	program.tempo = step.tempo;
	program.lastChange = null;
	showTempo();
	renderRows();
	select(program.layers[step.index] ?? program.layers[0]);
	refreshDirty();
}

const isDirty = item => toJsonText(item.layers, item.tempo) !== item.saved;

function refreshDirty() {
	const count = programs.filter(isDirty).length;
	ui.save.disabled = !count;
	ui.save.classList.toggle('dirty', count > 0);
	programs.forEach((item, i) => { ui.program.options[i].textContent = `${item.pc} · ${item.name}${isDirty(item) ? ' •' : ''}`; });
}

const save = guarded(async () => {
	if (writing) return;
	const dirty = programs.filter(isDirty);
	for (const item of dirty) {
		const problem = validate(item.layers);
		if (problem) throw new Error(`${item.name}: ${problem}`);
	}
	writing = true;
	try {
		for (const item of dirty) {
			const text = toJsonText(item.layers, item.tempo);
			item.version = (await apiJson('PUT', 'program', { file: item.file }, text, item.version)).version;
			item.saved = text;
		}
	} finally {
		writing = false;
		refreshDirty();
	}
	if (dirty.length) message(`Saved: ${dirty.map(item => item.name).join(', ')}`);
});

// --- Number fields: type, arrow keys, or drag vertically ---

function numberField(input, { min, max, step, fine = step, digits = 2, get, set, done = () => {} }) {
	const show = () => { input.value = Number(get().toFixed(digits)); };
	const commit = value => {
		if (Number.isFinite(value)) set(Math.max(min(), Math.min(max(), Number(value.toFixed(digits)))));
		show();
	};
	input.addEventListener('change', () => {
		commit(input.value.trim() === '' ? NaN : Number(input.value.replace(',', '.')));
		done();
	});
	input.addEventListener('keydown', event => {
		if (event.key === 'Enter') input.blur();
		if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
		event.preventDefault();
		commit(get() + (event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? fine : step));
		done();
	});
	input.addEventListener('pointerdown', event => {
		if (event.button !== 0 || document.activeElement === input) return;
		event.preventDefault(); // Focus only on a plain click, see below.
		let y = event.clientY;
		let value = get();
		let moved = false;
		input.setPointerCapture(event.pointerId);
		const move = ({ clientY, shiftKey }) => {
			const steps = Math.trunc((y - clientY) / 4);
			if (!steps) return;
			y -= steps * 4;
			moved = true;
			value = Math.max(min(), Math.min(max(), value + steps * (shiftKey ? fine : step)));
			commit(value);
		};
		const up = () => {
			input.removeEventListener('pointermove', move);
			input.removeEventListener('pointerup', up);
			input.removeEventListener('pointercancel', up);
			if (moved) done();
			else { input.focus(); input.select(); }
		};
		input.addEventListener('pointermove', move);
		input.addEventListener('pointerup', up);
		input.addEventListener('pointercancel', up);
	});
	show();
	return show;
}

// --- Rows ---

function element(tag, props = {}) {
	return Object.assign(document.createElement(tag), props);
}

function renderRows() {
	ui.rows.replaceChildren(...program.layers.map(buildRow));
	refreshRows();
}

const rowOf = layer => ui.rows.children[program.layers.indexOf(layer)];

function refreshRows() {
	program.layers.forEach((layer, i) => {
		const path = resolveLayer(layer, programs)?.sample;
		ui.rows.children[i].classList.toggle('selected', layer === selected);
		ui.rows.children[i].classList.toggle('edited', isEdited(path));
	});
	refreshSizes();
}

function buildRow(layer) {
	const row = element('tr');
	const cell = (child, className = '') => {
		const td = element('td', { className });
		if (child) td.append(child);
		row.append(td);
		return td;
	};

	const playButton = element('button', { textContent: '▶', className: 'play', tabIndex: -1 });
	playButton.addEventListener('click', event => {
		event.stopPropagation();
		select(layer);
		if (layer.mode === 'gate') togglePlay(layer);
		else guarded(play)(layer);
	});
	cell(playButton);

	const number = (key, config) => {
		const input = element('input', { className: 'num' });
		const dim = () => input.classList.toggle('default', key !== 'midiNote' && !isRef(layer) && layer[key] === newLayer(0)[key]);
		numberField(input, {
			min: () => config.min, max: () => config.max, step: config.step, fine: config.fine, digits: config.digits,
			get: () => layer[key],
			set: value => {
				if (value === layer[key]) return;
				change(`${program.layers.indexOf(layer)}/${key}`, () => { layer[key] = value; });
				dim();
				config.onSet?.();
				replay(layer);
			},
			done: config.done,
		});
		dim();
		return input;
	};
	const choice = (key, values) => {
		const input = element('select');
		values.forEach(value => input.append(new Option(value || '–', value, false, value === layer[key])));
		const dim = () => input.classList.toggle('default', !['mode', 'bus', 'dispatch'].includes(key) && layer[key] === values[0]);
		input.addEventListener('change', () => {
			change(null, () => { layer[key] = input.value; });
			dim();
			replay(layer);
		});
		dim();
		return input;
	};

	const name = element('td', { className: 'note', textContent: noteName(layer.midiNote) });
	cell(number('midiNote', {
		min: 0, max: 127, step: 1, digits: 0,
		onSet: () => { name.textContent = noteName(layer.midiNote); },
		done: () => { sortByNote(program.layers); renderRows(); rowOf(layer).scrollIntoView({ block: 'nearest' }); },
	}));
	row.append(name);

	if (isRef(layer)) {
		const td = cell(null, 'ref');
		td.colSpan = 15;
		const target = element('span');
		const showTarget = () => { target.textContent = ` ${resolveLayer(layer, programs)?.sample ?? 'not found'}`; };
		const config = { min: 0, max: 127, step: 1, digits: 0, onSet: showTarget, done: () => select(layer, false) };
		td.append('Ref. program ', number('refPc', config), ' note ', number('refMidiNote', config), target);
		showTarget();
	} else {
		const sample = element('input', { className: 'sample', value: layer.sample, placeholder: '(none: mute or stop only)', spellcheck: false });
		sample.setAttribute('list', 'samples');
		const mark = () => sample.classList.toggle('missing', layer.sample !== '' && !samplePaths.includes(layer.sample));
		sample.addEventListener('change', () => {
			change(null, () => { layer.sample = sample.value.trim(); });
			mark();
			select(layer, true);
		});
		mark();
		cell(sample);
		cell(null, 'size');
		cell(choice('mode', options.mode));
		cell(choice('bus', options.bus));
		cell(number('volume', { min: -80, max: 24, step: 0.5, fine: 0.1, digits: 4 }));
		cell(number('pitch', { min: -48, max: 48, step: 1, fine: 0.1, digits: 4, onSet: () => refreshEdit() }));
		cell(number('pan', { min: -100, max: 100, step: 5, fine: 1, digits: 4 }));
		cell(choice('muteGroup', options.group));
		const notesToStop = element('input', {
			className: 'notesToStop', value: layer.notesToStop.join(', '), placeholder: '–', spellcheck: false,
			title: 'MIDI notes stopped when this note is played, for example: 40, 41, 42',
		});
		notesToStop.addEventListener('change', () => {
			const notes = parseNotesToStop(notesToStop.value);
			if (notes.join() !== layer.notesToStop.join()) change(null, () => { layer.notesToStop = notes; });
			notesToStop.value = notes.join(', ');
		});
		cell(notesToStop);
		cell(choice('dispatch', options.dispatch));
		cell(choice('dispatchGroup', options.group));
		const reversed = element('input', { type: 'checkbox', checked: Boolean(layer.reversed) });
		reversed.addEventListener('change', () => change(null, () => { layer.reversed = Number(reversed.checked); }));
		cell(reversed);
		cell(choice('playmode', options.playmode));
		cell(number('granularSpeed', { min: 0.01, max: 16, step: 0.1, fine: 0.01, digits: 4 }));
		const tempoAdapt = element('input', {
			type: 'checkbox', checked: layer.tempoAdapt,
			title: 'Follows the live tempo: changes the speed in granular mode, the pitch in normal mode',
		});
		tempoAdapt.addEventListener('change', () => change(null, () => { layer.tempoAdapt = tempoAdapt.checked; }));
		cell(tempoAdapt);
	}

	const remove = element('button', { textContent: '✕', title: 'Delete this layer (Cmd+Z to undo)', tabIndex: -1 });
	remove.addEventListener('click', event => {
		event.stopPropagation();
		const index = program.layers.indexOf(layer);
		change(null, () => program.layers.splice(index, 1));
		renderRows();
		if (selected === layer) select(program.layers[Math.min(index, program.layers.length - 1)] ?? null);
	});
	cell(remove);
	row.addEventListener('pointerdown', () => { if (selected !== layer) select(layer); });
	return row;
}

function select(layer, listen = false) {
	selected = layer;
	refreshRows();
	const path = layer && resolveLayer(layer, programs)?.sample;
	showSample();
	if (path) {
		loadSample(path).then(() => { if (selected === layer) showSample(); }, error => message(`${path}: ${error.message}`, true));
	}
	if (listen && layer && ui.autoPlay.checked) guarded(play)(layer);
}

const kNewLayerVolume = -6; // dB

function addLayer(sample = '') {
	// Next free note above the highest one of the program
	const note = program.layers.length ? Math.min(127, Math.max(...program.layers.map(other => other.midiNote)) + 1) : kFirstNote;
	const layer = { ...newLayer(note, sample), volume: kNewLayerVolume };
	if (!sample) layer.sample = (selected && resolveLayer(selected, programs)?.sample) ?? '';
	change(null, () => { program.layers.push(layer); sortByNote(program.layers); });
	renderRows();
	select(layer);
	rowOf(layer).scrollIntoView({ block: 'nearest' });
}

function openProgram(index) {
	player.stop();
	lastPlayed = null;
	program = programs[index];
	ui.program.selectedIndex = index;
	showTempo();
	renderRows();
	select(program.layers[0] ?? null);
	document.querySelector('main').scrollTop = 0;
}

// --- Sample editor ---

const waveform = new Waveform(ui.wave, {
	onEdit: () => refreshEdit(),
	onEditDone: () => listenToEdit(),
	onSeek: position => selected && guarded(play)(selected, position),
});

// The choice is kept from one session to the next.
ui.snap.checked = localStorage.getItem('snap') !== 'off';
waveform.snap = ui.snap.checked;
ui.snap.addEventListener('change', () => {
	waveform.snap = ui.snap.checked;
	localStorage.setItem('snap', ui.snap.checked ? 'on' : 'off');
});

function listenToEdit() {
	if (selected && ui.autoPlay.checked) guarded(play)(selected);
}

// Tempo of the program: grid of the waveform, and reference of the layers that follow the live tempo.
const showTempo = numberField(ui.tempo, {
	min: () => 20, max: () => 300, step: 1, fine: 0.1, digits: 4,
	get: () => program?.tempo ?? kDefaultTempo,
	set: value => {
		if (!program || value === program.tempo) return;
		change('tempo', () => { program.tempo = value; });
		refreshEdit();
	},
});

// Length of a beat in samples of the file: a pitched layer reads the file faster or slower.
function beatLength(sample) {
	const pitch = (selected && resolveLayer(selected, programs)?.pitch) ?? 0;
	return sample.wav.sampleRate * 60 / program.tempo * 2 ** (pitch / 12);
}

const toMs = (sample, position) => position / sample.wav.sampleRate * 1000;
const editFields = ['start', 'end', 'fadeIn', 'fadeOut'].map(key => numberField(ui[key], {
	min: () => 0, max: () => Infinity, step: 1, fine: 0.1,
	get: () => { const sample = selectedSample(); return sample ? toMs(sample, sample.edit[key]) : 0; },
	set: ms => {
		const sample = selectedSample();
		if (!sample) return;
		sample.edit[key] = ms / 1000 * sample.wav.sampleRate;
		clampEdit(sample.edit, sample.wav.length);
		refreshEdit();
	},
	done: listenToEdit,
}));
editFields.push(numberField(ui.targetDb, {
	min: () => -40, max: () => 0, step: 0.5, fine: 0.1,
	get: () => selectedSample()?.edit.targetDb ?? -0.3,
	set: value => {
		const sample = selectedSample();
		if (!sample) return;
		sample.edit.targetDb = value;
		refreshEdit();
	},
	done: listenToEdit,
}));
let threshold = -60;
numberField(ui.threshold, { min: () => -96, max: () => -6, step: 1, digits: 0, get: () => threshold, set: value => { threshold = value; } });

const formatDb = db => (Number.isFinite(db) ? `${db > 0 ? '+' : ''}${db.toFixed(1)} dB` : '−∞ dB');

// Called when another sample is shown or when the file content changed.
function showSample() {
	const path = selected && resolveLayer(selected, programs)?.sample;
	const sample = selectedSample();
	ui.sampleName.textContent = path || 'No sample';
	const others = programs.filter(item => item !== program && item.layers.some(layer => layer.sample && layer.sample === path));
	ui.sharedWith.textContent = others.length ? `Also used in ${others.map(item => item.name).join(', ')}` : '';
	ui.tools.inert = !sample;
	ui.reveal.disabled = !sample;
	ui.sampleInfo.textContent = '';
	if (sample) {
		const { channels, sampleRate, bits, length } = sample.wav;
		const peak = channels.reduce((max, data) => data.reduce((m, v) => Math.max(m, Math.abs(v)), max), 0);
		ui.sampleInfo.textContent = `${channels.length > 1 ? 'stereo' : 'mono'} · ${sampleRate} Hz · ${bits} bits · ${(length / sampleRate).toFixed(3)} s · peak ${formatDb(gainToDb(peak))}`;
	}
	refreshEdit();
}

function refreshEdit() {
	const sample = selectedSample();
	waveform.grid = sample ? { beat: beatLength(sample), beatsPerBar: kBeatsPerBar } : null;
	waveform.setSample(sample?.wav, sample?.edit);
	editFields.forEach(show => show());
	ui.normalize.checked = sample?.edit.normalize ?? false;
	ui.gainInfo.textContent = sample?.edit.normalize ? formatDb(gainToDb(normalizeGain(sample.wav.channels, sample.edit))) : '';
	const edited = Boolean(sample) && isEdited(sample.path);
	ui.apply.disabled = !edited;
	ui.toMono.disabled = !(sample?.wav.channels.length > 1);
	ui.reset.disabled = !edited;
	ui.revert.disabled = !sample?.backups;
	ui.revert.textContent = sample?.backups ? `Previous version (${sample.backups})` : 'Previous version';
	refreshRows();
}

function editSample(action) {
	const sample = selectedSample();
	if (!sample) return;
	action(sample);
	clampEdit(sample.edit, sample.wav.length);
	refreshEdit();
	listenToEdit();
}

function trim(keys) {
	editSample(({ wav, edit }) => {
		const sound = findSound(wav.channels, wav.sampleRate, threshold);
		if (!sound) { message(`Nothing above ${threshold} dB`, true); return; }
		keys.forEach(key => { edit[key] = sound[key]; });
	});
}

// Reload the file after a write, so the view always shows what is on disk.
async function reloadSample(path) {
	player.stop();
	samples.delete(path);
	loaded.delete(path);
	await loadSample(path);
	showSample();
}

const writeSample = action => guarded(async () => {
	const sample = selectedSample();
	if (!sample || writing) return;
	writing = true;
	try {
		await action(sample);
		await reloadSample(sample.path);
	} finally {
		writing = false;
	}
});

const apply = writeSample(async ({ path, wav, edit, version }) => {
	if (isIdentity(edit, wav.length)) return;
	await api('PUT', 'sample', { path }, writeWav({ ...wav, channels: renderEdit(wav.channels, edit) }), version);
	message(`Written: ${path}`);
});

// Asks which channel of a stereo file to keep: 0 (left), 1 (right) or null when cancelled.
function askMonoChannel() {
	return new Promise(resolve => {
		ui.monoDialog.returnValue = '';
		ui.monoDialog.addEventListener('close', () => {
			const { returnValue } = ui.monoDialog;
			resolve(returnValue === '' ? null : Number(returnValue));
		}, { once: true });
		ui.monoDialog.showModal();
	});
}

// Rewrites a stereo file as mono with one of its two channels. The trim and fades being edited are kept.
const toMono = guarded(async () => {
	const sample = selectedSample();
	if (!sample || sample.wav.channels.length < 2 || writing) return;
	const side = await askMonoChannel();
	if (side === null) return;
	await writeSample(async ({ path, wav, version }) => {
		await api('PUT', 'sample', { path }, writeWav({ ...wav, channels: [wav.channels[side]] }), version);
		message(`Converted to mono (${side === 0 ? 'left' : 'right'} channel): ${path}`);
	})();
	const written = loaded.get(sample.path);
	if (written && written !== sample) {
		written.edit = sample.edit;
		refreshEdit();
	}
});

const revert = writeSample(async ({ path, version }) => {
	await api('POST', 'revert', { path }, undefined, version);
	message(`Previous version restored: ${path}`);
});

// --- Import by drag and drop ---

// Converts anything the browser can decode to 44.1 kHz / 16 bits; WAV files already in that format are copied as is.
async function toSampleFile(file) {
	const bytes = await file.arrayBuffer();
	try {
		const wav = parseWav(bytes);
		if (wav.sampleRate === 44100 && wav.bits === 16) return bytes;
	} catch { /* Not a WAV we can read: let the browser decode it. */ }
	const buffer = await player.audioContext().decodeAudioData(bytes);
	const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, i) => buffer.getChannelData(i));
	return writeWav({ channels, sampleRate: buffer.sampleRate, bits: 16 });
}

// Copies a file into samplesfolder and returns its path there.
async function importSample(folder, file) {
	const path = `${folder}/${file.name.replace(/\.[^.]+$/, '')}.wav`;
	const bytes = await toSampleFile(file);
	await api('POST', 'import', { path }, bytes);
	samplePaths.push(path);
	sizes.set(path, bytes.byteLength);
	ui.samples.append(new Option(path));
	return path;
}

const importFiles = guarded(async files => {
	const known = program.layers.find(layer => layer.sample)?.sample;
	const folder = known?.includes('/') ? known.slice(0, known.lastIndexOf('/')) : program.name;
	for (const file of files) {
		const path = await importSample(folder, file);
		addLayer(path);
		message(`Imported: ${path}`);
	}
});

// --- New program and header export ---

function addProgram({ pc, file, version, data }) {
	const layers = fromJson(data);
	const tempo = tempoFromJson(data);
	programs.push({ pc, file, version, name: file.replace(/\.json$/, ''), layers, tempo, saved: toJsonText(layers, tempo), undo: [], lastChange: null });
	ui.program.append(new Option());
}

// One layer per sample of the chosen folder. Samples that are already in samplesfolder under the same folder name are used as they are.
const createProgram = guarded(async files => {
	if (writing || !files.length) return;
	const folder = files[0].webkitRelativePath.split('/')[0];
	const direct = files.filter(file => file.webkitRelativePath.split('/').length === 2);
	const picked = pickFolderSamples(direct.map(file => file.name)).map(index => direct[index]);
	if (!picked.length) throw new Error(`No sample in ${folder}`);
	const name = folder.toLowerCase().replace(/[^a-z0-9_-]/g, '');
	if (!name) throw new Error(`The folder name ${folder} does not give a program name`);
	if (programs.some(item => item.name === name)) throw new Error(`The program ${name} already exists`);

	writing = true;
	try {
		const paths = [];
		for (const [i, file] of picked.entries()) {
			message(`Importing ${i + 1}/${picked.length}: ${file.name}`);
			const target = `${folder}/${file.name.replace(/\.[^.]+$/, '')}.wav`.toLowerCase();
			paths.push(samplePaths.find(path => path.toLowerCase() === target) ?? await importSample(folder, file));
		}
		const text = toJsonText(newProgramLayers(paths));
		const created = await apiJson('POST', 'new-program', { file: `${name}.json` }, text);
		addProgram({ ...created, data: JSON.parse(text) });
		refreshDirty();
		openProgram(programs.length - 1);
		message(`Program created: ${name} (PC ${created.pc}, ${paths.length} samples from note ${kFirstNote})`);
	} finally {
		writing = false;
	}
});

const exportHeader = guarded(async () => {
	const text = toHeaderText(program, programs);
	if (!text) throw new Error(`${program.name}: no sample to export`);
	const fileName = headerFileName(program.name);
	if (window.showSaveFilePicker) {
		let handle;
		try {
			handle = await showSaveFilePicker({ suggestedName: fileName, types: [{ description: 'C++ header', accept: { 'text/x-c': ['.h'] } }] });
		} catch (error) {
			if (error.name === 'AbortError') return;
			throw error;
		}
		const writable = await handle.createWritable();
		await writable.write(text);
		await writable.close();
		message(`Exported: ${handle.name}`);
	} else {
		const link = element('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/plain' })), download: fileName });
		link.click();
		URL.revokeObjectURL(link.href);
		message(`Exported to the downloads folder: ${fileName}`);
	}
});

function stopPlayback() {
	lastPlayed = null;
	player.stop();
}

// --- Output meters ---

const kMeterFloorDb = -48;
const meterViews = player.outputNames.map((name, i) => {
	const level = element('div', { className: 'level' });
	const track = element('div', { className: 'track' });
	const number = element('span', { textContent: i + 1 });
	const view = element('div', { title: `Output ${i + 1}: ${name}` });
	track.append(level);
	view.append(track, number, element('span', { textContent: name.replace('Front ', 'F').replace('Rear ', 'R') }));
	ui.meters.append(view);
	return { level, number, value: 0 };
});

function refreshMeters() {
	player.outputLevels().forEach((peak, i) => {
		const view = meterViews[i];
		// Fast attack, slow release
		view.value = Math.max(peak, view.value * 0.85);
		const db = view.value > 0 ? gainToDb(view.value) : -Infinity;
		view.level.style.height = `${Math.max(0, Math.min(1, 1 - db / kMeterFloorDb)) * 100}%`;
		view.level.classList.toggle('clip', view.value > 1);
		view.number.classList.toggle('on', db > kMeterFloorDb);
	});
}

// --- Events ---

ui.program.addEventListener('change', () => { openProgram(ui.program.selectedIndex); ui.program.blur(); });
ui.save.addEventListener('click', save);
ui.addLayer.addEventListener('click', () => addLayer());
ui.newProgram.addEventListener('click', () => ui.folderInput.click());
ui.folderInput.addEventListener('change', () => {
	const files = [...ui.folderInput.files];
	ui.folderInput.value = '';
	createProgram(files);
});
ui.exportHeader.addEventListener('click', exportHeader);
ui.stop.addEventListener('click', stopPlayback);
ui.trim.addEventListener('click', () => trim(['start', 'end']));
ui.trimEnd.addEventListener('click', () => trim(['end']));
ui.toMono.addEventListener('click', toMono);
ui.normalize.addEventListener('change', () => editSample(({ edit }) => { edit.normalize = ui.normalize.checked; }));
ui.reset.addEventListener('click', () => editSample(sample => { sample.edit = defaultEdit(sample.wav.length); }));
ui.apply.addEventListener('click', apply);
ui.revert.addEventListener('click', revert);
ui.reveal.addEventListener('click', guarded(() => api('POST', 'reveal', { path: selectedSample().path })));

addEventListener('keydown', event => {
	if (ui.monoDialog.open) return;
	const command = event.metaKey || event.ctrlKey;
	const isText = event.target.matches('input:not([type=checkbox])');
	if (command && event.key === 's') { event.preventDefault(); document.activeElement.blur(); save(); return; }
	if (command && event.key === 'z' && !event.shiftKey && !isText) { event.preventDefault(); undo(); return; }
	if (event.key === 'Escape') { stopPlayback(); return; }
	if (command || isText || event.target.matches('select')) return;
	if (event.key === ' ') {
		event.preventDefault();
		if (selected && !event.repeat) togglePlay(selected);
	} else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
		event.preventDefault();
		const next = program.layers[program.layers.indexOf(selected) + (event.key === 'ArrowDown' ? 1 : -1)];
		if (!next) return;
		select(next, true);
		rowOf(next).scrollIntoView({ block: 'nearest' });
	} else if (event.key === 'Enter' && !event.target.matches('button')) {
		apply();
	}
});
// Space on a focused button would also click it.
addEventListener('keyup', event => { if (event.key === ' ' && event.target.matches('button, input[type=checkbox]')) event.preventDefault(); });

addEventListener('dragover', event => { event.preventDefault(); document.body.classList.add('dropping'); });
addEventListener('dragleave', event => { if (!event.relatedTarget) document.body.classList.remove('dropping'); });
addEventListener('drop', event => {
	event.preventDefault();
	document.body.classList.remove('dropping');
	importFiles([...event.dataTransfer.files]);
});
addEventListener('beforeunload', event => {
	if (programs.some(isDirty) || [...loaded.keys()].some(isEdited)) event.preventDefault();
});

// --- Start ---

player.setErrorHandler(text => message(text, true));

(function frame() {
	const position = player.playhead();
	const real = lastPlayed && resolveLayer(lastPlayed, programs);
	const shown = position !== null && selected && resolveLayer(selected, programs)?.sample === real?.sample ? position : null;
	if (shown !== waveform.playhead) {
		waveform.playhead = shown;
		waveform.drawPlayhead();
	}
	if (program) {
		program.layers.forEach((layer, i) => ui.rows.children[i]?.classList.toggle('playing', position !== null && layer === lastPlayed));
	}
	refreshMeters();
	requestAnimationFrame(frame);
})();

guarded(async () => {
	const state = await apiJson('GET', 'state');
	samplePaths = state.samples;
	samplePaths.forEach((path, i) => sizes.set(path, state.sizes[i]));
	ui.samples.append(...samplePaths.map(path => new Option(path)));
	state.programs.forEach(addProgram);
	refreshDirty();
	openProgram(0);
})();
