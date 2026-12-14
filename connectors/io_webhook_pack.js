import fs from 'node:fs/promises';
import path from 'node:path';

export function registerIoAndWebhookConnectors(bus, { baseDir = process.cwd(), timeoutMs = 4000 } = {}) {
  const resolvedBase = path.resolve(baseDir);

  function safeResolve(relOrAbsPath) {
    const target = path.resolve(resolvedBase, relOrAbsPath);
    if (!target.startsWith(resolvedBase)) {
      throw new Error('Akses path di luar direktori kerja ditolak demi keamanan.');
    }
    return target;
  }

  bus.registerTool({
    name: 'io.read_file',
    sector: 'tech',
    protocol: 'LOCAL_FS',
    handler: async ({ filePath, parseJson = true }) => {
      const fullPath = safeResolve(filePath);
      const raw = await fs.readFile(fullPath, 'utf8');
      return {
        filePath,
        bytes: Buffer.byteLength(raw, 'utf8'),
        content: parseJson ? JSON.parse(raw) : raw
      };
    }
  });

  bus.registerTool({
    name: 'io.write_file',
    sector: 'tech',
    protocol: 'LOCAL_FS',
    handler: async ({ filePath, data }) => {
      const fullPath = safeResolve(filePath);
      await fs.mkdir(path.dirname(fullPath), { recursive: true });
      const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
      await fs.writeFile(fullPath, text + '\n', 'utf8');
      return {
        filePath,
        written: true,
        bytes: Buffer.byteLength(text, 'utf8')
      };
    }
  });

  bus.registerTool({
    name: 'net.webhook_push',
    sector: 'tech',
    protocol: 'HTTP_WEBHOOK',
    handler: async ({ url, event = 'BEACON_EVENT', payload = {}, headers = {} }) => {
      if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) {
        throw new Error('URL webhook harus diawali http:// atau https://');
      }
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...headers
          },
          body: JSON.stringify({
            event,
            sentAt: new Date().toISOString(),
            payload
          }),
          signal: ctrl.signal
        });
        clearTimeout(timer);
        const text = await res.text();
        return {
          delivered: res.ok,
          statusCode: res.status,
          url,
          responsePreview: text.slice(0, 120)
        };
      } catch (err) {
        clearTimeout(timer);
        throw err;
      }
    },
    fallback: async ({ url, event = 'BEACON_EVENT', payload = {} }) => {
      const fallbackPath = safeResolve('.garuda_data/webhook_queue.jsonl');
      await fs.mkdir(path.dirname(fallbackPath), { recursive: true });
      const line = JSON.stringify({
        queuedAt: new Date().toISOString(),
        url,
        event,
        payload
      }) + '\n';
      await fs.appendFile(fallbackPath, line, 'utf8');
      return {
        delivered: false,
        queuedLocally: true,
        queueFile: '.garuda_data/webhook_queue.jsonl'
      };
    }
  });

  // Kirim ulang antrean webhook yang sempat tertunda
  bus.registerTool({
    name: 'net.flush_webhook_queue',
    sector: 'tech',
    protocol: 'HTTP_WEBHOOK_REPLAY',
    handler: async ({ overrideUrl = null } = {}) => {
      const queuePath = safeResolve('.garuda_data/webhook_queue.jsonl');
      let raw = '';
      try {
        raw = await fs.readFile(queuePath, 'utf8');
      } catch {
        return { replayed: 0, remaining: 0, note: 'Antrean webhook kosong' };
      }

      const lines = raw.trim().split('\n').filter(Boolean);
      if (lines.length === 0) {
        return { replayed: 0, remaining: 0, note: 'Antrean webhook kosong' };
      }

      let replayed = 0;
      const stillPending = [];

      for (const line of lines) {
        const item = JSON.parse(line);
        const targetUrl = overrideUrl || item.url;
        if (!targetUrl) {
          stillPending.push(line);
          continue;
        }
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
          const res = await fetch(targetUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              event: item.event,
              replayedAt: new Date().toISOString(),
              payload: item.payload
            }),
            signal: ctrl.signal
          });
          clearTimeout(timer);
          if (res.ok) {
            replayed++;
          } else {
            stillPending.push(line);
          }
        } catch {
          clearTimeout(timer);
          stillPending.push(line);
        }
      }

      const nextContent = stillPending.length > 0 ? stillPending.join('\n') + '\n' : '';
      await fs.writeFile(queuePath, nextContent, 'utf8');

      return {
        replayed,
        remaining: stillPending.length,
        targetUsed: overrideUrl || 'ORIGINAL_URLS'
      };
    }
  });
}
