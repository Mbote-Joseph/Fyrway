#!/usr/bin/env python3
"""Synthesises the Fyrway reminder sound (original, no samples): a rising three-note bell, played twice.
   usage: python3 scripts/make-reminder-sound.py     (writes the web copy and the native copies)"""
import math, pathlib, struct, wave

RATE, LENGTH, PEAK = 44100, 3.4, 0.94
#: Bell partials (ratio, level, decay seconds): fundamentals at 0.9-1.6 kHz with bright overtones carry on small speakers.
PARTIALS = [(1, 1.0, 0.75), (2, 0.55, 0.45), (3, 0.28, 0.28), (4.2, 0.14, 0.16)]
NOTES = [(0.00, 880.00, 0.85), (0.17, 1108.73, 0.9), (0.34, 1318.51, 1.0)]
EVENTS = [(t + phrase, f, g) for phrase in (0.0, 1.35) for t, f, g in NOTES] + [(1.35 + 0.51, 1760.0, 0.8)]

buf = [0.0] * int(RATE * LENGTH)
for start, freq, gain in EVENTS:
    s0 = int(start * RATE)
    for i in range(min(len(buf) - s0, int(1.7 * RATE))):
        t = i / RATE
        attack = min(1.0, t / 0.004)
        buf[s0 + i] += gain * attack * sum(a * math.exp(-t / d) * math.sin(2 * math.pi * freq * r * t) for r, a, d in PARTIALS)
# Gentle saturation lifts the average loudness; then fade out and normalise.
loudest = max(abs(x) for x in buf)
buf = [math.tanh(1.8 * x / loudest) for x in buf]
fade = int(0.25 * RATE)
for i in range(fade):
    buf[-1 - i] *= i / fade
top = max(abs(x) for x in buf)
pcm = b"".join(struct.pack("<h", int(x / top * PEAK * 32767)) for x in buf)
client = pathlib.Path(__file__).resolve().parent.parent
for out in ("public/sounds", "android/app/src/main/res/raw", "ios/App/App"):
    with wave.open(str(client / out / "fyrway_reminder.wav"), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(RATE); w.writeframes(pcm)
rms = math.sqrt(sum((x / top * PEAK) ** 2 for x in buf[: int(2.4 * RATE)]) / (2.4 * RATE))
print(f"{LENGTH}s, {len(pcm)//1024} KB, RMS {20*math.log10(rms):.1f} dBFS over the first 2.4 s")
