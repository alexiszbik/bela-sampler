// Local web editor for program/*.json and samplesfolder/*.wav. No dependencies.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = process.env.SAMPLER_ROOT ?? path.join(here, '..');
const port = Number(process.env.PORT ?? 4480);
const dirs = {
	public: path.join(here, 'public'),
	program: path.join(root, 'program'),
	samples: path.join(root, 'samplesfolder'),
	backups: process.env.SAMPLER_BACKUPS ?? path.join(here, 'backups'),
};
const kMaxBody = 512 * 1024 * 1024;
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };

class HttpError extends Error {
	constructor(status, message) { super(message); this.status = status; }
}

function inside(dir, rel, extension) {
	const full = path.resolve(dir, rel ?? '');
	if (!full.startsWith(path.resolve(dir) + path.sep)) throw new HttpError(400, 'Chemin invalide');
	if (extension && path.extname(full).toLowerCase() !== extension) throw new HttpError(400, `Extension ${extension} attendue`);
	return full;
}

async function versionOf(file) {
	const stat = await fs.stat(file);
	return `${stat.mtimeMs}-${stat.size}`;
}

async function checkVersion(req, file) {
	if (req.headers['x-version'] !== await versionOf(file)) {
		throw new HttpError(409, 'Le fichier a changé sur le disque depuis son chargement. Recharge la page.');
	}
}

async function readBody(req) {
	const chunks = [];
	let size = 0;
	for await (const chunk of req) {
		size += chunk.length;
		if (size > kMaxBody) throw new HttpError(413, 'Fichier trop gros');
		chunks.push(chunk);
	}
	return Buffer.concat(chunks);
}

// Write next to the target then rename, so a crash never leaves a truncated file.
async function writeAtomic(file, data) {
	const temp = path.join(path.dirname(file), `.${path.basename(file)}.tmp`);
	await fs.writeFile(temp, data);
	await fs.rename(temp, file);
}

function checkWav(body) {
	if (body.length < 44 || body.toString('latin1', 0, 4) !== 'RIFF' || body.toString('latin1', 8, 12) !== 'WAVE') {
		throw new HttpError(400, 'WAV invalide');
	}
}

async function listBackups(rel) {
	const names = await fs.readdir(inside(dirs.backups, rel)).catch(() => []);
	return names.filter(name => /^\d+\.wav$/.test(name)).sort((a, b) => parseInt(a) - parseInt(b));
}

async function sampleInfo(rel, file) {
	return { version: await versionOf(file), backups: (await listBackups(rel)).length };
}

const routes = {
	'GET /api/state': async () => {
		const map = JSON.parse(await fs.readFile(path.join(dirs.program, 'program_map.json'), 'utf8'));
		const programs = await Promise.all(map.programs.map(async ({ pc, file }) => {
			const full = inside(dirs.program, file, '.json');
			const version = await versionOf(full);
			return { pc, file, version, data: JSON.parse(await fs.readFile(full, 'utf8')) };
		}));
		const entries = await fs.readdir(dirs.samples, { recursive: true });
		const samples = entries
			.filter(name => /\.wav$/i.test(name) && !path.basename(name).startsWith('.'))
			.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
		// File sizes in bytes, in the same order as samples
		const sizes = await Promise.all(samples.map(async name => (await fs.stat(path.join(dirs.samples, name))).size));
		return { programs, samples, sizes };
	},

	// Creates the program file and adds it to the map on the next free PC.
	'POST /api/new-program': async (req, query) => {
		const name = query.get('file');
		if (!/^[a-z0-9_-]+\.json$/.test(name ?? '') || name === 'program_map.json') throw new HttpError(400, 'Nom de programme invalide');
		const file = inside(dirs.program, name, '.json');
		const body = await readBody(req);
		try { JSON.parse(body.toString('utf8')); } catch { throw new HttpError(400, 'JSON invalide'); }
		const mapFile = path.join(dirs.program, 'program_map.json');
		const map = JSON.parse(await fs.readFile(mapFile, 'utf8'));
		if (map.programs.some(entry => entry.file === name)) throw new HttpError(409, `Le programme ${name} existe déjà`);
		await fs.writeFile(file, body, { flag: 'wx' }).catch(error => {
			throw error.code === 'EEXIST' ? new HttpError(409, `Le fichier ${name} existe déjà`) : error;
		});
		const pc = Math.max(-1, ...map.programs.map(entry => entry.pc)) + 1;
		map.programs.push({ pc, file: name });
		await writeAtomic(mapFile, JSON.stringify(map, null, 2).replaceAll('\n', '\r\n'));
		return { pc, file: name, version: await versionOf(file) };
	},

	'PUT /api/program': async (req, query) => {
		const file = inside(dirs.program, query.get('file'), '.json');
		const body = await readBody(req);
		try { JSON.parse(body.toString('utf8')); } catch { throw new HttpError(400, 'JSON invalide'); }
		await checkVersion(req, file);
		await writeAtomic(file, body);
		return { version: await versionOf(file) };
	},

	'GET /api/sample': async (req, query, res) => {
		const rel = query.get('path');
		const file = inside(dirs.samples, rel, '.wav');
		const info = await sampleInfo(rel, file);
		res.setHeader('X-Version', info.version);
		res.setHeader('X-Backups', info.backups);
		return fs.readFile(file);
	},

	'PUT /api/sample': async (req, query) => {
		const rel = query.get('path');
		const file = inside(dirs.samples, rel, '.wav');
		const body = await readBody(req);
		checkWav(body);
		await checkVersion(req, file);

		const backupDir = inside(dirs.backups, rel);
		await fs.mkdir(backupDir, { recursive: true });
		const last = (await listBackups(rel)).at(-1);
		const next = last ? parseInt(last) + 1 : 1;
		await fs.copyFile(file, path.join(backupDir, `${next}.wav`));

		await writeAtomic(file, body);
		return sampleInfo(rel, file);
	},

	'POST /api/revert': async (req, query) => {
		const rel = query.get('path');
		const file = inside(dirs.samples, rel, '.wav');
		const last = (await listBackups(rel)).at(-1);
		if (!last) throw new HttpError(404, 'Aucune version précédente');
		await checkVersion(req, file);
		const backup = path.join(inside(dirs.backups, rel), last);
		await writeAtomic(file, await fs.readFile(backup));
		await fs.unlink(backup);
		return sampleInfo(rel, file);
	},

	'POST /api/reveal': async (req, query) => {
		const file = inside(dirs.samples, query.get('path'), '.wav');
		await fs.access(file);
		await promisify(execFile)('open', ['-R', file]);
		return {};
	},

	'POST /api/import': async (req, query) => {
		const file = inside(dirs.samples, query.get('path'), '.wav');
		const body = await readBody(req);
		checkWav(body);
		await fs.mkdir(path.dirname(file), { recursive: true });
		await fs.writeFile(file, body, { flag: 'wx' }).catch(error => {
			throw error.code === 'EEXIST' ? new HttpError(409, 'Un sample du même nom existe déjà') : error;
		});
		return {};
	},
};

// Only accept requests from our own page: this server can overwrite files.
function checkOrigin(req) {
	const hosts = [`localhost:${port}`, `127.0.0.1:${port}`];
	const { host, origin } = req.headers;
	if (!hosts.includes(host) || (origin && !hosts.some(h => origin === `http://${h}`))) {
		throw new HttpError(403, 'Origine refusée');
	}
}

const server = http.createServer(async (req, res) => {
	res.setHeader('Cache-Control', 'no-store');
	try {
		checkOrigin(req);
		const url = new URL(req.url, 'http://localhost');
		const route = routes[`${req.method} ${url.pathname}`];
		if (route) {
			const result = await route(req, url.searchParams, res);
			const isBinary = Buffer.isBuffer(result);
			res.setHeader('Content-Type', isBinary ? 'audio/wav' : 'application/json');
			res.end(isBinary ? result : JSON.stringify(result));
			return;
		}
		if (req.method !== 'GET') throw new HttpError(404, 'Introuvable');
		const file = inside(dirs.public, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
		const data = await fs.readFile(file);
		res.setHeader('Content-Type', types[path.extname(file)] ?? 'application/octet-stream');
		res.end(data);
	} catch (error) {
		const status = error.status ?? (error.code === 'ENOENT' ? 404 : 500);
		if (status === 500) console.error(error);
		res.writeHead(status, { 'Content-Type': 'application/json' });
		res.end(JSON.stringify({ error: status === 404 && !error.status ? 'Fichier introuvable' : error.message }));
	}
});

const address = `http://localhost:${port}`;
const openBrowser = () => process.argv.includes('--open') && execFile('open', [address]);

server.on('error', error => {
	if (error.code !== 'EADDRINUSE') throw error;
	console.error(`Port ${port} déjà utilisé : l'éditeur tourne sans doute déjà (${address}).`);
	openBrowser();
	process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => {
	console.log(`Sample editor: ${address} (Ctrl-C pour quitter)`);
	openBrowser();
});
