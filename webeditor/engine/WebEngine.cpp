// Thin C interface around SamplerEngine for the web editor. All the audio code comes from src/.

#include "MixBusArray.h"
#include "ProgramBank.h"
#include "Sample.h"
#include "SamplerEngine.h"
#include "SamplerLog.h"

#include <string>
#include <vector>

#define EXPORT extern "C" __attribute__((used, visibility("default")))

namespace {
constexpr size_t kNumPlayers = 32;
constexpr size_t kMaxFrames = 128;
constexpr size_t kChannels = MixBusArray::kMasterChannelCount;

std::vector<Sample> gSamples;
ProgramBank gProgramBank;
SamplerEngine gEngine;
float gOutput[kMaxFrames * kChannels];

void ignoreLog(const char*) {
}
}

EXPORT void engineInit(double sampleRate) {
	samplerLogSetHandler(ignoreLog);
	gEngine.init(&gProgramBank, sampleRate, kNumPlayers);
}

// Must be called before changing the samples: the voices read them directly.
EXPORT void engineStop() {
	gEngine.stopAll();
}

EXPORT void engineClearSamples() {
	gSamples.clear();
}

// A new sample can move the others in memory: the program must be loaded again after it.
EXPORT int engineLoadSample(const char* filePath, const char* name) {
	Sample loaded;
	if(!loaded.load(filePath, name)) {
		return 0;
	}

	for(Sample& sample : gSamples) {
		if(sample.getName() == name) {
			sample = std::move(loaded);
			return 1;
		}
	}

	gSamples.push_back(std::move(loaded));
	return 1;
}

EXPORT int engineLoadProgram(const char* programFolder) {
	return gProgramBank.load(programFolder, gSamples) ? static_cast<int>(gProgramBank.getActiveProgram()->getSlotCount()) : 0;
}

EXPORT void enginePlaySlot(int index, int velocity) {
	Program* program = gProgramBank.getActiveProgram();
	if(program == nullptr || index < 0 || static_cast<size_t>(index) >= program->getSlotCount()) {
		return;
	}

	gEngine.triggerSlot(program->getSlots()[static_cast<size_t>(index)], velocity);
}

// Same control change as on the board: 60 to 187 BPM.
EXPORT void engineSetTempo(int tempo) {
	gEngine.onControlChange(10, tempo - 60, kCommonChannel);
}

// Interleaved, one channel per output of the board.
EXPORT const float* engineProcess(int frameCount) {
	for(size_t i = 0; i < static_cast<size_t>(frameCount) && i < kMaxFrames; ++i) {
		float* frame = gOutput + i * kChannels;
		for(size_t channel = 0; channel < kChannels; ++channel) {
			frame[channel] = 0.f;
		}
		gEngine.nextSamples(frame, kChannels);
	}
	return gOutput;
}
