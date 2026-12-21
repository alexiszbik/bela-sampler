#pragma once

#include <juce_gui_basics/juce_gui_basics.h>

#include <functional>

class SampleEditActionsPopup : public juce::Component
{
public:
	SampleEditActionsPopup(const juce::File& sampleFile, std::function<void()> onSampleModified = {});

	void resized() override;
	int getPreferredWidth() const;
	int getPreferredHeight() const;

private:
	void applyFadeOut();

	juce::File file;
	std::function<void()> onSampleModified;

	juce::Label titleLabel;
	juce::Label pathLabel;
	juce::TextButton fadeOutButton;
};