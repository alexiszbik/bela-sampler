#pragma once

class TriLfo {
public:
	void init(double sampleRate);
	void setFrequency(float frequencyHz);
	void setPhase(float phase);
	void reset();

	float process();
	float valueAtPhaseOffset(float offset) const;

private:
	float triangleFromPhase(float phase) const;

	double sampleRate = 44100.0;
	float frequencyHz = 1.0f;
	float phase = 0.0f;
	float phaseIncrement = 0.0f;
};

// Inline: called for every sample.
inline float TriLfo::triangleFromPhase(float p) const {
	return p < 0.5f ? (4.0f * p - 1.0f) : (3.0f - 4.0f * p);
}

inline float TriLfo::valueAtPhaseOffset(float offset) const {
	float p = phase + offset;
	if(p >= 1.f) {
		p -= 1.f;
	} else if(p < 0.f) {
		p += 1.f;
	}
	return triangleFromPhase(p);
}

inline float TriLfo::process() {
	const float output = triangleFromPhase(phase);

	phase += phaseIncrement;
	if(phase >= 1.0f) {
		phase -= 1.0f;
	}

	return output;
}
