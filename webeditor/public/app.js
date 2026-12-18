import { parseWav, writeWav } from './wav.js';
import { clampEdit, defaultEdit, findSound, gainToDb, isIdentity, normalizeGain, renderEdit } from './edit.js';
import { fromJson, isRef, newLayer, noteName, options, parseNotesToStop, resolveLayer, sortByNote, toJsonText, validate } from './model.js';
import * as player from './player.js';
import { Waveform } from './waveform.js';

const ui = Object.fromEntries([...document.querySelectorAll('[id]')].map(element => [element.id, element]));

let programs = [];
let samplePaths = [];
let program = null;
let selected = null;
let lastPlayed = null;
let writing = false;
const samples = new Map(); // path -> promise of { wav, edit, version, backups }
const loaded = new Map();  // path -> same object, once loaded

// --- Server ---

const kOffline = "L'éditeur ne répond plus : relance ./scripts/edit.sh et garde cette page ouverte, rien n'est perdu";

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
	const wav = parseWav(await response.arrayBuffer());
	if (!wav.length) throw new Error(`${path} est vide`);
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

const isEdited = path => loaded.has(path) && !isIdentity(loaded.get(path).edit, loaded.get(path).wav.length);
const selectedSample = () => loaded.get(selected && resolveLayer(selected, programs)?.sample);

async function play(layer, from = null) {
	lastPlayed = layer;
	const real = resolveLayer(layer, programs);
	if (!real?.sample) { player.stop(); return; }
	const sample = await loadSample(real.sample);
	if (lastPlayed !== layer) return; // Another row was triggered while loading.
	player.play(real, sample.wav, sample.edit, from);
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
		program.undo.push({ layers: structuredClone(program.layers), index: program.layers.indexOf(selected) });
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
	program.lastChange = null;
	renderRows();
	select(program.layers[step.index] ?? program.layers[0]);
	refreshDirty();
}

const isDirty = item => toJsonText(item.layers) !== item.saved;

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
		if (problem) throw new Error(`${item.name} : ${problem}`);
	}
	writing = true;
	try {
		for (const item of dirty) {
			const text = toJsonText(item.layers);
			item.version = (await apiJson('PUT', 'program', { file: item.file }, text, item.version)).version;
			item.saved = text;
		}
	} finally {
		writing = false;
		refreshDirty();
	}
	if (dirty.length) message(`Enregistré : ${dirty.map(item => item.name).join(', ')}`);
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
				player.updateLive(layer);
			},
			done: config.done,
		});
		dim();
		return input;
	};
	const choice = (key, values) => {
		const input = element('select');
		values.forEach(value => input.append(new Option(value || '–', value, false, value === layer[key])));
		const dim = () => input.classList.toggle('default', key !== 'mode' && layer[key] === values[0]);
		input.addEventListener('change', () => {
			change(null, () => { layer[key] = input.value; });
			dim();
			player.updateLive(layer);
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
		td.colSpan = 13;
		const target = element('span');
		const showTarget = () => { target.textContent = ` ${resolveLayer(layer, programs)?.sample ?? 'introuvable'}`; };
		const config = { min: 0, max: 127, step: 1, digits: 0, onSet: showTarget, done: () => select(layer, false) };
		td.append('Réf. programme ', number('refPc', config), ' note ', number('refMidiNote', config), target);
		showTarget();
	} else {
		const sample = element('input', { className: 'sample', value: layer.sample, placeholder: '(aucun : mute ou stop seulement)', spellcheck: false });
		sample.setAttribute('list', 'samples');
		const mark = () => sample.classList.toggle('missing', layer.sample !== '' && !samplePaths.includes(layer.sample));
		sample.addEventListener('change', () => {
			change(null, () => { layer.sample = sample.value.trim(); });
			mark();
			select(layer, true);
		});
		mark();
		cell(sample);
		cell(choice('mode', options.mode));
		cell(choice('bus', options.bus));
		cell(number('volume', { min: -80, max: 24, step: 0.5, fine: 0.1 }));
		cell(number('pitch', { min: -48, max: 48, step: 1, fine: 0.1 }));
		cell(number('pan', { min: -100, max: 100, step: 5, fine: 1 }));
		cell(choice('muteGroup', options.group));
		const notesToStop = element('input', {
			className: 'notesToStop', value: layer.notesToStop.join(', '), placeholder: '–', spellcheck: false,
			title: 'Notes MIDI arrêtées quand cette note est jouée, par exemple : 40, 41, 42',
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
		cell(number('granularSpeed', { min: 0.01, max: 16, step: 0.1, fine: 0.01 }));
	}

	const remove = element('button', { textContent: '✕', title: 'Supprimer ce layer (Cmd+Z pour annuler)', tabIndex: -1 });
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
		loadSample(path).then(() => { if (selected === layer) showSample(); }, error => message(`${path} : ${error.message}`, true));
	}
	if (listen && layer && ui.autoPlay.checked) guarded(play)(layer);
}

function addLayer(sample = '') {
	const note = selected?.midiNote ?? 36;
	const layer = newLayer(note, sample);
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

function listenToEdit() {
	if (selected && ui.autoPlay.checked) guarded(play)(selected);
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
	ui.sampleName.textContent = path || 'Aucun sample';
	const others = programs.filter(item => item !== program && item.layers.some(layer => layer.sample && layer.sample === path));
	ui.sharedWith.textContent = others.length ? `Aussi utilisé dans ${others.map(item => item.name).join(', ')}` : '';
	ui.tools.inert = !sample;
	ui.reveal.disabled = !sample;
	ui.sampleInfo.textContent = '';
	if (sample) {
		const { channels, sampleRate, bits, length } = sample.wav;
		const peak = channels.reduce((max, data) => data.reduce((m, v) => Math.max(m, Math.abs(v)), max), 0);
		ui.sampleInfo.textContent = `${channels.length > 1 ? 'stéréo' : 'mono'} · ${sampleRate} Hz · ${bits} bits · ${(length / sampleRate).toFixed(3)} s · crête ${formatDb(gainToDb(peak))}`;
	}
	refreshEdit();
}

function refreshEdit() {
	const sample = selectedSample();
	waveform.setSample(sample?.wav, sample?.edit);
	editFields.forEach(show => show());
	ui.normalize.checked = sample?.edit.normalize ?? false;
	ui.gainInfo.textContent = sample?.edit.normalize ? formatDb(gainToDb(normalizeGain(sample.wav.channels, sample.edit))) : '';
	const edited = Boolean(sample) && isEdited(sample.path);
	ui.apply.disabled = !edited;
	ui.reset.disabled = !edited;
	ui.revert.disabled = !sample?.backups;
	ui.revert.textContent = sample?.backups ? `Version précédente (${sample.backups})` : 'Version précédente';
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
		if (!sound) { message(`Rien au-dessus de ${threshold} dB`, true); return; }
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
	message(`Écrit : ${path}`);
});

const revert = writeSample(async ({ path, version }) => {
	await api('POST', 'revert', { path }, undefined, version);
	message(`Version précédente remise : ${path}`);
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

const importFiles = guarded(async files => {
	const known = program.layers.find(layer => layer.sample)?.sample;
	const folder = known?.includes('/') ? known.slice(0, known.lastIndexOf('/')) : program.name;
	for (const file of files) {
		const path = `${folder}/${file.name.replace(/\.[^.]+$/, '')}.wav`;
		await api('POST', 'import', { path }, await toSampleFile(file));
		samplePaths.push(path);
		ui.samples.append(new Option(path));
		addLayer(path);
		message(`Importé : ${path}`);
	}
});

// --- Events ---

ui.program.addEventListener('change', () => { openProgram(ui.program.selectedIndex); ui.program.blur(); });
ui.save.addEventListener('click', save);
ui.addLayer.addEventListener('click', () => addLayer());
ui.trim.addEventListener('click', () => trim(['start', 'end']));
ui.trimEnd.addEventListener('click', () => trim(['end']));
ui.normalize.addEventListener('change', () => editSample(({ edit }) => { edit.normalize = ui.normalize.checked; }));
ui.reset.addEventListener('click', () => editSample(sample => { sample.edit = defaultEdit(sample.wav.length); }));
ui.apply.addEventListener('click', apply);
ui.revert.addEventListener('click', revert);
ui.reveal.addEventListener('click', guarded(() => api('POST', 'reveal', { path: selectedSample().path })));

addEventListener('keydown', event => {
	const command = event.metaKey || event.ctrlKey;
	const isText = event.target.matches('input:not([type=checkbox])');
	if (command && event.key === 's') { event.preventDefault(); document.activeElement.blur(); save(); return; }
	if (command && event.key === 'z' && !event.shiftKey && !isText) { event.preventDefault(); undo(); return; }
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
	requestAnimationFrame(frame);
})();

guarded(async () => {
	const state = await apiJson('GET', 'state');
	samplePaths = state.samples;
	ui.samples.append(...samplePaths.map(path => new Option(path)));
	programs = state.programs.map(({ pc, file, version, data }) => {
		const layers = fromJson(data);
		return { pc, file, version, name: file.replace(/\.json$/, ''), layers, saved: toJsonText(layers), undo: [], lastChange: null };
	});
	ui.program.append(...programs.map(() => new Option()));
	refreshDirty();
	openProgram(0);
})();
