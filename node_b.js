import { UniversalConnectorBus } from './core/universal_bus.js';
import { registerCoreConnectors } from './connectors/sector_pack.js';
import { registerExpandedConnectors } from './connectors/expanded_pack.js';
import { AutonomousBeaconAgent } from './core/orchestrator.js';
import { MeshSyncEngine } from './core/mesh_sync.js';
import { createUniversalTransport } from './core/transport_bridge.js';
import { BeaconDaemonService } from './core/daemon_service.js';

const bus = new UniversalConnectorBus();
registerCoreConnectors(bus);
registerExpandedConnectors(bus);

const dataDir = './.garuda_data_b';
const mesh = new MeshSyncEngine({
  nodeId: 'GARUDA-EDGE-02',
  dataDir,
  peers: ['http://127.0.0.1:8787/sync', 'local-relay']
});
await mesh.init();

const agent = new AutonomousBeaconAgent('GARUDA-EDGE-02', bus, mesh);
const transport = await createUniversalTransport({ relayFile: `${dataDir}/relay_inbox.jsonl` });
const daemon = new BeaconDaemonService({
  nodeId: 'GARUDA-EDGE-02',
  agent,
  mesh,
  transport,
  dataDir,
  syncIntervalMs: 25000,
  httpPort: 8788
});

process.on('SIGINT', () => {
  console.log('\n[NODE-B] Menghentikan layanan...');
  daemon.stop();
  process.exit(0);
});

await daemon.start();
