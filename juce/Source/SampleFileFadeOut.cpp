#include "SampleFileFadeOut.h"

#include "SamplerLog.h"
#include "SharedAudioFormatManager.h"

#include <juce_audio_basics/juce_audio_basics.h>

#include <cmath>

namespace {
juce::AudioFormat* formatForWriting(const juce::File& audioFile, juce::AudioFormatManager& formatManager) {
	if(auto* matched = formatManager.findFormatForFileExtension(audioFile.getFileExtension())) {
		return matched;
	}

	return formatManager.findFormatForFileExtension("wav");
}
}

bool SampleFileFadeOut::applyEndFadeOut(const juce::File& audioFile, double tailFraction) {
	if(!audioFile.existsAsFile() || tailFraction <= 0.0) {
		return false;
	}

	auto& formatManager = SharedAudioFormatManager::get();
	std::unique_ptr<juce::AudioFormatReader> reader(formatManager.createReaderFor(audioFile));
	if(reader == nullptr) {
		SAMPLER_LOG("Fade out: could not read %s\n", audioFile.getFullPathName().toRawUTF8());
		return false;
	}

	const int numChannels = static_cast<int>(reader->numChannels);
	const juce::int64 numSamples = reader->lengthInSamples;
	if(numChannels <= 0 || numSamples <= 0) {
		return false;
	}

	const juce::int64 fadeLength = juce::jmax<juce::int64>(
		1,
		static_cast<juce::int64>(std::ceil(static_cast<double>(numSamples) * tailFraction)));
	const juce::int64 fadeStart = numSamples - fadeLength;

	juce::AudioBuffer<float> buffer(numChannels, static_cast<int>(numSamples));
	if(!reader->read(&buffer, 0, static_cast<int>(numSamples), 0, true, true)) {
		SAMPLER_LOG("Fade out: could not decode %s\n", audioFile.getFullPathName().toRawUTF8());
		return false;
	}

	for(int channel = 0; channel < numChannels; ++channel) {
		float* data = buffer.getWritePointer(channel);
		for(juce::int64 i = 0; i < fadeLength; ++i) {
			const float gain = 1.f - static_cast<float>(i) / static_cast<float>(fadeLength);
			data[fadeStart + i] *= gain;
		}
	}

	juce::AudioFormat* writeFormat = formatForWriting(audioFile, formatManager);
	if(writeFormat == nullptr) {
		SAMPLER_LOG("Fade out: no writer format for %s\n", audioFile.getFullPathName().toRawUTF8());
		return false;
	}

	const int bitsPerSample = reader->bitsPerSample > 0 ? reader->bitsPerSample : 16;

	std::unique_ptr<juce::FileOutputStream> outputStream = audioFile.createOutputStream();
	if(outputStream == nullptr) {
		SAMPLER_LOG("Fade out: could not open %s for writing\n", audioFile.getFullPathName().toRawUTF8());
		return false;
	}

	std::unique_ptr<juce::AudioFormatWriter> writer(writeFormat->createWriterFor(
		outputStream.get(),
		reader->sampleRate,
		static_cast<unsigned int>(numChannels),
		static_cast<unsigned int>(bitsPerSample),
		{},
		0));

	if(writer == nullptr) {
		SAMPLER_LOG("Fade out: could not create writer for %s\n", audioFile.getFullPathName().toRawUTF8());
		return false;
	}

	outputStream.release();

	if(!writer->writeFromAudioSampleBuffer(buffer, 0, static_cast<int>(numSamples))) {
		SAMPLER_LOG("Fade out: write failed for %s\n", audioFile.getFullPathName().toRawUTF8());
		return false;
	}

	writer.reset();
	SAMPLER_LOG("Fade out: applied to %s (last %.2f%%)\n",
		audioFile.getFullPathName().toRawUTF8(),
		tailFraction * 100.0);
	return true;
}