#pragma once

#include "Sample.h"

class SamplePlayer
{
public:
	enum EPlayerMode {
		Normal,
		Granular
	};

	struct Grain {
		double readPos = 0.0;
		double phase = 1.0;
	};

public:
	void init(double playingSampleRate);
	void setSample(const Sample* sample);

	void nextSamples(float* buf, size_t bufSize);

	void trigger();
	void stop();
	bool getIsPlaying() const { return isPlaying; }

	void setSpeed(float newSpeed) { speed = newSpeed; }
	void setLoop(bool loopState) { isLoop = loopState; }
	void setReversed(bool reversedState) { isReversed = reversedState; }
	void setPlayMode(EPlayerMode pm);
	void setGranularSpeed(float newSpeed) { granularSpeed = newSpeed; }
	void setGranularPitch(float newPitch) { granularPitch = newPitch; }

private:
	static constexpr int kMaxSearchPoints = 256; // Points compared for each position of the next grain
	static constexpr int kMaxSearchOffsets = 512; // Positions tested for the next grain

	void nextSamplesNormal(float* buf, size_t bufSize);
	void nextSamplesGranular(float* buf, size_t bufSize);
	void startGrains();
	void spawnGrain(Grain& grain);
	bool isSequenceFinished() const;
	void advanceSequence();
	void startSearch(const Grain& currentGrain);
	void searchStep();
	float sampleAt(double index, unsigned int channel) const;
	float searchPoint(double index) const;
	double searchPosition(int offsetIndex) const;
	float similarity(int offsetIndex) const;
	double findBestPosition() const;
	void readGrain(double position, float* out) const;
	void processGrain(Grain& grain, float* grainMix, size_t mixChannelCount, double grainReadSpeed);
	void accumulateGrainOutput(float* grainMix, size_t mixChannelCount, const float* voiceOut, float level);
	float hannEnvelope(double phase) const;
	void resetPlaybackState();
	void resetGranularState();
	void wrapSampleIndex(double& index) const;
	void updateSrSpeed();

	const Sample* sample = nullptr;
	unsigned int sampleChannelCount = 1;

	double readPos = 0.0;
	double playingSampleRate = 44100.0;
	double srSpeed = 1.0;

	const float* envelope = nullptr;
	double grainOutputLength = 0.0;
	double grainPhaseIncrement = 0.0;
	double grainHop = 0.0;
	double grainHopCounter = 0.0;
	double sequentialPos = 0.0;

	Grain grains[2];
	int nextGrainIndex = 0;
	bool hasStartedGrains = false;

	// Search of the start of the next grain, spread over the current one.
	int searchIndex = 0;
	int searchCount = 0;
	int searchFillCount = 0;
	int searchOffsetCount = 0;
	int searchPointCount = 0;
	int searchStride = 1;
	double searchReferencePos = 0.0;
	float searchReference[kMaxSearchPoints] = {};
	float searchArea[kMaxSearchPoints + kMaxSearchOffsets + 1] = {};
	float searchScores[kMaxSearchOffsets + 1] = {};

	float speed = 1.f;
	float granularSpeed = 1.f;
	float granularPitch = 1.f;

	EPlayerMode playMode = Normal;
	bool isLoop = false;
	bool isReversed = false;
	bool isPlaying = false;
};
