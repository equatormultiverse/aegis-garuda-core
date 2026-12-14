import fs from 'node:fs/promises';
import path from 'node:path';

export async function createUniversalTransport({ relayFile = './.garuda_data/relay_inbox.jsonl', timeoutMs = 1500 } = {}) {
  await fs.mkdir(path.dirname(relayFile), { recursive: true });

  async function postToPeer(peerUrl, batch) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);

    try {
      const res = await fetch(peerUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sentAt: new Date().toISOString(),
          count: batch.length,
          entries: batch.map((line) => {
            try {
              return JSON.parse(line);
            } catch {
              return { raw: line };
            }
          })
        }),
        signal: ctrl.signal
      });
      clearTimeout(timer);

      if (!res.ok) {
        return { ok: false, reason: `HTTP_${res.status}` };
      }
      return { ok: true };
    } catch (err) {
      clearTimeout(timer);
      return { ok: false, reason: err?.cause?.code || err?.message || 'FETCH_FAILED' };
    }
  }

  async function appendLocalRelay(batch) {
    await fs.mkdir(path.dirname(relayFile), { recursive: true });
    const lines = batch.map((line) => JSON.stringify({
      relayedAt: new Date().toISOString(),
      entry: line
    })).join('\n') + '\n';
    await fs.appendFile(relayFile, lines, 'utf8');
    return { ok: true };
  }

  return {
    async sendBatch(peers = [], batch = []) {
      if (!Array.isArray(batch) || batch.length === 0) {
        return { delivered: false, reason: 'EMPTY_BATCH' };
      }

      let lastReason = 'NO_PEERS';

      for (const peer of peers) {
        if (peer === 'local-relay') {
          const r = await appendLocalRelay(batch);
          if (r.ok) {
            return { delivered: true, peer: 'local-relay' };
          }
          lastReason = 'RELAY_WRITE_FAILED';
          continue;
        }

        if (typeof peer === 'string' && /^https?:\/\//i.test(peer)) {
          const r = await postToPeer(peer, batch);
          if (r.ok) {
            return { delivered: true, peer };
          }
          lastReason = `${peer}:${r.reason}`;
        }
      }

      // Fallback darurat ke local-relay jika semua peer HTTP gagal
      const fallback = await appendLocalRelay(batch);
      if (fallback.ok) {
        return { delivered: true, peer: 'local-relay-fallback', previousReason: lastReason };
      }

      return { delivered: false, reason: lastReason };
    }
  };
}
