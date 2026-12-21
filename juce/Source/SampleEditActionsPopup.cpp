#include "SampleEditActionsPopup.h"

#include "SampleFileFadeOut.h"

namespace {
constexpr int kPadding = 10;
constexpr int kButtonHeight = 28;
constexpr int kLabelHeight = 22;
constexpr int kPopupWidth = 260;
}

SampleEditActionsPopup::SampleEditActionsPopup(const juce::File& sampleFile, std::function<void()> inOnSampleModified)
	: file(sampleFile),
	  onSampleModified(std::move(inOnSampleModified)) {
	titleLabel.setText("Sample actions", juce::dontSendNotification);
	titleLabel.setFont(juce::Font(15.f, juce::Font::bold));
	titleLabel.setJustificationType(juce::Justification::centredLeft);

	pathLabel.setText(file.getFileName(), juce::dontSendNotification);
	pathLabel.setFont(juce::Font(12.f));
	pathLabel.setJustificationType(juce::Justification::centredLeft);
	pathLabel.setColour(juce::Label::textColourId, juce::Colours::grey);

	fadeOutButton.setButtonText("Fade out (1% tail)");
	fadeOutButton.onClick = [this] { applyFadeOut(); };

	addAndMakeVisible(titleLabel);
	addAndMakeVisible(pathLabel);
	addAndMakeVisible(fadeOutButton);

	setSize(getPreferredWidth(), getPreferredHeight());
}

void SampleEditActionsPopup::resized() {
	auto area = getLocalBounds().reduced(kPadding);
	titleLabel.setBounds(area.removeFromTop(kLabelHeight));
	pathLabel.setBounds(area.removeFromTop(kLabelHeight));
	area.removeFromTop(6);
	fadeOutButton.setBounds(area.removeFromTop(kButtonHeight));
}

int SampleEditActionsPopup::getPreferredWidth() const {
	return kPopupWidth;
}

int SampleEditActionsPopup::getPreferredHeight() const {
	return kPadding * 2 + kLabelHeight * 2 + 6 + kButtonHeight;
}

void SampleEditActionsPopup::applyFadeOut() {
	if(!SampleFileFadeOut::applyEndFadeOut(file)) {
		return;
	}

	if(onSampleModified) {
		onSampleModified();
	}

	if(auto* callOut = findParentComponentOfClass<juce::CallOutBox>()) {
		callOut->dismiss();
	}
}