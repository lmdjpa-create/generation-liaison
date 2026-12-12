import math
import struct
import wave
from array import array
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
OUTPUT = ROOT / "marketing" / "musique-generation-liaison-note-aigue.wav"
RATE = 48000
DURATION = 12.5
BEAT = 0.75
LENGTH = int(RATE * DURATION)
left = array("f", [0.0]) * LENGTH
right = array("f", [0.0]) * LENGTH


def note(midi, start, duration, volume, pan, tone="piano"):
    frequency = 440 * 2 ** ((midi - 69) / 12)
    start_sample = int(start * RATE)
    end_sample = min(LENGTH, int((start + duration + 0.8) * RATE))
    for sample in range(start_sample, end_sample):
        t = (sample - start_sample) / RATE
        attack = min(1.0, t / (0.025 if tone == "piano" else 0.25))
        release = min(1.0, max(0.0, (duration + 0.8 - t) / 0.8))
        decay = math.exp(-t * (1.45 if tone == "piano" else 0.12))
        phase = 2 * math.pi * frequency * t
        if tone == "piano":
            signal = math.sin(phase) + 0.23 * math.sin(2 * phase) * math.exp(-2 * t)
            signal += 0.09 * math.sin(3 * phase) * math.exp(-3 * t)
        else:
            signal = math.sin(phase) + 0.12 * math.sin(2 * phase)
        value = volume * attack * release * decay * signal
        left[sample] += value * (1 - pan)
        right[sample] += value * pan


# Four gentle chords with a resolving final chord.
for bar, chord in enumerate(((48, 60, 64, 67), (45, 57, 60, 64),
                             (41, 53, 57, 60), (43, 55, 59, 62))):
    start = bar * 4 * BEAT
    note(chord[0], start, 2.8, 0.11, 0.5, "pad")
    for index, pitch in enumerate(chord[1:]):
        note(pitch, start + index * 0.035, 2.7, 0.055, 0.35 + index * 0.15, "pad")
    for beat, pitch in enumerate((chord[1], chord[2], chord[3], chord[2])):
        note(pitch + 12, start + beat * BEAT, 0.62, 0.075, 0.4 + (beat % 2) * 0.2)

melody = (
    (0.0, 76, 0.7), (0.75, 79, 0.65), (1.5, 81, 0.65), (2.25, 79, 0.65),
    (3.0, 76, 0.7), (3.75, 72, 0.65), (4.5, 76, 0.65), (5.25, 79, 0.65),
    (6.0, 77, 0.7), (6.75, 76, 0.65), (7.5, 72, 0.65), (8.25, 74, 0.65),
    (9.0, 71, 0.7), (9.75, 74, 0.65), (10.5, 79, 0.65),
    (10.875, 81, 0.32), (11.25, 72, 0.8),
)
for start, pitch, duration in melody:
    note(pitch, start, duration, 0.18, 0.5)
for pitch, pan in ((48, 0.5), (60, 0.35), (64, 0.5), (67, 0.65)):
    note(pitch, 11.25, 1.0, 0.055, pan, "pad")

peak = max(max(abs(value) for value in left), max(abs(value) for value in right))
if peak == 0:
    raise RuntimeError("La musique produite est silencieuse.")

with wave.open(str(OUTPUT), "wb") as output:
    output.setnchannels(2)
    output.setsampwidth(2)
    output.setframerate(RATE)
    frames = bytearray()
    for i, (l, r) in enumerate(zip(left, right)):
        fade = min(1.0, i / (RATE * 0.2), (LENGTH - 1 - i) / (RATE * 0.5))
        gain = 0.78 * fade / peak
        frames.extend(struct.pack("<hh", round(l * gain * 32767), round(r * gain * 32767)))
    output.writeframes(frames)

print(f"Musique originale créée : {OUTPUT}")
