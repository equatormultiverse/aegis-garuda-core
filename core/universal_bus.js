import crypto from 'node:crypto';

export class UniversalConnectorBus {
  constructor() {
    this.registry = new Map();
    this.auditLogs = [];
  }

  registerTool({ name, sector, protocol, handler, fallback = null }) {
    if (!name || typeof handler !== 'function') {
      throw new Error('Nama tool dan fungsi handler wajib diisi.');
    }
    this.registry.set(name, {
      name,
      sector,
      protocol,
      handler,
      fallback,
      status: 'HEALTHY',
      failures: 0
    });
  }

  async dispatch(toolName, payload, options = { retries: 2, timeoutMs: 5000 }) {
    const tool = this.registry.get(toolName);
    if (!tool) {
      throw new Error(`Konektor '${toolName}' tidak ditemukan di registry.`);
    }

    const traceId = crypto.randomUUID();
    let attempt = 0;

    while (attempt <= options.retries) {
      try {
        const result = await this._runWithTimeout(tool.handler(payload), options.timeoutMs);
        tool.failures = 0;
        tool.status = 'HEALTHY';
        this._recordAudit(traceId, toolName, tool.sector, 'SUCCESS', payload);
        return { traceId, status: 'OK', source: 'PRIMARY', data: result };
      } catch (err) {
        attempt++;
        tool.failures++;
        if (attempt > options.retries) {
          tool.status = 'DEGRADED';
          if (typeof tool.fallback === 'function') {
            const fallbackData = await tool.fallback(payload);
            this._recordAudit(traceId, toolName, tool.sector, 'FALLBACK_USED', payload);
            return { traceId, status: 'DEGRADED_OK', source: 'FALLBACK', data: fallbackData };
          }
          this._recordAudit(traceId, toolName, tool.sector, 'FAILED', { error: err.message });
          throw err;
        }
      }
    }
  }

  _runWithTimeout(promise, ms) {
    return Promise.race([
      promise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout eksekusi konektor')), ms))
    ]);
  }

  _recordAudit(traceId, toolName, sector, outcome, detail) {
    this.auditLogs.push({
      timestamp: new Date().toISOString(),
      traceId,
      toolName,
      sector,
      outcome,
      hash: crypto.createHash('sha256').update(JSON.stringify(detail)).digest('hex').slice(0, 16)
    });
    if (this.auditLogs.length > 500) this.auditLogs.shift();
  }
}
