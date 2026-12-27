#include "SamplePlayer.h"

#include <cmath>

static const double kGrainDurationSec = 0.08;

// The next grain can start a bit before or after its theoretical position, where it best continues the current one.
// Otherwise the two grains partly cancel each other when they overlap. 10 ms on each side is a full period at 50 Hz.
static const double kSearchRangeSec = 0.01;
static const int kSearchCoarseStep = 4; // Samples between two positions of the first pass
static const int kSearchFineCount = 2 * (kSearchCoarseStep - 1); // Second pass, around the best one
static const double twoPi = 2.0 * M_PI;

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
	for(Grain& grain : grains) {
		grain.readPos = 0.0;
		grain.phase = 1.0;
	}
}

float SamplePlayer::hannEnvelope(double phase) const {
	return static_cast<float>(0.5 * (1.0 - std::cos(twoPi * phase)));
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

	grain.readPos = searchBest;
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

// Normalised correlation between the end of the current grain and a grain that would start at this position.
float SamplePlayer::similarity(double candidate) const {
	const double length = sample->getSampleLengthDouble();
	const double last = candidate + searchStride * static_cast<double>(kSearchPoints - 1);
	const bool isInside = candidate >= 0.0 && candidate < length && last >= 0.0 && last < length;

	float product = 0.f;
	float energy = 1e-9f;
	for(unsigned int channel = 0; channel < sampleChannelCount; ++channel) {
		const float* data = sample->getChannelSamples(channel);
		const float* reference = searchReference[channel];
		for(int i = 0; i < kSearchPoints; ++i) {
			const double index = candidate + searchStride * static_cast<double>(i);
			const float value = isInside ? data[static_cast<int>(index)] : sampleAt(index, channel);
			product += value * reference[i];
			energy += value * value;
		}
	}

	return product / std::sqrt(energy);
}

void SamplePlayer::startSearch(const Grain& currentGrain) {
	const double direction = isReversed ? -1.0 : 1.0;
	const double overlap = grainHop * srSpeed * static_cast<double>(granularPitch);
	const int range = static_cast<int>(kSearchRangeSec * srSpeed * playingSampleRate);

	// Where the current grain will be when the next one starts
	const double referencePos = currentGrain.readPos + direction * overlap;
	searchStride = direction * overlap / static_cast<double>(kSearchPoints);
	for(unsigned int channel = 0; channel < sampleChannelCount; ++channel) {
		for(int i = 0; i < kSearchPoints; ++i) {
			searchReference[channel][i] = sampleAt(referencePos + searchStride * static_cast<double>(i), channel);
		}
	}

	searchBest = sequentialPos;
	searchCoarseBest = sequentialPos;
	searchBestScore = similarity(sequentialPos);
	searchIndex = 0;
	searchCount = isSequenceFinished() ? 0 : 2 * (range / kSearchCoarseStep) + kSearchFineCount;
}

void SamplePlayer::searchStep() {
	const int coarseCount = searchCount - kSearchFineCount;
	const bool isCoarse = searchIndex < coarseCount;
	const int index = isCoarse ? searchIndex : searchIndex - coarseCount;

	// 1, -1, 2, -2...
	int offset = index / 2 + 1;
	if(index % 2 == 1) {
		offset = -offset;
	}
	const double candidate = isCoarse ? sequentialPos + offset * kSearchCoarseStep : searchCoarseBest + offset;
	++searchIndex;

	// Without a loop, a grain cannot start outside of the sample
	if(!isLoop && (candidate < 0.0 || candidate >= sample->getSampleLengthDouble())) {
		return;
	}

	const float score = similarity(candidate);
	if(score > searchBestScore) {
		searchBestScore = score;
		searchBest = candidate;
		if(isCoarse) {
			searchCoarseBest = candidate;
		}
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
	sample->tableRead(grain.readPos, grainOut, mixChannelCount, isLoop);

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
