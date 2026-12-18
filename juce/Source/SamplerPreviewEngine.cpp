#include "SamplerPreviewEngine.h"

#include "SamplerLog.h"

namespace {
Program::SlotMode toProgramSlotMode(ProgramSlotMode mode) {
	switch(mode) {
		case ProgramSlotMode::Mono:
			return Program::SlotMode::Mono;
		case ProgramSlotMode::Gate:
			return Program::SlotMode::Gate;
		default:
			return Program::SlotMode::Poly;
	}
}

Program::SlotPlayMode toProgramSlotPlayMode(ProgramSlotPlayMode playMode) {
	return playMode == ProgramSlotPlayMode::Granular
		? Program::SlotPlayMode::Granular
		: Program::SlotPlayMode::Normal;
}

Program::Slot makePreviewSlot(const ProgramSlotDesc& desc, const Sample* samplePtr) {
	Program::Slot slot;
	slot.id = 0;
	slot.midiNote = desc.midiNote;
	slot.sample = samplePtr;
	slot.mode = toProgramSlotMode(desc.mode);
	slot.muteGroup = desc.muteGroup;
	slot.pitchSemitones = desc.pitchSemitones;
	slot.playMode = toProgramSlotPlayMode(desc.playMode);
	slot.granularSpeed = desc.granularSpeed;
	slot.reversed = desc.reversed;
	slot.volumeDb = desc.volumeDb;
	slot.bus = desc.bus;
	slot.pan = desc.pan;
	slot.dispatch = desc.dispatch;
	slot.dispatchGroup = desc.dispatchGroup;
	return slot;
}
}

QuadDispatch& SamplerPreviewEngine::dispatchStateFor(Program::Slot& slot) {
	if(isDispatchGroupAssigned(slot.dispatchGroup)) {
		return previewDispatchGroups[dispatchGroupIndex(slot.dispatchGroup)];
	}

	return previewLocalDispatchState;
}

void SamplerPreviewEngine::prepare(double inSampleRate, int inBlockSize) {
	sampleRate = inSampleRate;
	blockSize = inBlockSize;
	voice.init(sampleRate);
	(void)blockSize;
}

void SamplerPreviewEngine::stop() {
	voice.stop();
}

bool SamplerPreviewEngine::ensureSampleLoaded(const juce::File& sampleFile,
	const std::string& relativePath) {
	if(!sampleFile.existsAsFile()) {
		SAMPLER_LOG("Preview: file not found: %s\n", sampleFile.getFullPathName().toRawUTF8());
		return false;
	}

	if(loadedSamplePath == relativePath) {
		return true;
	}

	if(!sample.load(sampleFile.getFullPathName().toStdString(), relativePath)) {
		SAMPLER_LOG("Preview: could not load: %s\n", sampleFile.getFullPathName().toRawUTF8());
		return false;
	}

	loadedSamplePath = relativePath;
	return true;
}

void SamplerPreviewEngine::playSlot(const ProgramSlotDesc& slotDesc, const juce::File& sampleFile) {
	stop();

	if(slotDesc.sample.empty()) {
		return;
	}

	if(!ensureSampleLoaded(sampleFile, slotDesc.sample)) {
		return;
	}

	Program::Slot slot = makePreviewSlot(slotDesc, &sample);
	voice.playOn(slot, 127, 2, dispatchStateFor(slot));

	if(onSamplePreviewed) {
		const std::string displayName = sample.getName().empty() ? slotDesc.sample : sample.getName();
		onSamplePreviewed(sample, slotDesc.reversed, slotDesc.volumeDb, displayName);
	}
}

void SamplerPreviewEngine::mixInto(float* const* output, int numChannels, int numSamples) {
	if(numChannels <= 0 || numSamples <= 0 || output == nullptr) {
		return;
	}

	for(int sampleIndex = 0; sampleIndex < numSamples; ++sampleIndex) {
		float stereo[2] = {0.f, 0.f};
		voice.nextSamples(stereo, 2);

		if(output[0] != nullptr) {
			output[0][sampleIndex] += stereo[0];
		}

		if(numChannels > 1 && output[1] != nullptr) {
			output[1][sampleIndex] += stereo[1];
		}
	}
}

void SamplerPreviewEngine::invalidateCachedSample(const std::string& relativePath) {
	if(loadedSamplePath == relativePath) {
		loadedSamplePath.clear();
	}
}
