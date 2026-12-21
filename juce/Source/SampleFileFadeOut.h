#pragma once

#include <juce_core/juce_core.h>

class SampleFileFadeOut
{
public:
	static constexpr double kDefaultTailFraction = 0.01;

	/** Applies a linear fade-out on the last tailFraction of the file (in-place). */
	static bool applyEndFadeOut(const juce::File& audioFile, double tailFraction = kDefaultTailFraction);
};