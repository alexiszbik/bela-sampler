#include "ProgramCreator.h"

#include "ProgramWriter.h"
#include "SamplerLog.h"
#include "SharedAudioFormatManager.h"

namespace {
struct NaturalFileNameComparator {
	static int compareElements(const juce::File& first, const juce::File& second) {
		return first.getFileName().compareNatural(second.getFileName());
	}
};
}

std::string ProgramCreator::createFromFolder(ProgramEditorBank& bank,
	const juce::File& sampleFolder,
	const juce::File& samplesRoot) {
	if(!sampleFolder.isAChildOf(samplesRoot)) {
		SAMPLER_LOG("Editor: sample folder must be inside %s\n", samplesRoot.getFullPathName().toRawUTF8());
		return {};
	}

	const juce::Array<juce::File> sampleFiles = findSampleFiles(sampleFolder);
	if(sampleFiles.isEmpty()) {
		SAMPLER_LOG("Editor: no samples found in %s\n", sampleFolder.getFullPathName().toRawUTF8());
		return {};
	}

	ProgramMapEntry entry;
	entry.pc = bank.nextFreePc();
	entry.file = programFileForPc(entry.pc);

	const std::string programPath = bank.filepathForFile(entry.file);
	if(juce::File(programPath).exists()) {
		SAMPLER_LOG("Editor: %s already exists, not overwriting\n", programPath.c_str());
		return {};
	}

	std::vector<ProgramSlotDesc> slots = buildSlots(sampleFiles, samplesRoot);
	if(!ProgramWriter::writeProgram(programPath, slots)) {
		SAMPLER_LOG("Editor: could not write %s\n", programPath.c_str());
		return {};
	}

	bank.addProgram(entry, std::move(slots));

	const std::string mapPath = bank.filepathForFile(ProgramMapJson::kMapFilename);
	if(!ProgramWriter::writeProgramMap(mapPath, bank.getProgramMap())) {
		SAMPLER_LOG("Editor: could not write %s\n", mapPath.c_str());
		return {};
	}

	SAMPLER_LOG("Editor: created %s (PC %d, %zu samples)\n",
		entry.file.c_str(),
		entry.pc,
		bank.slotsForFile(entry.file).size());
	return entry.file;
}

std::string ProgramCreator::programFileForPc(int pc) {
	return "program" + juce::String(pc).paddedLeft('0', 2).toStdString() + ".json";
}

juce::Array<juce::File> ProgramCreator::findSampleFiles(const juce::File& sampleFolder) {
	juce::Array<juce::File> files = sampleFolder.findChildFiles(juce::File::findFiles | juce::File::ignoreHiddenFiles,
		false,
		SharedAudioFormatManager::get().getWildcardForAllFormats());

	NaturalFileNameComparator comparator;
	files.sort(comparator);
	return files;
}

std::vector<ProgramSlotDesc> ProgramCreator::buildSlots(const juce::Array<juce::File>& sampleFiles,
	const juce::File& samplesRoot) {
	constexpr int kMaxSlots = kLastMidiNote - kFirstMidiNote + 1;
	if(sampleFiles.size() > kMaxSlots) {
		SAMPLER_LOG("Editor: only the first %d samples are mapped\n", kMaxSlots);
	}

	std::vector<ProgramSlotDesc> slots;
	const int slotCount = juce::jmin(sampleFiles.size(), kMaxSlots);
	slots.reserve(static_cast<size_t>(slotCount));

	for(int i = 0; i < slotCount; ++i) {
		ProgramSlotDesc slot;
		slot.midiNote = kFirstMidiNote + i;
		slot.sample = sampleFiles[i].getRelativePathFrom(samplesRoot)
			.replaceCharacter('\\', '/')
			.toStdString();
		slots.push_back(std::move(slot));
	}

	return slots;
}
