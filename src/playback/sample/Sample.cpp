#include "Sample.h"

#if defined(SAMPLER_HEADLESS)
#define DR_WAV_IMPLEMENTATION
#include "dr_wav.h"
#else
#include <libraries/AudioFile/AudioFile.h>
#include <libraries/sndfile/sndfile.h>
#endif

namespace {
std::string getFileName(const std::string& filepath) {
	const size_t pos = filepath.find_last_of('/');
	if(pos == std::string::npos) {
		return filepath;
	}

	return filepath.substr(pos + 1);
}
}

std::string Sample::getChannelDescription() const {
	switch(channelCount)
	{
		case 1: return "mono";
		case 2: return "stereo";
		default: return std::to_string(channelCount) + " channels";
	}
}

bool Sample::load(const std::string& filepath, const std::string& sampleName) {
#if defined(SAMPLER_HEADLESS)
	drwav wav;
	if(!drwav_init_file(&wav, filepath.c_str(), nullptr)) {
		return false;
	}

	const unsigned int numChannels = static_cast<unsigned int>(wav.channels);
	if(numChannels == 0) {
		drwav_uninit(&wav);
		return false;
	}

	sampleRate = static_cast<unsigned int>(wav.sampleRate);
	sampleLength = static_cast<size_t>(wav.totalPCMFrameCount);
	dSampleLength = static_cast<double>(sampleLength);
	channelCount = numChannels;

	sampleData.assign(numChannels, std::vector<float>(sampleLength));

	std::vector<float> interleaved(sampleLength * numChannels);
	const drwav_uint64 framesRead = drwav_read_pcm_frames_f32(&wav, sampleLength, interleaved.data());
	drwav_uninit(&wav);

	if(framesRead == 0) {
		return false;
	}

	for(size_t i = 0; i < sampleLength; ++i) {
		for(unsigned int c = 0; c < numChannels; ++c) {
			sampleData[c][i] = interleaved[i * numChannels + c];
		}
	}

	name = sampleName.empty() ? getFileName(filepath) : sampleName;
	return sampleLength > 0;
#else
	const int numChannels = AudioFileUtilities::getNumChannels(filepath);
	if(numChannels <= 0) {
		return false;
	}

	SF_INFO sfinfo = {0};
	SNDFILE* sndfile = sf_open(filepath.c_str(), SFM_READ, &sfinfo);
	if(!sndfile) {
		return false;
	}

	sampleRate = static_cast<unsigned int>(sfinfo.samplerate);
	sf_close(sndfile);

	sampleData = AudioFileUtilities::load(filepath);
	if(sampleData.empty() || sampleData[0].empty()) {
		return false;
	}

	channelCount = static_cast<unsigned int>(numChannels);
	name = sampleName.empty() ? getFileName(filepath) : sampleName;
	sampleLength = sampleData[0].size();
	dSampleLength = static_cast<double>(sampleLength);
	return true;
#endif
}

void Sample::tableRead(double index, float* buf, size_t bufSize, bool loop) const {
	if(sampleLength == 0) {
		return;
	}

	// Floor without a library call: this runs for every sample of every voice
	int currentIndex = static_cast<int>(index);
	if(index < static_cast<double>(currentIndex)) {
		--currentIndex;
	}
	const double r = index - static_cast<double>(currentIndex);

	if(!loop && (currentIndex >= static_cast<int>(sampleLength) || currentIndex < 0)) {
		return;
	}

	int nextIndex = currentIndex + 1;
	if(nextIndex >= static_cast<int>(sampleLength)) {
		nextIndex = loop ? 0 : static_cast<int>(sampleLength) - 1;
	} else if(nextIndex < 0) {
		nextIndex = loop ? static_cast<int>(sampleLength) - 1 : 0;
	}

	for(size_t channel = 0; channel < bufSize; channel++) {
		const size_t srcChan = channel < channelCount ? channel : channel % channelCount;
		const float sample0 = sampleData[srcChan][currentIndex];
		const float sample1 = sampleData[srcChan][nextIndex];
		buf[channel] += static_cast<float>((1.0 - r) * sample0 + r * sample1);
	}
}

size_t Sample::getRamBytes() const {
	return sampleLength * channelCount * sizeof(float);
}

const float* Sample::getChannelSamples(unsigned int channel) const {
	if(channel >= channelCount || sampleData.empty()) {
		return nullptr;
	}

	return sampleData[channel].data();
}
