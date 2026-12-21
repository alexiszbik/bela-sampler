#include "ProgramRenamer.h"

#include "ProgramWriter.h"
#include "SamplerLog.h"

#include <juce_core/juce_core.h>

std::string ProgramRenamer::normalizeFilename(const std::string& requestedName) {
	juce::String name = juce::String(requestedName).trim();
	if(name.isEmpty() || name.containsChar('/') || name.containsChar('\\')) {
		return {};
	}

	if(name.endsWithIgnoreCase(".json")) {
		name = name.dropLastCharacters(5);
	}

	name = name.trim();
	if(name.isEmpty()) {
		return {};
	}

	return (name + ".json").toStdString();
}

std::string ProgramRenamer::rename(ProgramEditorBank& bank,
	const std::string& oldFile,
	const std::string& requestedName) {
	const std::string newFile = normalizeFilename(requestedName);
	if(newFile.empty()) {
		SAMPLER_LOG("Editor: invalid program name\n");
		return {};
	}

	if(newFile == ProgramMapJson::kMapFilename) {
		SAMPLER_LOG("Editor: cannot use reserved name %s\n", ProgramMapJson::kMapFilename);
		return {};
	}

	if(newFile == oldFile) {
		return oldFile;
	}

	const juce::File oldPath(bank.filepathForFile(oldFile));
	const juce::File newPath(bank.filepathForFile(newFile));

	if(newPath.exists()) {
		SAMPLER_LOG("Editor: %s already exists, not overwriting\n", newFile.c_str());
		return {};
	}

	if(!oldPath.existsAsFile()) {
		SAMPLER_LOG("Editor: %s not found on disk\n", oldFile.c_str());
		return {};
	}

	if(!oldPath.moveFileTo(newPath)) {
		SAMPLER_LOG("Editor: could not rename %s to %s\n", oldFile.c_str(), newFile.c_str());
		return {};
	}

	if(!bank.renameProgram(oldFile, newFile)) {
		newPath.moveFileTo(oldPath);
		SAMPLER_LOG("Editor: could not update bank after rename\n");
		return {};
	}

	const std::string mapPath = bank.filepathForFile(ProgramMapJson::kMapFilename);
	if(!ProgramWriter::writeProgramMap(mapPath, bank.getProgramMap())) {
		SAMPLER_LOG("Editor: could not write %s\n", mapPath.c_str());
		return {};
	}

	SAMPLER_LOG("Editor: renamed %s -> %s\n", oldFile.c_str(), newFile.c_str());
	return newFile;
}
