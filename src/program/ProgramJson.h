#pragma once

#include "DispatchGroup.h"
#include "MuteGroup.h"
#include "MixBusNames.h"
#include "SlotDispatch.h"
#include "SlotRef.h"

#include <string>
#include <vector>

enum class ProgramSlotMode {
	Poly,
	Mono,
	Gate
};

enum class ProgramSlotPlayMode {
	Normal,
	Granular
};

// BPM, for the programs that have no tempo. Same value in the web editor.
constexpr float kDefaultProgramTempo = 120.f;

struct ProgramSlotDesc {
	int midiNote = 0;
	std::string sample;
	ProgramSlotMode mode = ProgramSlotMode::Poly;
	MuteGroup muteGroup = MuteGroup::None;
	float pitchSemitones = 0.f;
	ProgramSlotPlayMode playMode = ProgramSlotPlayMode::Normal;
	float granularSpeed = 1.f;
	bool reversed = false;
	float volumeDb = 0.f;
	float pan = 0.f;
	MixBusIndex bus = kBusMaster;
	SlotDispatch dispatch = SlotDispatch::Front;
	DispatchGroup dispatchGroup = DispatchGroup::None;
	std::vector<int> notesToStop;
	bool tempoAdapt = false;
	float programTempo = kDefaultProgramTempo;
	int refPc = -1;
	int refMidiNote = 0;

	bool isSlotRef() const { return isSlotRefPc(refPc); }
};

class ProgramJson
{
public:
	static constexpr const char* kModePoly = "poly";
	static constexpr const char* kModeMono = "mono";
	static constexpr const char* kModeGate = "gate";
	static constexpr const char* kPlayModeNormal = "normal";
	static constexpr const char* kPlayModeGranular = "granular";
	static constexpr const char* kMuteGroupA = "A";
	static constexpr const char* kMuteGroupB = "B";
	static constexpr const char* kMuteGroupC = "C";
	static constexpr const char* kMuteGroupD = "D";
	static constexpr const char* kDispatchFront = "front";
	static constexpr const char* kDispatchRear = "rear";
	static constexpr const char* kDispatchSideLeft = "sideLeft";
	static constexpr const char* kDispatchSideRight = "sideRight";
	static constexpr const char* kDispatchAll = "all";
	static constexpr const char* kDispatchRandom = "random";
	static constexpr const char* kDispatchForward = "forward";
	static constexpr const char* kDispatchBackward = "backward";
	static constexpr const char* kNotesToStop = "notesToStop";
	static constexpr const char* kRefPc = "refPc";
	static constexpr const char* kRefMidiNote = "refMidiNote";

	bool parseFile(const std::string& filepath, std::vector<ProgramSlotDesc>& slots);

private:
	bool readFile(const std::string& filepath);
	bool findSlotsArray();
	bool parseSlots(std::vector<ProgramSlotDesc>& slots);
	bool parseSlotGroup(std::vector<ProgramSlotDesc>& slots);
	bool parseLayersArray(std::vector<ProgramSlotDesc>& layers);
	bool parseLayerObject(ProgramSlotDesc& slot);
	bool parseMode(ProgramSlotMode& mode);
	bool parseMuteGroup(MuteGroup& muteGroup);
	bool parseDispatchGroup(DispatchGroup& dispatchGroup);
	bool parsePitch(float& pitch);
	bool parsePan(float& pan);
	bool parsePlayMode(ProgramSlotPlayMode& playMode);
	bool parseReversed(bool& reversed);
	bool parseBool(bool& value);
	bool parseBus(MixBusIndex& bus);
	bool parseDispatch(SlotDispatch& dispatch);
	bool parseNotesToStop(std::vector<int>& notesToStop);

	void skipSpace();
	bool matchLiteral(char expected);
	bool parseInt(int& out);
	bool parseFloat(float& out);
	bool parseQuotedString(std::string& out);
	bool matchKey(const char* key);
	void skipValue();

	std::string content;
	const char* cursor = nullptr;
	float programTempo = kDefaultProgramTempo;

	static constexpr const char* kMidiNote = "midiNote";
	static constexpr const char* kSample = "sample";
	static constexpr const char* kMode = "mode";
	static constexpr const char* kMuteGroup = "muteGroup";
	static constexpr const char* kPitch = "pitch";
	static constexpr const char* kPan = "pan";
	static constexpr const char* kPlayMode = "playmode";
	static constexpr const char* kGranularSpeed = "granularSpeed";
	static constexpr const char* kReversed = "reversed";
	static constexpr const char* kTempoAdapt = "tempoAdapt";
	static constexpr const char* kTempo = "tempo";
	static constexpr const char* kVolume = "volume";
	static constexpr const char* kBus = "bus";
	static constexpr const char* kDispatch = "dispatch";
	static constexpr const char* kDispatchGroup = "dispatchGroup";
	static constexpr const char* kLayers = "layers";
	static constexpr const char* kSlots = "slots";
};
