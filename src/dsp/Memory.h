

#pragma once
#include <cstring>
#include <cstdlib>

#define MAX_BUFFER_SIZE 32

class Memory {
public:
    //Copy
    static void copy(float* _in, float* _out, const size_t frameCount);
};

// Inline: called for every sample.
inline void Memory::copy(float* _in, float* _out, const size_t frameCount) {
    // One value: the usual case here, avoids a call to memcpy
    if (frameCount == 1) {
        _out[0] = _in[0];
        return;
    }
    memcpy(_out, _in, sizeof(float)*frameCount);
}

static inline void allocBuf(float** buf, size_t size) {
    *buf = static_cast<float*>(malloc(sizeof(float) * size));
    if (*buf == nullptr) {
        return;
    }
    for (size_t i = 0; i < size; i++) {
        (*buf)[i] = 0.f;
    }
}

static inline void allocBuf(float** buf) {
    allocBuf(buf, MAX_BUFFER_SIZE);
}

static inline void initBuf(float** buf, const float initValue = 0.0f) {
    *buf = static_cast<float*>(malloc(sizeof(float) * MAX_BUFFER_SIZE));
    if (*buf == nullptr) {
        return;
    }
    for (size_t i = 0; i < MAX_BUFFER_SIZE; i++) {
        (*buf)[i] = initValue;
    }
}

