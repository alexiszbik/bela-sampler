#include "ProgramJson.h"

#include "MixBusNames.h"
#include "PitchHelper.h"
#include "PanHelper.h"

#include "SamplerLog.h"

#include <cctype>
#include <cstdio>
#include <cstdlib>
#include <cstring>

bool ProgramJson::readFile(const std::string& filepath) {
	FILE* file = fopen(filepath.c_str(), "rb");
	if(file == nullptr) {
		return false;
	}

	if(fseek(file, 0, SEEK_END) != 0) {
		fclose(file);
		return false;
	}

	const long fileSize = ftell(file);
	if(fileSize < 0) {
		fclose(file);
		return false;
	}

	if(fseek(file, 0, SEEK_SET) != 0) {
		fclose(file);
		return false;
	}

	content.resize(static_cast<size_t>(fileSize));
	const size_t bytesRead = fread(&content[0], 1, static_cast<size_t>(fileSize), file);
	fclose(file);

	if(bytesRead != static_cast<size_t>(fileSize)) {
		content.clear();
		return false;
	}

	cursor = content.c_str();
	return true;
}

void ProgramJson::skipSpace() {
	while(*cursor != '\0' && std::isspace(static_cast<unsigned char>(*cursor))) {
		++cursor;
	}
}

bool ProgramJson::matchLiteral(char expected) {
	skipSpace();
	if(*cursor != expected) {
		return false;
	}

	++cursor;
	return true;
}

bool ProgramJson::parseInt(int& out) {
	skipSpace();
	char* end = nullptr;
	const long value = std::strtol(cursor, &end, 10);
	if(end == cursor) {
		return false;
	}

	out = static_cast<int>(value);
	cursor = end;
	return true;
}

bool ProgramJson::parseFloat(float& out) {
	skipSpace();
	char* end = nullptr;
	const double value = std::strtod(cursor, &end);
	if(end == cursor) {
		return false;
	}

	out = static_cast<float>(value);
	cursor = end;
	return true;
}

bool ProgramJson::parseQuotedString(std::string& out) {
	skipSpace();
	if(*cursor != '"') {
		return false;
	}

	++cursor;
	out.clear();
	while(*cursor != '\0' && *cursor != '"') {
		if(*cursor == '\\') {
			++cursor;
			if(*cursor == '\0') {
				return false;
			}
		}

		out += *cursor;
		++cursor;
	}

	if(*cursor != '"') {
		return false;
	}

	++cursor;
	return true;
}

bool ProgramJson::matchKey(const char* key) {
	const char* start = cursor;
	skipSpace();
	if(*cursor != '"') {
		cursor = start;
		return false;
	}

	++cursor;
	while(*key != '\0') {
		if(*cursor != *key) {
			cursor = start;
			return false;
		}

		++cursor;
		++key;
	}

	if(*cursor != '"') {
		cursor = start;
		return false;
	}

	++cursor;
	return true;
}

void ProgramJson::skipValue() {
	skipSpace();
	if(*cursor == '"') {
		std::string ignored;
		parseQuotedString(ignored);
		return;
	}

	if(*cursor == '{') {
		int depth = 0;
		do {
			if(*cursor == '{') {
				++depth;
			} else if(*cursor == '}') {
				--depth;
			}

			++cursor;
		} while(*cursor != '\0' && depth > 0);
		return;
	}

	if(*cursor == '[') {
		int depth = 0;
		do {
			if(*cursor == '[') {
				++depth;
			} else if(*cursor == ']') {
				--depth;
			}

			++cursor;
		} while(*cursor != '\0' && depth > 0);
		return;
	}

	while(*cursor != '\0' && *cursor != ',' && *cursor != '}' && *cursor != ']') {
		++cursor;
	}
}

bool ProgramJson::parseMode(ProgramSlotMode& mode) {
	std::string modeName;
	if(!parseQuotedString(modeName)) {
		return false;
	}

	if(modeName == kModeMono) {
		mode = ProgramSlotMode::Mono;
	} else if(modeName == kModePoly) {
		mode = ProgramSlotMode::Poly;
	} else if(modeName == kModeGate) {
		mode = ProgramSlotMode::Gate;
	} else {
		return false;
	}

	return true;
}

bool ProgramJson::parseDispatchGroup(DispatchGroup& dispatchGroup) {
	std::string groupName;
	if(!parseQuotedString(groupName)) {
		return false;
	}

	if(groupName == kMuteGroupA) {
		dispatchGroup = DispatchGroup::A;
	} else if(groupName == kMuteGroupB) {
		dispatchGroup = DispatchGroup::B;
	} else if(groupName == kMuteGroupC) {
		dispatchGroup = DispatchGroup::C;
	} else if(groupName == kMuteGroupD) {
		dispatchGroup = DispatchGroup::D;
	} else {
		return false;
	}

	return true;
}

bool ProgramJson::parseMuteGroup(MuteGroup& muteGroup) {
	std::string groupName;
	if(!parseQuotedString(groupName)) {
		return false;
	}

	if(groupName == kMuteGroupA) {
		muteGroup = MuteGroup::A;
	} else if(groupName == kMuteGroupB) {
		muteGroup = MuteGroup::B;
	} else if(groupName == kMuteGroupC) {
		muteGroup = MuteGroup::C;
	} else if(groupName == kMuteGroupD) {
		muteGroup = MuteGroup::D;
	} else {
		return false;
	}

	return true;
}

bool ProgramJson::parsePitch(float& pitch) {
	if(!parseFloat(pitch)) {
		return false;
	}

	pitch = clampPitchSemitones(pitch);
	return true;
}

bool ProgramJson::parsePan(float& pan) {
	if(!parseFloat(pan)) {
		return false;
	}

	pan = clampPan(pan);
	return true;
}

bool ProgramJson::parsePlayMode(ProgramSlotPlayMode& playMode) {
	std::string playModeName;
	if(!parseQuotedString(playModeName)) {
		return false;
	}

	if(playModeName == kPlayModeNormal) {
		playMode = ProgramSlotPlayMode::Normal;
	} else if(playModeName == kPlayModeGranular) {
		playMode = ProgramSlotPlayMode::Granular;
	} else {
		return false;
	}

	return true;
}

bool ProgramJson::parseReversed(bool& reversed) {
	int value = 0;
	if(!parseInt(value)) {
		return false;
	}

	if(value == 0) {
		reversed = false;
	} else if(value == 1) {
		reversed = true;
	} else {
		return false;
	}

	return true;
}

bool ProgramJson::parseBool(bool& value) {
	skipSpace();
	for(const bool candidate : {true, false}) {
		const std::string literal = candidate ? "true" : "false";
		if(literal.compare(0, literal.size(), cursor, strnlen(cursor, literal.size())) == 0) {
			cursor += literal.size();
			value = candidate;
			return true;
		}
	}

	return false;
}

bool ProgramJson::parseNotesToStop(std::vector<int>& notesToStop) {
	notesToStop.clear();

	if(!matchLiteral('[')) {
		return false;
	}

	while(*cursor != '\0') {
		skipSpace();
		if(*cursor == ']') {
			++cursor;
			return true;
		}

		int note = 0;
		if(!parseInt(note) || note < 0 || note > 127) {
			return false;
		}
		notesToStop.push_back(note);

		skipSpace();
		if(*cursor == ',') {
			++cursor;
		}
	}

	return false;
}

bool ProgramJson::parseDispatch(SlotDispatch& dispatch) {
	std::string dispatchName;
	if(!parseQuotedString(dispatchName)) {
		return false;
	}

	if(dispatchName == kDispatchFront) {
		dispatch = SlotDispatch::Front;
	} else if(dispatchName == kDispatchRear) {
		dispatch = SlotDispatch::Rear;
	} else if(dispatchName == kDispatchSideLeft) {
		dispatch = SlotDispatch::SideLeft;
	} else if(dispatchName == kDispatchSideRight) {
		dispatch = SlotDispatch::SideRight;
	} else if(dispatchName == kDispatchAll) {
		dispatch = SlotDispatch::All;
	} else if(dispatchName == kDispatchRandom) {
		dispatch = SlotDispatch::Random;
	} else if(dispatchName == kDispatchForward) {
		dispatch = SlotDispatch::Forward;
	} else if(dispatchName == kDispatchBackward) {
		dispatch = SlotDispatch::Backward;
	} else {
		return false;
	}

	return true;
}

bool ProgramJson::parseBus(MixBusIndex& bus) {
	skipSpace();

	if(*cursor == '"') {
		std::string nickname;
		if(!parseQuotedString(nickname)) {
			return false;
		}

		if(!mixBusIndexFromNickname(nickname, bus)) {
			SAMPLER_LOG("ProgramJson: unknown bus nickname: %s\n", nickname.c_str());
			return false;
		}

		return true;
	}

	int busInt = 0;
	if(!parseInt(busInt)) {
		return false;
	}

	if(busInt < kBusMaster || busInt >= kBusCount) {
		SAMPLER_LOG("ProgramJson: bus index out of range: %d\n", busInt);
		return false;
	}

	bus = static_cast<MixBusIndex>(busInt);
	return true;
}

bool ProgramJson::parseLayerObject(ProgramSlotDesc& slot) {
	slot = ProgramSlotDesc{};

	if(!matchLiteral('{')) {
		return false;
	}

	bool hasSample = false;
	bool hasMuteGroup = false;
	bool hasRef = false;

	while(*cursor != '\0') {
		skipSpace();
		if(*cursor == '}') {
			++cursor;
			break;
		}

		if(matchKey(kSample)) {
			if(!matchLiteral(':') || !parseQuotedString(slot.sample)) {
				return false;
			}
			hasSample = true;
		} else if(matchKey(kMode)) {
			if(!matchLiteral(':') || !parseMode(slot.mode)) {
				return false;
			}
		} else if(matchKey(kMuteGroup)) {
			if(!matchLiteral(':') || !parseMuteGroup(slot.muteGroup)) {
				return false;
			}
			hasMuteGroup = slot.muteGroup != MuteGroup::None;
		} else if(matchKey(kPitch)) {
			if(!matchLiteral(':') || !parsePitch(slot.pitchSemitones)) {
				return false;
			}
		} else if(matchKey(kPan)) {
			if(!matchLiteral(':') || !parsePan(slot.pan)) {
				return false;
			}
		} else if(matchKey(kPlayMode)) {
			if(!matchLiteral(':') || !parsePlayMode(slot.playMode)) {
				return false;
			}
		} else if(matchKey(kGranularSpeed)) {
			if(!matchLiteral(':') || !parseFloat(slot.granularSpeed) || slot.granularSpeed <= 0.f) {
				return false;
			}
		} else if(matchKey(kReversed)) {
			if(!matchLiteral(':') || !parseReversed(slot.reversed)) {
				return false;
			}
		} else if(matchKey(kTempoAdapt)) {
			if(!matchLiteral(':') || !parseBool(slot.tempoAdapt)) {
				return false;
			}
		} else if(matchKey(kVolume)) {
			if(!matchLiteral(':') || !parseFloat(slot.volumeDb)) {
				return false;
			}
		} else if(matchKey(kBus)) {
			if(!matchLiteral(':') || !parseBus(slot.bus)) {
				return false;
			}
		} else if(matchKey(kDispatch)) {
			if(!matchLiteral(':') || !parseDispatch(slot.dispatch)) {
				return false;
			}
		} else if(matchKey(kDispatchGroup)) {
			if(!matchLiteral(':') || !parseDispatchGroup(slot.dispatchGroup)) {
				return false;
			}
		} else if(matchKey(kNotesToStop)) {
			if(!matchLiteral(':') || !parseNotesToStop(slot.notesToStop)) {
				return false;
			}
		} else if(matchKey(kRefPc)) {
			if(!matchLiteral(':') || !parseInt(slot.refPc)) {
				return false;
			}
			hasRef = true;
		} else if(matchKey(kRefMidiNote)) {
			if(!matchLiteral(':') || !parseInt(slot.refMidiNote)) {
				return false;
			}
		} else {
			skipValue();
		}

		skipSpace();
		if(*cursor == ',') {
			++cursor;
		}
	}

	if(hasRef && hasSample) {
		return false;
	}

	if(hasRef) {
		return slot.refPc >= 0 && slot.refMidiNote >= 0 && slot.refMidiNote <= 127;
	}

	return hasSample || hasMuteGroup || !slot.notesToStop.empty();
}

bool ProgramJson::parseLayersArray(std::vector<ProgramSlotDesc>& layers) {
	if(!matchLiteral('[')) {
		return false;
	}

	size_t layerCount = 0;

	while(*cursor != '\0') {
		skipSpace();
		if(*cursor == ']') {
			++cursor;
			break;
		}

		const char* layerStart = cursor;
		ProgramSlotDesc layer;
		if(parseLayerObject(layer)) {
			layers.push_back(layer);
			layerCount++;
		} else {
			cursor = layerStart;
			skipValue();
		}

		skipSpace();
		if(*cursor == ',') {
			++cursor;
		}
	}

	return layerCount > 0;
}

bool ProgramJson::parseSlotGroup(std::vector<ProgramSlotDesc>& slots) {
	if(!matchLiteral('{')) {
		return false;
	}

	int midiNote = 0;
	bool hasNote = false;
	std::vector<ProgramSlotDesc> layers;

	while(*cursor != '\0') {
		skipSpace();
		if(*cursor == '}') {
			++cursor;
			break;
		}

		if(matchKey(kMidiNote)) {
			if(!matchLiteral(':') || !parseInt(midiNote)) {
				return false;
			}
			hasNote = true;
		} else if(matchKey(kLayers)) {
			if(!matchLiteral(':') || !parseLayersArray(layers)) {
				return false;
			}
		} else {
			skipValue();
		}

		skipSpace();
		if(*cursor == ',') {
			++cursor;
		}
	}

	if(!hasNote || layers.empty()) {
		return false;
	}

	for(ProgramSlotDesc& layer : layers) {
		layer.midiNote = midiNote;
		layer.programTempo = programTempo;
		slots.push_back(layer);
	}

	return true;
}

bool ProgramJson::findSlotsArray() {
	cursor = content.c_str();
	skipSpace();
	if(!matchLiteral('{')) {
		return false;
	}

	while(*cursor != '\0') {
		skipSpace();
		if(*cursor == '}') {
			return false;
		}

		if(matchKey(kSlots)) {
			if(!matchLiteral(':') || !matchLiteral('[')) {
				return false;
			}

			return true;
		}

		// Written before the slots
		if(matchKey(kTempo)) {
			float tempo = 0.f;
			if(matchLiteral(':') && parseFloat(tempo) && tempo > 0.f) {
				programTempo = tempo;
			}
		}

		skipValue();
		skipSpace();
		if(*cursor == ',') {
			++cursor;
		}
	}

	return false;
}

bool ProgramJson::parseSlots(std::vector<ProgramSlotDesc>& slots) {
	while(*cursor != '\0') {
		skipSpace();
		if(*cursor == ']') {
			++cursor;
			break;
		}

		if(!parseSlotGroup(slots)) {
			return false;
		}

		skipSpace();
		if(*cursor == ',') {
			++cursor;
		}
	}

	return !slots.empty();
}

bool ProgramJson::parseFile(const std::string& filepath, std::vector<ProgramSlotDesc>& slots) {
	slots.clear();
	content.clear();
	cursor = nullptr;
	programTempo = kDefaultProgramTempo;

	if(!readFile(filepath)) {
		SAMPLER_LOG("ProgramJson: could not open %s\n", filepath.c_str());
		return false;
	}

	if(!findSlotsArray()) {
		SAMPLER_LOG("ProgramJson: missing slots array in %s\n", filepath.c_str());
		return false;
	}

	if(!parseSlots(slots)) {
		SAMPLER_LOG("ProgramJson: invalid slot in %s\n", filepath.c_str());
		return false;
	}

	return true;
}
