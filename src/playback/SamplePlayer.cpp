#include "SamplePlayer.h"

#include <algorithm>
#include <array>
#include <cmath>

static const double kGrainDurationSec = 0.08;

// The next grain can start a bit before or after its theoretical position, where it best continues the current one.
// Otherwise the two grains partly cancel each other when they overlap. 10 ms on each side is a full period at 50 Hz.
static const double kSearchRangeSec = 0.01;
static const int kMinSearchStep = 4; // Samples between two points, and between two tested positions
static const int kMaxPointAverage = 8; // Samples averaged in each point
static const int kFillChunk = 16; // Points prepared at once
static const float kInvalidScore = -1e9f;

static const int kEnvelopeSize = 1024;

static const std::array<float, kEnvelopeSize + 1>& hannTable() {
	static const std::array<float, kEnvelopeSize + 1> table = [] {
		std::array<float, kEnvelopeSize + 1> values;
		for(int i = 0; i <= kEnvelopeSize; ++i) {
			values[i] = static_cast<float>(0.5 * (1.0 - std::cos(2.0 * M_PI * i / kEnvelopeSize)));
		}
		return values;
	}();
	return table;
}

void SamplePlayer::accumulateGrainOutput(float* grainMix, size_t mixChannelCount, const float* voiceOut, float level) {
	if(sampleChannelCount <= 1) {
		grainMix[0] += voiceOut[0] * level;
		return;
	}

	for(size_t channel = 0; channel < mixChannelCount && channel < 2; channel++) {
		grainMix[channel] += voiceOut[channel] * level;
	}
}

void SamplePlayer::init(double inPlayingSampleRate) {
	playingSampleRate = inPlayingSampleRate;
	grainOutputLength = playingSampleRate * kGrainDurationSec;
	grainPhaseIncrement = 1.0 / grainOutputLength;
	grainHop = grainOutputLength * 0.5;
	envelope = hannTable().data();
	updateSrSpeed();
}

void SamplePlayer::setSample(const Sample* newSample) {
	sample = newSample;
	if(sample != nullptr) {
		sampleChannelCount = sample->getChannelCount() > 1 ? 2u : 1u;
	} else {
		sampleChannelCount = 1;
	}

	updateSrSpeed();
	resetPlaybackState();
	isPlaying = false;
}

void SamplePlayer::trigger() {
	readPos = 0.0;
	resetGranularState();

	if(isReversed && sample != nullptr && sample->getLength() > 0) {
		readPos = sample->getSampleLengthDouble() - 1.0;
		sequentialPos = readPos;
	}

	isPlaying = true;
}

void SamplePlayer::stop() {
	isPlaying = false;
	isLoop = false;
}

void SamplePlayer::setPlayMode(EPlayerMode pm) {
	if(playMode == pm) {
		return;
	}

	playMode = pm;
	readPos = 0.0;
	resetGranularState();
}

void SamplePlayer::updateSrSpeed() {
	if(sample == nullptr) {
		srSpeed = 1.0;
		return;
	}

	srSpeed = static_cast<double>(sample->getSampleRate()) / playingSampleRate;
}

void SamplePlayer::resetPlaybackState() {
	readPos = 0.0;
	speed = 1.f;
	granularSpeed = 1.f;
	granularPitch = 1.f;
	isReversed = false;
	isPlaying = false;
	resetGranularState();
}

void SamplePlayer::resetGranularState() {
	sequentialPos = 0.0;
	grainHopCounter = 0.0;
	nextGrainIndex = 0;
	hasStartedGrains = false;
	searchIndex = 0;
	searchCount = 0;
	searchOffsetCount = 0;
	for(Grain& grain : grains) {
		grain.readPos = 0.0;
		grain.phase = 1.0;
	}
}

float SamplePlayer::hannEnvelope(double phase) const {
	const float position = static_cast<float>(phase) * static_cast<float>(kEnvelopeSize);
	const int index = std::min(static_cast<int>(position), kEnvelopeSize - 1);
	const float fraction = position - static_cast<float>(index);
	return envelope[index] + fraction * (envelope[index + 1] - envelope[index]);
}

void SamplePlayer::wrapSampleIndex(double& index) const {
	if(sample == nullptr) {
		return;
	}

	const double length = sample->getSampleLengthDouble();
	if(isLoop) {
		if(index < 0.0 || index >= length) {
			index -= length * std::floor(index / length);
			if(index >= length) { // Rounding of a tiny negative index
				index = 0.0;
			}
		}
	} else if(isReversed) {
		if(index < 0.0) {
			index = 0.0;
		}
	} else if(index >= length) {
		index = length;
	}
}

bool SamplePlayer::isSequenceFinished() const {
	if(isLoop) {
		return false;
	}

	return isReversed ? sequentialPos <= 0.0 : sequentialPos >= sample->getSampleLengthDouble();
}

void SamplePlayer::advanceSequence() {
	const double step = grainHop * srSpeed * static_cast<double>(granularSpeed);
	sequentialPos += isReversed ? -step : step;
	wrapSampleIndex(sequentialPos);
}

// Two identical grains half a grain apart: their envelopes add up to 1, so the attack of the sample is kept.
void SamplePlayer::startGrains() {
	for(Grain& grain : grains) {
		grain.readPos = sequentialPos;
	}
	grains[0].phase = 0.5;
	grains[1].phase = 0.0;
	nextGrainIndex = 0;

	advanceSequence();
	startSearch(grains[1]);
}

void SamplePlayer::spawnGrain(Grain& grain) {
	if(isSequenceFinished()) {
		return;
	}

	while(searchIndex < searchCount) {
		searchStep();
	}

	grain.readPos = findBestPosition();
	wrapSampleIndex(grain.readPos);
	grain.phase = 0.0;

	advanceSequence();
	startSearch(grain);
}

float SamplePlayer::sampleAt(double index, unsigned int channel) const {
	if(isLoop) {
		wrapSampleIndex(index);
	} else if(index < 0.0) {
		return 0.f;
	}

	const size_t position = static_cast<size_t>(index);
	return position < sample->getLength() ? sample->getChannelSamples(channel)[position] : 0.f;
}

// The search works on a light copy of the sample: mono, with one averaged point every searchStride samples.
float SamplePlayer::searchPoint(double index) const {
	const double direction = isReversed ? -1.0 : 1.0;
	const int count = std::min(searchStride, kMaxPointAverage);
	const double first = std::min(index, index + direction * (count - 1));

	float sum = 0.f;
	if(first >= 0.0 && first + count <= sample->getSampleLengthDouble()) {
		const int start = static_cast<int>(first);
		for(unsigned int channel = 0; channel < sampleChannelCount; ++channel) {
			const float* data = sample->getChannelSamples(channel) + start;
			for(int i = 0; i < count; ++i) {
				sum += data[i];
			}
		}
		return sum;
	}

	for(unsigned int channel = 0; channel < sampleChannelCount; ++channel) {
		for(int i = 0; i < count; ++i) {
			sum += sampleAt(first + i, channel);
		}
	}
	return sum;
}

double SamplePlayer::searchPosition(int offsetIndex) const {
	const double direction = isReversed ? -1.0 : 1.0;
	return sequentialPos + direction * static_cast<double>((offsetIndex - searchOffsetCount / 2) * searchStride);
}

void SamplePlayer::startSearch(const Grain& currentGrain) {
	const double direction = isReversed ? -1.0 : 1.0;
	const double overlap = grainHop * srSpeed * static_cast<double>(granularPitch);
	const int range = static_cast<int>(kSearchRangeSec * srSpeed * playingSampleRate);

	searchIndex = 0;
	searchCount = 0;
	searchOffsetCount = 0;

	// Where the current grain will be when the next one starts
	searchReferencePos = currentGrain.readPos + direction * overlap;

	// Nothing to align at the end of the sample, or when the next grain already continues the current one
	if(isSequenceFinished() || std::fabs(searchReferencePos - sequentialPos) < 0.01) {
		return;
	}

	const int minStrideForOverlap = static_cast<int>(overlap / kMaxSearchPoints) + 1;
	const int minStrideForRange = range / (kMaxSearchOffsets / 2) + 1;
	searchStride = std::max(kMinSearchStep, std::max(minStrideForOverlap, minStrideForRange));
	searchPointCount = std::max(1, static_cast<int>(overlap / searchStride));
	searchOffsetCount = 2 * (range / searchStride) + 1;
	searchFillCount = 2 * searchPointCount + searchOffsetCount;
	searchCount = (searchFillCount + kFillChunk - 1) / kFillChunk + searchOffsetCount;
}

// Same duration for every step: prepare a few points, or test one position.
void SamplePlayer::searchStep() {
	const int offset = searchIndex - (searchCount - searchOffsetCount);

	if(offset >= 0) {
		searchScores[offset] = similarity(offset);
	} else {
		const double direction = isReversed ? -1.0 : 1.0;
		const int begin = searchIndex * kFillChunk;
		const int end = std::min(begin + kFillChunk, searchFillCount);
		for(int i = begin; i < end; ++i) {
			if(i < searchPointCount) {
				searchReference[i] = searchPoint(searchReferencePos + direction * i * searchStride);
			} else {
				searchArea[i - searchPointCount] = searchPoint(searchPosition(i - searchPointCount));
			}
		}
	}
	++searchIndex;
}

// Normalised correlation between the end of the current grain and a grain that would start at this position.
float SamplePlayer::similarity(int offsetIndex) const {
	// Without a loop, a grain cannot start outside of the sample
	const double position = searchPosition(offsetIndex);
	if(!isLoop && (position < 0.0 || position >= sample->getSampleLengthDouble())) {
		return kInvalidScore;
	}

	// Four sums at once, for the vector unit of the processor
	const float* candidate = searchArea + offsetIndex;
	float products[4] = {};
	float energies[4] = {};
	int i = 0;
	for(; i + 4 <= searchPointCount; i += 4) {
		for(int lane = 0; lane < 4; ++lane) {
			const float value = candidate[i + lane];
			products[lane] += value * searchReference[i + lane];
			energies[lane] += value * value;
		}
	}
	for(; i < searchPointCount; ++i) {
		products[0] += candidate[i] * searchReference[i];
		energies[0] += candidate[i] * candidate[i];
	}

	const float product = products[0] + products[1] + products[2] + products[3];
	const float energy = energies[0] + energies[1] + energies[2] + energies[3];
	return product / std::sqrt(energy + 1e-9f);
}

double SamplePlayer::findBestPosition() const {
	if(searchOffsetCount == 0) {
		return sequentialPos;
	}

	// From the center: the theoretical position wins when nothing is better, in a silence for example
	const int center = searchOffsetCount / 2;
	int best = center;
	for(int distance = 1; distance <= center; ++distance) {
		if(searchScores[center + distance] > searchScores[best]) {
			best = center + distance;
		}
		if(searchScores[center - distance] > searchScores[best]) {
			best = center - distance;
		}
	}

	// The real maximum is between two tested positions: top of the parabola through the three best points
	double shift = 0.0;
	if(best > 0 && best < searchOffsetCount - 1) {
		const float before = searchScores[best - 1];
		const float after = searchScores[best + 1];
		const float curve = before - 2.f * searchScores[best] + after;
		if(before > kInvalidScore && after > kInvalidScore && curve < -1e-9f) {
			shift = std::max(-0.5f, std::min(0.5f, 0.5f * (before - after) / curve));
		}
	}

	const double direction = isReversed ? -1.0 : 1.0;
	return searchPosition(best) + direction * shift * searchStride;
}

// Same result as Sample::tableRead, faster: the position is always inside of the sample here.
void SamplePlayer::readGrain(double position, float* out) const {
	const int length = static_cast<int>(sample->getLength());
	const int index = std::min(static_cast<int>(position), length - 1);
	const float fraction = static_cast<float>(position - static_cast<double>(index));

	int nextIndex = index + 1;
	if(nextIndex >= length) {
		nextIndex = isLoop ? 0 : length - 1;
	}

	for(unsigned int channel = 0; channel < sampleChannelCount; ++channel) {
		const float* data = sample->getChannelSamples(channel);
		out[channel] = data[index] + fraction * (data[nextIndex] - data[index]);
	}
}

void SamplePlayer::processGrain(Grain& grain, float* grainMix, size_t mixChannelCount, double grainReadSpeed) {
	if(grain.phase >= 1.0) {
		return;
	}

	if(!isLoop && ((isReversed && grain.readPos <= 0.0) || (!isReversed && grain.readPos >= sample->getSampleLengthDouble()))) {
		grain.phase = 1.0;
		return;
	}

	float grainOut[2] = {0.f, 0.f};
	readGrain(grain.readPos, grainOut);

	const float env = hannEnvelope(grain.phase);
	accumulateGrainOutput(grainMix, mixChannelCount, grainOut, env);

	const double direction = isReversed ? -1.0 : 1.0;
	grain.readPos += grainReadSpeed * direction;
	wrapSampleIndex(grain.readPos);

	grain.phase += grainPhaseIncrement;
}

void SamplePlayer::nextSamplesNormal(float* buf, size_t bufSize) {
	const double length = sample->getSampleLengthDouble();
	if(!isLoop && ((isReversed && readPos <= 0.0) || (!isReversed && readPos >= length))) {
		isPlaying = false;
		return;
	}

	const double playbackSpeed = static_cast<double>(speed) * srSpeed;
	const double direction = isReversed ? -1.0 : 1.0;

	float voiceOut[2] = {0.f, 0.f};
	sample->tableRead(readPos, voiceOut, bufSize, isLoop);

	if(sampleChannelCount <= 1) {
		buf[0] = voiceOut[0];
		if(bufSize > 1) {
			buf[1] = voiceOut[0];
		}
	} else {
		for(size_t channel = 0; channel < bufSize; channel++) {
			buf[channel] = voiceOut[channel];
		}
	}

	readPos += playbackSpeed * direction;
	wrapSampleIndex(readPos);

	if(!isLoop && ((isReversed && readPos <= 0.0) || (!isReversed && readPos >= length))) {
		isPlaying = false;
	}
}

void SamplePlayer::nextSamplesGranular(float* buf, size_t bufSize) {
	if(granularSpeed <= 0.f || granularPitch <= 0.f) {
		return;
	}

	if(isSequenceFinished()) {
		bool hasActiveGrain = false;
		for(const Grain& grain : grains) {
			if(grain.phase < 1.0) {
				hasActiveGrain = true;
				break;
			}
		}
		if(!hasActiveGrain) {
			isPlaying = false;
			return;
		}
	}

	const double grainReadSpeed = srSpeed * static_cast<double>(granularPitch);

	// The grains always overlap by half: the speed only changes how far apart they are read in the sample.
	if(!hasStartedGrains) {
		startGrains();
		hasStartedGrains = true;
		grainHopCounter = grainHop;
	} else if(grainHopCounter <= 0.0) {
		spawnGrain(grains[nextGrainIndex]);
		nextGrainIndex = 1 - nextGrainIndex;
		grainHopCounter = grainHop;
	}

	// Spread the search over the whole hop, to keep the CPU load constant
	const double progress = 1.0 - (grainHopCounter - 1.0) / grainHop;
	while(searchIndex < searchCount && searchIndex < progress * searchCount) {
		searchStep();
	}

	float grainMix[2] = {0.f, 0.f};

	for(Grain& grain : grains) {
		processGrain(grain, grainMix, bufSize, grainReadSpeed);
	}

	if(sampleChannelCount <= 1) {
		buf[0] = grainMix[0];
		if(bufSize > 1) {
			buf[1] = grainMix[0];
		}
	} else {
		for(size_t channel = 0; channel < bufSize; channel++) {
			buf[channel] = grainMix[channel];
		}
	}

	grainHopCounter -= 1.0;
}

void SamplePlayer::nextSamples(float* buf, size_t bufSize) {
	bufSize = 2;
	if(!isPlaying || sample == nullptr || sample->getLength() == 0) {
		return;
	}

	if(playMode == Normal) {
		if(speed <= 0.f) {
			return;
		}
		nextSamplesNormal(buf, bufSize);
	} else {
		nextSamplesGranular(buf, bufSize);
	}
}
