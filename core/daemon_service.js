import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { VerifiedSkillLoader } from './verified_skill_loader.js';

export class BeaconDaemonService {
  constructor({
    nodeId,
    agent = null,
    mesh,
    transport,
    dataDir = './.garuda_data',
    syncIntervalMs = 15000,
    scheduledMission = null,
    scheduleIntervalMs = 45000,
    maxJournalLines = 300,
    httpPort = Number(process.env.PORT || process.env.PATROL_PORT || 8787),
    host = process.env.HOST || process.env.PATROL_HOST || '127.0.0.1',
    maxPatrolRows = 12,
    accessToken = process.env.PATROL_TOKEN || process.env.MERKUSUAR_TOKEN || '',
    skillGate = null,
    incomingSkillsDir = null,
    skillLoader = null
  }) {
    this.nodeId = nodeId;
    this.agent = agent;
    this.mesh = mesh;
    this.transport = transport;
    this.dataDir = dataDir;
    this.syncIntervalMs = syncIntervalMs;
    this.scheduledMission = scheduledMission;
    this.scheduleIntervalMs = scheduleIntervalMs;
    this.maxJournalLines = maxJournalLines;
    this.httpPort = Number(httpPort) || 8787;
    this.host = host || '127.0.0.1';
    this.maxPatrolRows = Math.max(5, Math.min(50, Number(maxPatrolRows) || 12));
    this.accessToken = String(accessToken || '').trim();
    this.skillGate = skillGate;
    this.incomingSkillsDir = incomingSkillsDir;
    this.skillLoader = skillLoader || new VerifiedSkillLoader({
      verifiedDir: path.join(this.dataDir, 'verified_skills'),
      maxCachedModules: 50
    });
    this.quarantineDir = path.join(this.dataDir, 'skill_quarantine');
    this.timer = null;
    this.scheduleTimer = null;
    this.server = null;
    this.lastSync = null;
    this.lastMissionSummary = null;
    this.lastSkillTelemetry = null;
    this.totalEstimatedTokens = 0;
    this.patrolFeed = [];
    this.startedAt = new Date().toISOString();
  }

  extractToken(req, urlObj) {
    const authHeader = String(req.headers['authorization'] || '');
    const bearer = authHeader.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : '';
    const headerToken = String(req.headers['x-patrol-token'] || '').trim();
    const queryToken = String(urlObj.searchParams.get('token') || '').trim();
    return bearer || headerToken || queryToken || '';
  }

  isAuthorized(req, urlObj) {
    if (!this.accessToken) return true;
    const provided = this.extractToken(req, urlObj);
    return provided === this.accessToken;
  }

  estimateTokens(obj) {
    try {
      const text = typeof obj === 'string' ? obj : JSON.stringify(obj);
      return Math.max(1, Math.ceil(text.length / 4));
    } catch {
      return 1;
    }
  }

  recordPatrolMovement({ kind, target, detail, status = 'OK', tokens = 0 }) {
    this.totalEstimatedTokens += Number(tokens || 0);
    this.patrolFeed.unshift({
      time: new Date().toISOString().slice(11, 19),
      kind,
      target,
      detail,
      status,
      tokens: Number(tokens || 0)
    });
    if (this.patrolFeed.length > this.maxPatrolRows) {
      this.patrolFeed.length = this.maxPatrolRows;
    }
  }

  sampleRuntimeTelemetry(durationMs = 0) {
    const totalMem = os.totalmem() || 1;
    const freeMem = os.freemem() || 0;
    const sysUsedRatio = Math.max(0, Math.min(1, (totalMem - freeMem) / totalMem));
    const procMem = process.memoryUsage();
    const rssMb = Number((procMem.rss / (1024 * 1024)).toFixed(1));
    const heapUsedMb = Number((procMem.heapUsed / (1024 * 1024)).toFixed(1));
    const memoryUsedPercent = Number((sysUsedRatio * 100).toFixed(1));

    const avgLoad = Array.isArray(os.loadavg()) ? Number(os.loadavg()[0] || 0) : 0;
    const cpuCount = Math.max(1, (os.cpus() || []).length);
    const osLoadRatio = Math.min(1, avgLoad / cpuCount);
    const execLoadFactor = Math.min(0.35, durationMs / 250);
    const computeLoadIndex = Number(
      Math.max(0, Math.min(1, sysUsedRatio * 0.65 + osLoadRatio * 0.25 + execLoadFactor)).toFixed(2)
    );

    return {
      memoryUsedPercent,
      computeLoadIndex,
      durationMs: Number(durationMs.toFixed(1)),
      rssMb,
      heapUsedMb,
      cachedModules: this.skillLoader.cache.size,
      maxCachedModules: this.skillLoader.maxCachedModules || 50,
      estimatedTokensTotal: this.totalEstimatedTokens,
      peers: Array.isArray(this.mesh?.peers) ? this.mesh.peers : [],
      sampledAt: new Date().toISOString()
    };
  }

  async listQuarantinedFiles() {
    try {
      const entries = await fs.readdir(this.quarantineDir, { withFileTypes: true });
      return entries
        .filter((e) => e.isFile() && !e.name.endsWith('.meta.json'))
        .map((e) => e.name)
        .sort();
    } catch {
      return [];
    }
  }

  async countLines(filePath) {
    try {
      const raw = await fs.readFile(filePath, 'utf8');
      return raw.trim().split('\n').filter(Boolean).length;
    } catch {
      return 0;
    }
  }

  async pruneFile(filePath, keepLines) {
    try {
      const raw = await fs.readFile(filePath, 'utf8');
      const lines = raw.trim().split('\n').filter(Boolean);
      if (lines.length > keepLines) {
        const trimmed = lines.slice(-keepLines).join('\n') + '\n';
        await fs.writeFile(filePath, trimmed, 'utf8');
        return lines.length - keepLines;
      }
    } catch {
      // Abaikan jika file belum ada
    }
    return 0;
  }

  async runMission(missionPayload) {
    if (!this.agent) {
      throw new Error('Agent belum terpasang pada daemon');
    }
    const report = await this.agent.executeMission(missionPayload);
    this.lastMissionSummary = {
      mission: report.mission,
      completedAt: report.completedAt,
      stepsExecuted: report.results.length,
      tools: report.results.map((r) => r.step)
    };
    return report;
  }

  async tick() {
    await this.mesh.appendEvent('NODE_HEARTBEAT', {
      nodeId: this.nodeId,
      status: 'ALIVE'
    });
    this.lastSync = await this.mesh.syncWithFailover(this.transport);
    const tel = this.sampleRuntimeTelemetry(0);
    this.recordPatrolMovement({
      kind: 'PATROL_TICK',
      target: this.nodeId,
      detail: 'Mem ' + tel.memoryUsedPercent + '% · Beban ' + tel.computeLoadIndex,
      status: 'ALIVE',
      tokens: 0
    });

    if (typeof this.mesh.rotateAndCompactJournal === 'function') {
      await this.mesh.rotateAndCompactJournal();
    } else {
      await this.pruneFile(path.join(this.dataDir, 'journal.jsonl'), this.maxJournalLines);
    }
    await this.pruneFile(path.join(this.dataDir, 'relay_inbox.jsonl'), this.maxJournalLines);
    await this.pruneFile(path.join(this.dataDir, 'peer_inbox.jsonl'), this.maxJournalLines);
    await this.pruneFile(path.join(this.dataDir, 'outbox.jsonl'), this.maxJournalLines);

    if (this.skillGate) {
      if (this.incomingSkillsDir) {
        const scanRes = await this.skillGate.processIncomingFolder(this.incomingSkillsDir, 10);
        if (scanRes.processedCount > 0 || (scanRes.staleArchive?.archivedCount || 0) > 0) {
          await this.mesh.appendEvent('SKILL_GATE_PROCESSED', {
            processedCount: scanRes.processedCount,
            verified: scanRes.results.filter((r) => r.accepted).map((r) => r.file),
            quarantined: scanRes.results.filter((r) => !r.accepted).map((r) => ({
              file: r.file,
              status: r.status
            })),
            archivedStaleCount: scanRes.staleArchive?.archivedCount || 0
          });
        }
      } else {
        if (typeof this.skillGate.archiveStaleSkills === 'function') {
          await this.skillGate.archiveStaleSkills();
        }
        await this.skillGate.enforceQuarantineRetention();
      }
    }
  }

  startHttpServer() {
    const inboxFile = path.join(this.dataDir, 'peer_inbox.jsonl');
    const outboxFile = path.join(this.dataDir, 'outbox.jsonl');
    const journalFile = path.join(this.dataDir, 'journal.jsonl');

    this.server = http.createServer(async (req, res) => {
      const urlObj = new URL(req.url || '/', `http://${this.host}:${this.httpPort}`);
      const pathname = urlObj.pathname;

      if (req.method === 'GET' && pathname === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: true,
          nodeId: this.nodeId,
          startedAt: this.startedAt,
          latestHash: this.mesh.lastHash,
          lastSync: this.lastSync
        }));
        return;
      }

      if (!this.isAuthorized(req, urlObj)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized: token akses diperlukan' }));
        return;
      }

      if (req.method === 'GET' && pathname === '/patrol/state') {
        const [skills, quarantine] = await Promise.all([
          this.skillLoader.listSkills(),
          this.listQuarantinedFiles()
        ]);
        const telemetry = this.lastSkillTelemetry || this.sampleRuntimeTelemetry(0);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: true,
          nodeId: this.nodeId,
          skills,
          quarantine,
          telemetry,
          feed: this.patrolFeed
        }, null, 2));
        return;
      }

      if (req.method === 'GET' && pathname === '/metrics') {
        const telemetry = this.lastSkillTelemetry || this.sampleRuntimeTelemetry(0);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, telemetry }, null, 2));
        return;
      }

      if (req.method === 'GET' && pathname === '/status') {
        const outboxCount = await this.countLines(outboxFile);
        const journalCount = await this.countLines(journalFile);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: true,
          nodeId: this.nodeId,
          startedAt: this.startedAt,
          peers: this.mesh.peers,
          latestHash: this.mesh.lastHash,
          outboxPending: outboxCount,
          journalEntries: journalCount,
          lastSync: this.lastSync,
          lastMission: this.lastMissionSummary
        }, null, 2));
        return;
      }

      if (req.method === 'GET' && pathname === '/skills') {
        const skills = await this.skillLoader.listSkills();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: true,
          count: skills.length,
          cachedModules: this.skillLoader.cache.size,
          skills
        }, null, 2));
        return;
      }

      if (req.method === 'GET' && pathname === '/skills/quarantine') {
        const files = await this.listQuarantinedFiles();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: true,
          count: files.length,
          files
        }, null, 2));
        return;
      }

      if (req.method === 'POST' && pathname === '/skills/advise') {
        let body = '';
        req.on('data', (chunk) => {
          body += chunk.toString();
        });
        req.on('end', async () => {
          try {
            const { file, payload = {} } = JSON.parse(body || '{}');
            if (!file || typeof file !== 'string') {
              throw new Error('Field "file" wajib diisi nama file skill di verified_skills');
            }
            const t0 = performance.now();
            const pre = this.sampleRuntimeTelemetry(0);
            const enrichedPayload = {
              ...payload,
              context: {
                ...(payload.context || {}),
                memoryUsedPercent: pre.memoryUsedPercent,
                computeLoadIndex: pre.computeLoadIndex,
                rssMb: pre.rssMb,
                cachedModules: pre.cachedModules
              }
            };
            const result = await this.skillLoader.invokeAdvisory(file, enrichedPayload);
            const durationMs = performance.now() - t0;
            const telemetry = this.sampleRuntimeTelemetry(durationMs);
            this.lastSkillTelemetry = telemetry;
            const tokensUsed = this.estimateTokens(enrichedPayload) + this.estimateTokens(result);
            this.recordPatrolMovement({
              kind: 'SKILL_ADVISE',
              target: file,
              detail: durationMs.toFixed(1) + ' ms · Mem ' + telemetry.memoryUsedPercent + '%',
              status: 'OK',
              tokens: tokensUsed
            });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, file, tokensUsed, telemetry, result }, null, 2));
          } catch (err) {
            this.recordPatrolMovement({
              kind: 'SKILL_ADVISE',
              target: 'unknown',
              detail: err.message,
              status: 'ERR',
              tokens: 0
            });
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: err.message }));
          }
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/peers') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, peers: this.mesh.peers }, null, 2));
        return;
      }

      if (req.method === 'POST' && pathname === '/peers') {
        let body = '';
        req.on('data', (chunk) => {
          body += chunk.toString();
        });
        req.on('end', async () => {
          try {
            const { peer } = JSON.parse(body || '{}');
            if (!peer || typeof peer !== 'string') {
              throw new Error('Field "peer" wajib diisi string');
            }
            if (!this.mesh.peers.includes(peer)) {
              this.mesh.peers.unshift(peer);
              await this.mesh.appendEvent('PEER_REGISTERED', { peer });
              this.recordPatrolMovement({
                kind: 'PEER_ADD',
                target: peer,
                detail: 'Terdaftar di mesh',
                status: 'OK',
                tokens: 0
              });
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, peers: this.mesh.peers }));
          } catch (err) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: err.message }));
          }
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/mission') {
        if (!this.agent) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Agent belum terpasang pada daemon' }));
          return;
        }
        let body = '';
        req.on('data', (chunk) => {
          body += chunk.toString();
        });
        req.on('end', async () => {
          try {
            const missionPayload = JSON.parse(body || '{}');
            const report = await this.runMission(missionPayload);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, report }));
          } catch (err) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: err.message }));
          }
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/sync') {
        let body = '';
        req.on('data', (chunk) => {
          body += chunk.toString();
        });
        req.on('end', async () => {
          try {
            await fs.mkdir(this.dataDir, { recursive: true });
            await fs.appendFile(inboxFile, body.trim() + '\n', 'utf8');
            let senderNode = this.nodeId;
            try {
              const parsed = JSON.parse(body || '{}');
              senderNode = parsed.nodeId || parsed.sourceNode || parsed.from || parsed.peer || this.nodeId;
            } catch {}
            this.recordPatrolMovement({
              kind: 'MESH_SYNC',
              target: String(senderNode),
              detail: 'Paket sync diterima',
              status: 'OK',
              tokens: this.estimateTokens(body)
            });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ accepted: true, receiverNode: this.nodeId }));
          } catch (err) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ accepted: false, error: err.message }));
          }
        });
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not Found' }));
    });

    const authStatus = this.accessToken ? 'TOKEN_PROTECTED' : 'OPEN_LOCAL';
    this.server.listen(this.httpPort, this.host, () => {
      console.log(`[HTTP] Mercusuar (${authStatus}) aktif di http://${this.host}:${this.httpPort}`);
    });
  }

  installResilienceHandlers() {
    if (this._resilienceInstalled) return;
    this._resilienceInstalled = true;

    process.on('uncaughtException', (err) => {
      console.error('[UNCAUGHT_ERR]', err?.message || err);
      this.recordPatrolMovement({
        kind: 'SELF_HEAL',
        target: this.nodeId,
        detail: 'Menahan uncaughtException: ' + String(err?.message || err).slice(0, 80),
        status: 'WARN',
        tokens: 0
      });
    });

    process.on('unhandledRejection', (reason) => {
      const msg = reason instanceof Error ? reason.message : String(reason);
      console.error('[UNHANDLED_REJECTION]', msg);
      this.recordPatrolMovement({
        kind: 'SELF_HEAL',
        target: this.nodeId,
        detail: 'Menahan rejection: ' + msg.slice(0, 80),
        status: 'WARN',
        tokens: 0
      });
    });
  }

  async start() {
    this.installResilienceHandlers();
    this.startHttpServer();
    await this.tick();

    this.timer = setInterval(() => {
      this.tick().catch((err) => {
        console.error('[DAEMON_ERR]', err.message);
      });
    }, this.syncIntervalMs);

    if (this.scheduledMission && this.agent) {
      this.scheduleTimer = setInterval(() => {
        this.runMission(this.scheduledMission).catch((err) => {
          console.error('[SCHEDULE_ERR]', err.message);
        });
      }, this.scheduleIntervalMs);
      console.log(`[SCHEDULE] Misi berkala aktif tiap ${this.scheduleIntervalMs}ms`);
    }

    console.log(`[DAEMON] ${this.nodeId} berjalan tiap ${this.syncIntervalMs}ms. Tekan Ctrl+C untuk berhenti.`);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.scheduleTimer) clearInterval(this.scheduleTimer);
    if (this.server) this.server.close();
  }
}
