#pragma once

#include "ProgramEditorBank.h"

#include <string>

// Renames a program JSON file and updates the program map accordingly.
class ProgramRenamer
{
public:
	// Returns the new program file name, or an empty string on failure.
	static std::string rename(ProgramEditorBank& bank,
		const std::string& oldFile,
		const std::string& requestedName);

private:
	static std::string normalizeFilename(const std::string& requestedName);
};
