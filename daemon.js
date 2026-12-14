import fs from 'node:fs';
import { UniversalConnectorBus } from './core/universal_bus.js';
import { registerCoreConnectors } from './connectors/sector_pack.js';
import { registerExpandedConnectors } from './connectors/expanded_pack.js';
import { registerAuditExportConnectors } from './connectors/audit_export_pack.js';
import { AutonomousBeaconAgent } from './core/orchestrator.js';
import { MeshSyncEngine } from './core/mesh_sync.js';
import { createUniversalTransport } from './core/transport_bridge.js';
import { BeaconDaemonService } from './core/daemon_service.js';
import { loadRuntimeConfig } from './core/env_config.js';
import { SkillQuarantineGate } from './core/skill_gate.js';

const cfg = loadRuntimeConfig({
  nodeId: 'GARUDA-EDGE-01',
  host: '127.0.0.1',
  port: 8787,
  dataDir: './.garuda_data',
  syncIntervalMs: 20000,
  maxJournalLines: 300
});

const incomingSkillsDir = `${cfg.dataDir}/incoming_skills`;
const skillGate = new SkillQuarantineGate({
  quarantineDir: `${cfg.dataDir}/skill_quarantine`,
  verifiedDir: `${cfg.dataDir}/verified_skills`,
  maxBytes: 256 * 1024,
  maxQuarantineFiles: 100,
  maxVerifiedSkills: 500
});
await skillGate.init();

const bus = new UniversalConnectorBus();
registerCoreConnectors(bus);
registerExpandedConnectors(bus);
registerAuditExportConnectors(bus, { baseDir: process.cwd() });

const mesh = new MeshSyncEngine({
  nodeId: cfg.nodeId,
  dataDir: cfg.dataDir,
  peers: cfg.peers,
  maxActiveJournalEntries: cfg.maxJournalLines
});
await mesh.init();

const agent = new AutonomousBeaconAgent(cfg.nodeId, bus, mesh);
const transport = await createUniversalTransport({
  relayFile: `${cfg.dataDir}/relay_inbox.jsonl`
});

const scheduledMission = {
  goal: 'Patroli Berkala Diagnostik & Energi',
  techDiag: { check: true },
  energyData: {
    renewableShare: 0.72,
    computeLoadIndex: 0.35
  },
  exportAudit: {
    format: 'both',
    baseName: 'patroli_berkala'
  }
};

const daemon = new BeaconDaemonService({
  nodeId: cfg.nodeId,
  agent,
  mesh,
  transport,
  dataDir: cfg.dataDir,
  syncIntervalMs: cfg.syncIntervalMs,
  scheduledMission,
  scheduleIntervalMs: 45000,
  maxJournalLines: cfg.maxJournalLines,
  httpPort: cfg.port,
  host: cfg.host,
  maxPatrolRows: cfg.maxJournalLines,
  skillGate,
  incomingSkillsDir
});

process.on('SIGINT', () => {
  console.log('\n[DAEMON] Menghentikan layanan mercusuar...');
  daemon.stop();
  process.exit(0);
});

process.on('SIGTERM', () => {
  console.log('\n[DAEMON] Menerima sinyal berhenti (SIGTERM)...');
  daemon.stop();
  process.exit(0);
});

const localDashboardPath = './core/patrol_dashboard_local.js';
if (fs.existsSync(localDashboardPath)) {
  const { BeaconDaemonService: LocalDashboardDaemon } = await import(localDashboardPath);
  const localDash = new LocalDashboardDaemon({
    nodeId: daemon.nodeId,
    agent: daemon.agent,
    mesh: daemon.mesh,
    transport: daemon.transport,
    dataDir: daemon.dataDir,
    httpPort: daemon.httpPort,
    host: daemon.host,
    skillGate: daemon.skillGate,
    incomingSkillsDir: daemon.incomingSkillsDir,
    skillLoader: daemon.skillLoader
  });
  daemon.renderDashboardHtml = () => localDash.renderDashboardHtml();
  const origStartHttp = daemon.startHttpServer.bind(daemon);
  daemon.startHttpServer = () => {
    origStartHttp();
    const prevListeners = daemon.server.listeners('request').slice();
    daemon.server.removeAllListeners('request');
    daemon.server.on('request', (req, res) => {
      const urlObj = new URL(req.url || '/', `http://${daemon.host}:${daemon.httpPort}`);
      if (req.method === 'GET' && urlObj.pathname === '/') {
        if (!daemon.isAuthorized(req, urlObj)) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Unauthorized: token akses diperlukan' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(daemon.renderDashboardHtml());
        return;
      }
      for (const fn of prevListeners) fn(req, res);
    });
  };
}

await daemon.start();
