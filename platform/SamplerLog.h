#pragma once

#include "SamplerLogConfig.h"

void samplerLog(const char* format, ...) __attribute__((format(printf, 1, 2)));

#if defined(SAMPLER_HEADLESS)
using SamplerLogHandler = void (*)(const char* message);
void samplerLogSetHandler(SamplerLogHandler handler);
#endif

#define SAMPLER_LOG(...) samplerLog(__VA_ARGS__)

// Logs that can be disabled in SamplerLogConfig.h
#define SAMPLER_LOG_MIDI(...) do { if(kLogMidi) samplerLog(__VA_ARGS__); } while(0)
#define SAMPLER_LOG_SAMPLE(...) do { if(kLogSamples) samplerLog(__VA_ARGS__); } while(0)
