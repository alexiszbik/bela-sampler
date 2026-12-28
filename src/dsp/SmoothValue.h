
#pragma once

#include <cstddef>

class SmoothValue {
public:
    SmoothValue() {};

    SmoothValue(float value, int rampDuration = 800);
    ~SmoothValue() {};
  
    
    void setImmediate(float value);

    void setValue(float value);
    
    float getAndStep();
    
private:
    void startRamp(float newGoal, long duration);
    float get();
    void dezipperCheck();
    
private:
    float value = 0.0f;
    float goal = 0.0f;
    float inverseSlope = 0.0f;
    long samplesRemaining = 0;
    
    bool valueChanged = true;

    int rampDuration = 800;
};

// Inline: called for every sample.
inline void SmoothValue::dezipperCheck()
{
    if (valueChanged) {
        valueChanged = false;
        startRamp(value, rampDuration);
    }
}

inline float SmoothValue::get() {
    return inverseSlope * float(samplesRemaining) + goal;
}

inline float SmoothValue::getAndStep() {
    dezipperCheck();
    if (samplesRemaining > 0) {
        float currentValue = get();
        --samplesRemaining;
        return currentValue;
    }
    else {
        return goal;
    }
}
