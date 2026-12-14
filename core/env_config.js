import path from 'node:path';

export function loadRuntimeConfig(defaults = {}) {
  const env = process.env;
  const nodeId = env.MERCUSUAR_NODE_ID || env.BEACON_NODE_ID || defaults.nodeId || 'GARUDA-EDGE-01';
  const host = env.BEACON_HOST || defaults.host || '127.0.0.1';
  const port = Number(env.BEACON_PORT || defaults.port || 8787);
  const dataDir = path.resolve(env.BEACON_DATA_DIR || defaults.dataDir || './.garuda_data');
  const syncIntervalMs = Number(env.BEACON_SYNC_INTERVAL_MS || defaults.syncIntervalMs || 15000);
  const maxJournalLines = Number(env.BEACON_MAX_JOURNAL_LINES || defaults.maxJournalLines || 300);
  const localLlmUrl = env.BEACON_LOCAL_LLM_URL || defaults.localLlmUrl || null;
  const peersRaw = env.BEACON_PEERS || '';
  const peers = peersRaw
    ? peersRaw.split(',').map((s) => s.trim()).filter(Boolean)
    : (defaults.peers || ['http://127.0.0.1:8787/sync', 'local-relay']);

  return {
    nodeId: nodeId.replace(/\s+/g, '-'),
    host,
    port,
    dataDir,
    syncIntervalMs,
    maxJournalLines,
    localLlmUrl,
    peers
  };
}
