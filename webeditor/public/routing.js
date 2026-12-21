// Where a layer goes on the 8 outputs of the board, like SamplerVoice::mixDryToSum and MixBusArray::init.
import { dbToGain } from './edit.js';

// The quad buses (master, sample) go to outputs 5 to 8, clockwise from the front left.
export const outputNames = ['Kick', 'Snare', 'Toms', 'Hats', 'Front L', 'Front R', 'Rear R', 'Rear L'];
const monoBusOutput = { kick: 0, snare: 1, toms: 2, hats: 3 };
const kQuadBase = 4;
const fixedPairs = { front: [0, 1], rear: [2, 3], sideLeft: [0, 3], sideRight: [1, 2] };
const rotation = new Map(); // Dispatch group -> current channel, like QuadDispatch

export const balance = pan => ((100 - Math.max(0, Math.min(100, pan))) / 100) ** 2;

// Left and right channels in the quad bus, or null for all four. Moves the rotation of random, forward and backward.
export function resolveQuad(layer, isMono, random = Math.random) {
	if (layer.dispatch === 'all') return null;
	if (fixedPairs[layer.dispatch]) return fixedPairs[layer.dispatch];
	const current = rotation.get(layer.dispatchGroup) ?? 0;
	let left = current;
	let next = current;
	if (layer.dispatch === 'forward') next = (current + 1) % 4;
	else if (layer.dispatch === 'backward') left = next = (current + 3) % 4;
	else {
		const pick = Math.floor(random() * 3);
		left = next = pick >= current ? pick + 1 : pick;
	}
	rotation.set(layer.dispatchGroup, next);
	return [left, isMono ? left : (left + 1) % 4];
}

// List of { output, side, gain }: side is the channel of the sample (0 left, 1 right).
// The list only depends on the bus, the dispatch and quad, so the gains can be updated while playing.
export function outputGains(layer, isMono, quad) {
	const gain = dbToGain(layer.volume);
	const post = layer.dispatch === 'all' ? 0.707 : 0.501;
	const left = gain * balance(layer.pan) * post;
	const right = gain * balance(-layer.pan) * post;
	if (layer.bus in monoBusOutput) return [{ output: monoBusOutput[layer.bus], side: 0, gain: left }];
	const out = (channel, side, value) => ({ output: kQuadBase + channel, side, gain: value });
	if (!quad) {
		return isMono ? [0, 1, 2, 3].map(channel => out(channel, 0, gain)) : [out(0, 0, left), out(1, 1, right), out(2, 0, left), out(3, 1, right)];
	}
	const [l, r] = quad;
	if (isMono) return l === r ? [out(l, 0, gain)] : [out(l, 0, left), out(r, 0, left)];
	return [out(l, 0, left), out(r, 1, right)];
}
