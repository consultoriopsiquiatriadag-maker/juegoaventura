# Genera un ambiente de hall de aeropuerto ORIGINAL a partir de las grabaciones
# propias del Dr. (audios/*.m4a): muchas voces superpuestas, con cambios de tono,
# filtradas y con reverberación de sala grande -> murmullo ininteligible.
# Uso: python -I hall_gen.py <carpeta_audios> <salida.wav>
import sys, glob, os, subprocess, numpy as np
src_dir, out = sys.argv[1], sys.argv[2]
SR = 22050; D = 150.0; XF = 4.0; N = 16
rng = np.random.default_rng(20261129)

def load(p):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', p, '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'],
                         capture_output=True).stdout
    a = np.frombuffer(raw, dtype=np.float32).astype(np.float64)
    if a.size == 0: return None
    m = np.abs(a); thr = 0.02 * m.max()
    idx = np.where(m > thr)[0]
    a = a[idx[0]:idx[-1]] if idx.size else a
    return a / (np.sqrt(np.mean(a**2)) + 1e-9)

clips = [c for c in (load(p) for p in sorted(glob.glob(os.path.join(src_dir, '*.m4a')))) if c is not None and c.size > SR]
print('clips', len(clips))
L = int((D + XF) * SR)
mixL = np.zeros(L); mixR = np.zeros(L)
for s in range(N):
    stream = np.zeros(L); t = int(rng.uniform(0, 3) * SR)
    rate = rng.uniform(0.84, 1.24)               # cada "persona" con otro tono
    while t < L:
        c = clips[rng.integers(len(clips))]
        st = rng.integers(0, max(1, c.size - 4 * SR)); seg = c[st:st + int(rng.uniform(2.5, 7) * SR)]
        n = int(seg.size / rate); seg = np.interp(np.linspace(0, seg.size - 1, n), np.arange(seg.size), seg)
        f = min(int(0.08 * SR), n // 4); env = np.ones(n); env[:f] = np.linspace(0, 1, f); env[-f:] = np.linspace(1, 0, f)
        e = min(L, t + n); stream[t:e] += (seg * env)[:e - t]
        t = e + int(rng.uniform(0.4, 3.5) * SR)
    g = rng.uniform(0.35, 1.0); pan = rng.uniform(0.15, 0.85)
    mixL += stream * g * np.sqrt(1 - pan); mixR += stream * g * np.sqrt(pan)

def spec_filter(x, hp, lp):
    X = np.fft.rfft(x); f = np.fft.rfftfreq(x.size, 1 / SR)
    h = 1 / np.sqrt(1 + (hp / np.maximum(f, 1))**4) / np.sqrt(1 + (f / lp)**4)
    return np.fft.irfft(X * h, x.size)

def reverb(x, seed):
    r = np.random.default_rng(seed); n = int(2.4 * SR)
    ir = r.standard_normal(n) * np.exp(-np.arange(n) / (0.55 * SR)); ir[:int(0.03 * SR)] *= np.linspace(0, 1, int(0.03 * SR))
    ir = spec_filter(ir, 120, 3500); ir /= np.sqrt(np.sum(ir**2))
    m = x.size + n; F = 1 << int(np.ceil(np.log2(m)))
    y = np.fft.irfft(np.fft.rfft(x, F) * np.fft.rfft(ir, F), F)[:x.size]
    return y

outs = []
for i, m in enumerate((mixL, mixR)):
    dry = spec_filter(m, 180, 2600)                       # voces lejanas: sin graves ni agudos
    wet = reverb(dry, 7 + i)
    hv = spec_filter(rng.standard_normal(L), 140, 1800)   # aire acondicionado suave
    y = 0.28 * dry / np.std(dry) + 0.9 * wet / np.std(wet) + 0.22 * hv / np.std(hv)
    outs.append(y)
st = np.stack(outs, 1)
# bucle sin costura: el final se funde con el principio
x = int(XF * SR); body = st[:int(D * SR)].copy(); tail = st[int(D * SR):int(D * SR) + x]
fade = np.linspace(0, 1, x)[:, None]
body[:x] = body[:x] * np.sqrt(fade) + tail * np.sqrt(1 - fade)
body /= np.max(np.abs(body)) * 1.1
pcm = (body * 32767).astype('<i2').tobytes()
import wave
w = wave.open(out, 'wb'); w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes(pcm); w.close()
print('ok', body.shape[0] / SR)
