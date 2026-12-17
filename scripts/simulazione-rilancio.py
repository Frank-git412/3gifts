#!/usr/bin/env python3
"""Simulazione Monte Carlo del piano di rilancio 2027 di 3gifts.it.

Uso:
  python3 scripts/simulazione-rilancio.py
  python3 scripts/simulazione-rilancio.py --osservati '{"gen":{"v":80,"c":7}}'

--osservati: visitatori (v) e clic verso i negozi (c) contati da Umami per i mesi chiusi o in corso
(per un mese in corso indicare la proiezione a fine mese). Gli scenari vengono pesati in base a quanto
somigliano ai dati osservati, quindi le probabilita' si aggiornano con i numeri veri.
Stampa un JSON con le probabilita' dei cancelli e i ricavi mensili (10o, 50o, 90o percentile).
"""
import argparse, json
import numpy as np

MESI = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set']
STAGIONE = np.array([1.0, 1.5, 0.9, 1.0, 1.4, 1.1, 0.8, 0.7, 0.9])

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--osservati', default='{}')
    ap.add_argument('--scenari', type=int, default=40000)
    ap.add_argument('--seme', type=int, default=2027)
    a = ap.parse_args()
    oss = json.loads(a.osservati)
    rng = np.random.default_rng(a.seme); N = a.scenari
    def logn(med, lo, hi):  # lo/hi = 10o/90o percentile
        s = (np.log(hi) - np.log(lo)) / (2 * 1.2816)
        return np.exp(rng.normal(np.log(med), s, N))
    V0 = logn(60, 25, 150)                       # visitatori contati a gennaio
    g = logn(1.30, 1.05, 1.65)                   # crescita mensile
    ctr = np.clip(logn(0.12, 0.06, 0.22), 0, .6) # visitatori che cliccano verso un negozio
    cr = np.clip(logn(0.07, 0.04, 0.12), 0, .3)  # clic che diventano acquisto
    com = logn(1.75, 1.1, 2.6)                   # commissione per ordine, euro
    u = logn(2.0, 1.4, 3.0)                      # visitatori reali per visitatore contato (consenso cookie)
    noise = rng.lognormal(0, 0.2, (N, 9))
    V = V0[:, None] * g[:, None] ** np.arange(9) * STAGIONE * noise
    C = V * ctr[:, None]
    R = C * u[:, None] * cr[:, None] * com[:, None]
    # Pesi: verosimiglianza log-normale dei dati osservati (sigma 0,25 sui visitatori, 0,4 sui clic).
    w = np.ones(N)
    for m, d in oss.items():
        i = MESI.index(m)
        if d.get('v'): w *= np.exp(-0.5 * ((np.log(V[:, i]) - np.log(max(d['v'], 1))) / 0.25) ** 2)
        if d.get('c') is not None: w *= np.exp(-0.5 * ((np.log(C[:, i] + 1) - np.log(d['c'] + 1)) / 0.4) ** 2)
    if w.sum() == 0: w = np.ones(N)
    w = w / w.sum()
    p = lambda mask: float((w * mask).sum())
    best = np.where(V[:, 1] >= V[:, 2], 1, 2); idx = np.arange(N)
    g1 = (V[idx, best] >= 150) & (C[idx, best] >= 15)
    g2 = (V[:, 5] >= 1000) & (R[:, 5] >= 15)
    g3 = (R[:, 6:9] >= 50).all(1)
    medio = (R[:, 6:9].min(1) >= 20) & (R[:, 8] > R[:, 6]) & ~g3
    def wq(x, q):
        o = np.argsort(x); cw = np.cumsum(w[o]); return float(x[o][np.searchsorted(cw, q)])
    out = {
        'scenari_efficaci': round(float(1 / (w ** 2).sum())),
        'cancello1': round(p(g1), 3), 'cancello2': round(p(g2), 3), 'entrata_fissa': round(p(g3), 3),
        'rinnovo_un_anno': round(p(medio), 3),
        'crescita_mensile_mediana': round(wq(g, .5), 2),
        'ricavi': [{'m': m, 'p10': round(wq(R[:, i], .1), 1), 'p50': round(wq(R[:, i], .5), 1), 'p90': round(wq(R[:, i], .9), 1)} for i, m in enumerate(MESI)],
        'visitatori': [{'m': m, 'p10': round(wq(V[:, i], .1)), 'p50': round(wq(V[:, i], .5)), 'p90': round(wq(V[:, i], .9))} for i, m in enumerate(MESI)],
    }
    print(json.dumps(out, ensure_ascii=False, indent=1))

if __name__ == '__main__':
    main()
