#pragma once

#include "MixBusArray.h"

#include "dr_wav.h"

#include <array>
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <string>
#include <thread>
#include <vector>

// Records each output in its own mono WAV file (16 bits).
// The audio thread only copies to a ring buffer, a second thread writes the files.
class OutputRecorder
{
public:
	static constexpr size_t kChannels = MixBusArray::kMasterChannelCount;

	~OutputRecorder();

	bool start(const std::string& parentFolder, unsigned int sampleRate);
	void stop();

	// Audio thread: one frame, one value per output.
	void beginBlock();
	void push(const float* frame);
	void endBlock();

	bool isRecording() const { return recording.load(); }
	double getSeconds() const;

private:
	using Frame = std::array<float, kChannels>;
	static constexpr size_t kCapacity = 1 << 18; // Frames, about 6 seconds

	void writeLoop();
	void writePending();

	std::vector<Frame> ring;
	std::atomic<size_t> writeCount {0};
	std::atomic<size_t> readCount {0};
	std::atomic<size_t> droppedFrames {0};
	std::atomic<bool> recording {false};
	std::atomic<bool> inBlock {false};
	std::atomic<bool> writerShouldStop {false};
	bool blockIsRecorded = false; // Audio thread only

	std::thread writer;
	std::vector<drwav> files;
	std::vector<int16_t> scratch;
	bool writeFailed = false;
	std::string folder;
	unsigned int sampleRate = 44100;
};
