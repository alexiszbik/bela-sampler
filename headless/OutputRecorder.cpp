#include "OutputRecorder.h"

#include "SamplerLog.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <ctime>
#include <filesystem>
#include <system_error>

namespace {
constexpr const char* kFileNames[OutputRecorder::kChannels] = {
	"1_Kick", "2_Snare", "3_Toms", "4_Hats", "5_FrontL", "6_FrontR", "7_RearR", "8_RearL"
};
constexpr size_t kWriteFrames = 4096;

std::string timestamp() {
	const std::time_t now = std::time(nullptr);
	char buffer[32];
	std::strftime(buffer, sizeof(buffer), "%Y-%m-%d_%H-%M-%S", std::localtime(&now));
	return buffer;
}

// Clips above 0 dB, like the sound card does
int16_t toInt16(float value) {
	return static_cast<int16_t>(std::lrint(std::clamp(value * 32768.0f, -32768.0f, 32767.0f)));
}
}

OutputRecorder::~OutputRecorder() {
	stop();
}

bool OutputRecorder::start(const std::string& parentFolder, unsigned int inSampleRate) {
	if(isRecording()) {
		return false;
	}

	sampleRate = inSampleRate;

	// Never write over another recording
	const std::string base = parentFolder + "/" + timestamp();
	folder = base;
	std::error_code error;
	for(int i = 2; std::filesystem::exists(folder, error); ++i) {
		folder = base + "_" + std::to_string(i);
	}
	if(!std::filesystem::create_directories(folder, error)) {
		SAMPLER_LOG("Record: could not create %s\n", folder.c_str());
		return false;
	}

	drwav_data_format format = {};
	format.container = drwav_container_riff;
	format.format = DR_WAVE_FORMAT_PCM;
	format.channels = 1;
	format.sampleRate = sampleRate;
	format.bitsPerSample = 16;

	files.resize(kChannels);
	for(size_t channel = 0; channel < kChannels; ++channel) {
		const std::string path = folder + "/" + kFileNames[channel] + ".wav";
		if(!drwav_init_file_write(&files[channel], path.c_str(), &format, nullptr)) {
			SAMPLER_LOG("Record: could not write %s\n", path.c_str());
			for(size_t opened = 0; opened < channel; ++opened) {
				drwav_uninit(&files[opened]);
			}
			files.clear();
			return false;
		}
	}

	ring.resize(kCapacity);
	scratch.resize(kWriteFrames);
	writeCount = 0;
	readCount = 0;
	droppedFrames = 0;
	writeFailed = false;
	writerShouldStop = false;
	writer = std::thread(&OutputRecorder::writeLoop, this);
	recording = true;
	SAMPLER_LOG("Recording to %s\n", folder.c_str());
	return true;
}

void OutputRecorder::stop() {
	if(!isRecording()) {
		return;
	}

	recording = false;
	while(inBlock) {
		std::this_thread::sleep_for(std::chrono::milliseconds(1));
	}

	// The writer empties the ring buffer before it ends
	writerShouldStop = true;
	writer.join();

	for(drwav& file : files) {
		drwav_uninit(&file);
	}
	files.clear();

	SAMPLER_LOG("Recorded %.1f s in %s\n", getSeconds(), folder.c_str());
	if(droppedFrames > 0) {
		SAMPLER_LOG("Record: %zu frames lost, the disk was too slow\n", droppedFrames.load());
	}
	if(writeFailed) {
		SAMPLER_LOG("Record: write error, the files are incomplete (disk full?)\n");
	}
}

double OutputRecorder::getSeconds() const {
	return static_cast<double>(writeCount.load()) / static_cast<double>(sampleRate);
}

// inBlock is set before recording is read: stop() cannot miss a block that is being recorded.
void OutputRecorder::beginBlock() {
	inBlock = true;
	blockIsRecorded = recording;
}

void OutputRecorder::push(const float* frame) {
	if(!blockIsRecorded) {
		return;
	}

	const size_t written = writeCount.load(std::memory_order_relaxed);
	if(written - readCount.load(std::memory_order_acquire) >= kCapacity) {
		droppedFrames.fetch_add(1, std::memory_order_relaxed);
		return;
	}

	std::copy(frame, frame + kChannels, ring[written % kCapacity].begin());
	writeCount.store(written + 1, std::memory_order_release);
}

void OutputRecorder::endBlock() {
	inBlock = false;
}

void OutputRecorder::writeLoop() {
	while(!writerShouldStop) {
		writePending();
		std::this_thread::sleep_for(std::chrono::milliseconds(50));
	}
	writePending();
}

void OutputRecorder::writePending() {
	size_t read = readCount.load(std::memory_order_relaxed);
	const size_t end = writeCount.load(std::memory_order_acquire);

	while(read < end) {
		const size_t count = std::min(end - read, kWriteFrames);
		for(size_t channel = 0; channel < kChannels; ++channel) {
			for(size_t i = 0; i < count; ++i) {
				scratch[i] = toInt16(ring[(read + i) % kCapacity][channel]);
			}
			if(drwav_write_pcm_frames(&files[channel], count, scratch.data()) != count) {
				writeFailed = true;
			}
		}
		read += count;
		readCount.store(read, std::memory_order_release);
	}
}
