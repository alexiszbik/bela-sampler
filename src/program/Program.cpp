#include "Program.h"

#include "MixBusNames.h"
#include "ProgramBank.h"
#include "ProgramJson.h"

#include "SamplerLog.h"

namespace {
std::string getBaseName(const std::string& path) {
	const size_t pos = path.find_last_of('/');
	if(pos == std::string::npos) {
		return path;
	}

	return path.substr(pos + 1);
}

const Sample* findSampleByName(const std::vector<Sample>& samples, const std::string& sampleName) {
	for(const Sample& sample : samples) {
		const std::string& path = sample.getName();
		if(path == sampleName || getBaseName(path) == sampleName) {
			return &sample;
		}

		if(sampleName.size() <= path.size()
			&& path.compare(path.size() - sampleName.size(), sampleName.size(), sampleName) == 0) {
			return &sample;
		}
	}

	return nullptr;
}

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

const char* slotModeName(Program::SlotMode mode) {
	switch(mode) {
		case Program::SlotMode::Mono:
			return ProgramJson::kModeMono;
		case Program::SlotMode::Gate:
			return ProgramJson::kModeGate;
		default:
			return ProgramJson::kModePoly;
	}
}

Program::SlotPlayMode toProgramSlotPlayMode(ProgramSlotPlayMode playMode) {
	return playMode == ProgramSlotPlayMode::Granular
		? Program::SlotPlayMode::Granular
		: Program::SlotPlayMode::Normal;
}

const char* muteGroupName(MuteGroup muteGroup) {
	switch(muteGroup) {
		case MuteGroup::A:
			return ProgramJson::kMuteGroupA;
		case MuteGroup::B:
			return ProgramJson::kMuteGroupB;
		case MuteGroup::C:
			return ProgramJson::kMuteGroupC;
		case MuteGroup::D:
			return ProgramJson::kMuteGroupD;
		default:
			return nullptr;
	}
}
}

void Program::addSlot(const ProgramSlotDesc& desc, const Sample* sample) {
	slots.push_back({
		slots.size(),
		desc.midiNote,
		sample,
		toProgramSlotMode(desc.mode),
		desc.muteGroup,
		desc.pitchSemitones,
		toProgramSlotPlayMode(desc.playMode),
		desc.granularSpeed,
		desc.reversed,
		desc.volumeDb,
		desc.bus,
		desc.pan,
		desc.dispatch,
		desc.dispatchGroup,
		QuadDispatch{},
		desc.notesToStop,
		desc.tempoAdapt,
		desc.programTempo
	});
}

void Program::cloneSlotFrom(const Slot& source, int localMidiNote) {
	Slot cloned;
	cloned.id = slots.size();
	cloned.midiNote = localMidiNote;
	cloned.sample = source.sample;
	cloned.mode = source.mode;
	cloned.muteGroup = source.muteGroup;
	cloned.pitchSemitones = source.pitchSemitones;
	cloned.playMode = source.playMode;
	cloned.granularSpeed = source.granularSpeed;
	cloned.reversed = source.reversed;
	cloned.volumeDb = source.volumeDb;
	cloned.bus = source.bus;
	cloned.pan = source.pan;
	cloned.dispatch = source.dispatch;
	cloned.dispatchGroup = source.dispatchGroup;
	cloned.localDispatchState = QuadDispatch{};
	cloned.notesToStop = source.notesToStop;
	cloned.tempoAdapt = source.tempoAdapt;
	cloned.programTempo = source.programTempo;
	slots.push_back(cloned);
}

bool Program::resolvePendingSlotRefsOnce(ProgramBank& bank) {
	if(pendingSlotRefs.empty()) {
		return false;
	}

	bool resolvedAny = false;
	std::vector<PendingSlotRef> remaining;

	for(const PendingSlotRef& pending : pendingSlotRefs) {
		Program* targetProgram = bank.getProgramByPc(pending.refPc);
		if(targetProgram == nullptr) {
			SAMPLER_LOG("Program: ref PC %d not found for local note %d\n",
				pending.refPc,
				pending.localMidiNote);
			remaining.push_back(pending);
			continue;
		}

		bool foundLayer = false;
		for(const Slot& targetSlot : targetProgram->getSlots()) {
			if(targetSlot.midiNote != pending.refMidiNote) {
				continue;
			}

			foundLayer = true;
			cloneSlotFrom(targetSlot, pending.localMidiNote);
			resolvedAny = true;
		}

		if(!foundLayer) {
			remaining.push_back(pending);
		}
	}

	pendingSlotRefs = std::move(remaining);
	return resolvedAny;
}

void Program::finalizeUnresolvedSlotRefs() {
	for(const PendingSlotRef& pending : pendingSlotRefs) {
		SAMPLER_LOG("Program: unresolved ref PC %d note %d -> local note %d\n",
			pending.refPc,
			pending.refMidiNote,
			pending.localMidiNote);
	}

	pendingSlotRefs.clear();
}

QuadDispatch& Program::dispatchStateFor(Slot& slot) {
	if(isDispatchGroupAssigned(slot.dispatchGroup)) {
		return dispatchGroups[dispatchGroupIndex(slot.dispatchGroup)];
	}

	return slot.localDispatchState;
}

bool Program::loadFromFile(const std::string& filepath, const std::vector<Sample>& samples) {
	slots.clear();
	pendingSlotRefs.clear();
	for(QuadDispatch& group : dispatchGroups) {
		group = QuadDispatch{};
	}

	std::vector<ProgramSlotDesc> slotDescs;
	ProgramJson programJson;
	if(!programJson.parseFile(filepath, slotDescs)) {
		return false;
	}

	for(const ProgramSlotDesc& slotDesc : slotDescs) {
		if(slotDesc.isSlotRef()) {
			pendingSlotRefs.push_back({
				slotDesc.midiNote,
				slotDesc.refPc,
				slotDesc.refMidiNote
			});
			continue;
		}

		const char* groupName = muteGroupName(slotDesc.muteGroup);

		if(slotDesc.sample.empty()) {
			if(slotDesc.muteGroup == MuteGroup::None && slotDesc.notesToStop.empty()) {
				SAMPLER_LOG("Program: slot note=%d missing sample\n", slotDesc.midiNote);
				continue;
			}

			addSlot(slotDesc, nullptr);
			SAMPLER_LOG("Program slot: id=%zu note=%d mute-only muteGroup=%s bus=%s\n",
				slots.back().id,
				slotDesc.midiNote,
				groupName != nullptr ? groupName : "-",
				mixBusNickname(slotDesc.bus));
			continue;
		}

		const Sample* sample = findSampleByName(samples, slotDesc.sample);
		if(sample == nullptr) {
			SAMPLER_LOG("Program: sample not found: %s\n", slotDesc.sample.c_str());
			continue;
		}

		addSlot(slotDesc, sample);

		SAMPLER_LOG("Program slot: id=%zu note=%d sample=%s mode=%s bus=%s\n",
			slots.back().id,
			slotDesc.midiNote,
			slotDesc.sample.c_str(),
			slotModeName(slots.back().mode),
			mixBusNickname(slotDesc.bus));
	}

	if(slots.empty() && pendingSlotRefs.empty()) {
		SAMPLER_LOG("Program: no valid slots loaded from %s\n", filepath.c_str());
		return false;
	}

	return true;
}
