#include "TriLfo.h"

#include <cmath>

void TriLfo::init(double sampleRateIn) {
	sampleRate = sampleRateIn;
	setFrequency(frequencyHz);
}

void TriLfo::setFrequency(float frequencyHzIn) {
	frequencyHz = frequencyHzIn;
	phaseIncrement = static_cast<float>(frequencyHz / sampleRate);
}

void TriLfo::setPhase(float phaseIn) {
	phase = phaseIn - std::floor(phaseIn);
}

void TriLfo::reset() {
	phase = 0.0f;
}

