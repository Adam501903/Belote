"""Generates the game's sound effects. Run: python3 tool/generate_sounds.py [fr_FR-siwis-medium.onnx]

The card sounds are synthesized here. With a Piper voice (pip install piper-tts) the spoken words are made as well.
"""
import math
import random
import struct
import subprocess
import sys
import tempfile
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


def voice(text, name):
    """Spoken by Piper's French "siwis" voice: trimmed, faded at both ends, and kept at its own sample rate.

    No two runs are alike, so a clip that exists is kept; delete it to have it spoken again.
    """
    if (OUT / name).exists():
        return
    with tempfile.NamedTemporaryFile(suffix='.wav') as file:
        subprocess.run([sys.executable, '-m', 'piper', '-m', sys.argv[1], '-f', file.name, '--noise-scale', '0.4', '--noise-w-scale', '0.4'],
                       input=text, text=True, check=True)
        with wave.open(file.name) as spoken:
            rate = spoken.getframerate()
            samples = struct.unpack(f'<{spoken.getnframes()}h', spoken.readframes(spoken.getnframes()))
    loud = [i for i, value in enumerate(samples) if abs(value) > 300]
    # Room before the first loud sample, as a "p" starts with a quiet breath, and only a click-free fade in.
    lead, rise, fall = rate * 6 // 100, rate // 200, rate // 50
    samples = list(samples[max(0, loud[0] - lead):loud[-1] + fall])
    for i in range(rise):
        samples[i] *= i / rise
    for i in range(fall):
        samples[-1 - i] *= i / fall
    save(name, samples, rate)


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
if len(sys.argv) > 1:
    # "Passe" often starts so softly that it is heard as "basse". The take in use was picked out of many.
    voice('Passe !', 'pass.wav')
    voice('Je coupe !', 'cut.wav')
    voice('Contré !', 'contre.wav')
    voice('Surcontré !', 'surcontre.wav')
    voice('Belote !', 'belote.wav')
    # Spelled so that the first vowel is spoken: "rebelote" comes out as "r'blote", which is heard as "belote".
    voice('Reu belote !', 'rebelote.wav')
    numbers = {
        90: 'Quatre-vingt-dix', 100: 'Cent', 110: 'Cent dix', 120: 'Cent vingt', 130: 'Cent trente', 140: 'Cent quarante',
        150: 'Cent cinquante', 160: 'Cent soixante', 170: 'Cent soixante-dix', 180: 'Cent quatre-vingts', 500: 'Capot',
    }
    suits = {'spades': 'pique', 'hearts': 'cœur', 'clubs': 'trèfle', 'diamonds': 'carreau'}
    for points, number in numbers.items():
        for suit, word in suits.items():
            voice(f'{number}, {word}.', f'bid_{points}_{suit}.wav')
