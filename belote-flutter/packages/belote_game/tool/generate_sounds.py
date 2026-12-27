"""Generates the game's sound effects. Run: python3 tool/generate_sounds.py

Everything is synthesized here.
"""
import math
import random
import struct
import wave
from pathlib import Path

RATE = 44100
OUT = Path(__file__).resolve().parent.parent / 'assets' / 'belote'


def card(rng, gain=1.0):
    """A card sliding over felt (filtered noise swelling up), ending in a short snap."""
    slide, total = 0.075, 0.13
    out, low, smooth = [], 0.0, 0.0
    for i in range(int(total * RATE)):
        t = i / RATE
        noise = rng.uniform(-1, 1)
        low += 0.12 * (noise - low)
        smooth += 0.45 * ((noise - low) - smooth)
        swell = math.sin(math.pi * t / slide) ** 2 * 0.45 if t < slide else 0.0
        snap = math.exp(-(t - slide) / 0.009) if t >= slide else 0.0
        thud = math.sin(2 * math.pi * 190 * (t - slide)) * math.exp(-(t - slide) / 0.016) * 0.4 if t >= slide else 0.0
        out.append(gain * (smooth * (swell + snap) + thud))
    return out


def mix(hits):
    out = [0.0] * max(int(at * RATE) + len(samples) for at, samples in hits)
    for at, samples in hits:
        start = int(at * RATE)
        for i, value in enumerate(samples):
            out[start + i] += value
    return out


def save(name, samples, rate=RATE):
    scale = 0.7 * 32767 / max(abs(value) for value in samples)
    with wave.open(str(OUT / name), 'wb') as file:
        file.setnchannels(1)
        file.setsampwidth(2)
        file.setframerate(rate)
        file.writeframes(b''.join(struct.pack('<h', round(value * scale)) for value in samples))


def chime(notes, gap=0.11):
    """Bright bell notes, rising, to turn heads to a new bid."""
    ring = 0.55
    out = [0.0] * int((gap * (len(notes) - 1) + ring) * RATE)
    for index, pitch in enumerate(notes):
        start = int(index * gap * RATE)
        for i in range(int(ring * RATE)):
            t = i / RATE
            attack = min(1.0, t / 0.004)
            out[start + i] += attack * sum(
                gain * math.sin(2 * math.pi * pitch * partial * t) * math.exp(-t / decay)
                for partial, gain, decay in [(1, 1.0, 0.16), (2.01, 0.45, 0.09), (3.02, 0.22, 0.05)]
            )
    return out


rng = random.Random(21)
save('draw.wav', card(rng))
save('deal.wav', mix([(0.13 * i, card(rng, rng.uniform(0.8, 1.0))) for i in range(12)]))
save('bid.wav', chime([783.99, 1174.66]))
