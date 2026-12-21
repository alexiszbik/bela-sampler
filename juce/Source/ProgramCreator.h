#pragma once

#include "ProgramEditorBank.h"

#include <juce_core/juce_core.h>

#include <string>
#include <vector>

// Builds a new program from a folder of samples and registers it in the program map.
class ProgramCreator
{
public:
	static constexpr int kFirstMidiNote = 36;
	static constexpr int kLastMidiNote = 127;

	// Returns the created program file name, or an empty string on failure.
	static std::string createFromFolder(ProgramEditorBank& bank,
		const juce::File& sampleFolder,
		const juce::File& samplesRoot);

private:
	static std::string programFileForPc(int pc);
	static juce::Array<juce::File> findSampleFiles(const juce::File& sampleFolder);
	static std::vector<ProgramSlotDesc> buildSlots(const juce::Array<juce::File>& sampleFiles,
		const juce::File& samplesRoot);
};
