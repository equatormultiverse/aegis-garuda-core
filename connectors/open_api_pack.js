import fs from 'node:fs/promises';
import path from 'node:path';

export function registerOpenApiConnectors(bus, { baseDir = process.cwd(), timeoutMs = 5000 } = {}) {
  const resolvedBase = path.resolve(baseDir);

  bus.registerTool({
    name: 'net.http_json_get',
    sector: 'science',
    protocol: 'OPEN_REST_JSON',
    handler: async ({ url, headers = {}, cacheKey = 'default_api' }) => {
      if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) {
        throw new Error('URL API harus diawali http:// atau https://');
      }

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await fetch(url, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            ...headers
          },
          signal: ctrl.signal
        });
        clearTimeout(timer);
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} dari ${url}`);
        }
        const data = await res.json();

        // Simpan snapshot cache terakhir untuk fallback saat offline
        const cacheDir = path.join(resolvedBase, '.garuda_data/api_cache');
        await fs.mkdir(cacheDir, { recursive: true });
        const safeName = cacheKey.replace(/[^a-zA-Z0-9_-]/g, '_') + '.json';
        await fs.writeFile(
          path.join(cacheDir, safeName),
          JSON.stringify({ cachedAt: new Date().toISOString(), url, data }, null, 2) + '\n',
          'utf8'
        );

        return {
          fetched: true,
          url,
          cacheFile: `.garuda_data/api_cache/${safeName}`,
          sampleKeys: typeof data === 'object' && data !== null ? Object.keys(data).slice(0, 8) : [],
          data
        };
      } catch (err) {
        clearTimeout(timer);
        throw err;
      }
    },
    fallback: async ({ url, cacheKey = 'default_api' }) => {
      const safeName = cacheKey.replace(/[^a-zA-Z0-9_-]/g, '_') + '.json';
      const cachePath = path.join(resolvedBase, '.garuda_data/api_cache', safeName);
      try {
        const raw = await fs.readFile(cachePath, 'utf8');
        const cached = JSON.parse(raw);
        return {
          fetched: false,
          fromCache: true,
          url,
          cachedAt: cached.cachedAt,
          data: cached.data
        };
      } catch {
        return {
          fetched: false,
          fromCache: false,
          url,
          note: 'Endpoint tidak terjangkau dan belum ada cache lokal'
        };
      }
    }
  });
}
