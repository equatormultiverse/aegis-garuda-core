import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export class MeshSyncEngine {
  constructor({
    nodeId,
    dataDir = './.garuda_data',
    peers = [],
    maxActiveJournalEntries = 300,
    maxArchiveFiles = 30
  }) {
    this.nodeId = nodeId;
    this.dataDir = dataDir;
    this.archiveDir = path.join(dataDir, 'archives');
    this.peers = peers;
    this.maxActiveJournalEntries = maxActiveJournalEntries;
    this.maxArchiveFiles = maxArchiveFiles;
    this.journalPath = path.join(dataDir, 'journal.jsonl');
    this.outboxPath = path.join(dataDir, 'outbox.jsonl');
    this.quarantinePath = path.join(dataDir, 'quarantine_corrupt.jsonl');
    this.lastHash = 'GENESIS';
  }

  computeHash(prevHash, payload) {
    return crypto
      .createHash('sha256')
      .update(`${prevHash}|${JSON.stringify(payload)}`)
      .digest('hex');
  }

  async init() {
    await fs.mkdir(this.dataDir, { recursive: true });
    await fs.mkdir(this.archiveDir, { recursive: true });

    try {
      const raw = await fs.readFile(this.journalPath, 'utf8');
      const lines = raw.trim().split('\n').filter(Boolean);
      const validEntries = [];
      const corruptLines = [];

      for (const line of lines) {
        try {
          const parsed = JSON.parse(line);
          if (parsed && typeof parsed.hash === 'string') {
            validEntries.push(parsed);
          } else {
            corruptLines.push(line);
          }
        } catch {
          corruptLines.push(line);
        }
      }

      // Self-healing: pisahkan baris rusak ke karantina & tulis ulang jurnal bersih jika perlu
      if (corruptLines.length > 0) {
        await fs.appendFile(this.quarantinePath, corruptLines.join('\n') + '\n', 'utf8');
        const healedContent = validEntries.length > 0
          ? validEntries.map((e) => JSON.stringify(e)).join('\n') + '\n'
          : '';
        await fs.writeFile(this.journalPath, healedContent, 'utf8');
      }

      if (validEntries.length > 0) {
        this.lastHash = validEntries[validEntries.length - 1].hash;
      }
    } catch {
      this.lastHash = 'GENESIS';
    }
  }

  async appendEvent(type, data) {
    const entry = {
      id: crypto.randomUUID(),
      nodeId: this.nodeId,
      type,
      ts: new Date().toISOString(),
      prevHash: this.lastHash,
      data
    };
    entry.hash = this.computeHash(this.lastHash, entry);
    this.lastHash = entry.hash;

    const serialized = JSON.stringify(entry) + '\n';
    await fs.appendFile(this.journalPath, serialized, 'utf8');
    await fs.appendFile(this.outboxPath, serialized, 'utf8');
    return entry;
  }

  // Memisahkan entri lama ke folder archives/ sebelum dipangkas agar jurnal aktif tetap ramping
  async rotateAndCompactJournal() {
    let raw = '';
    try {
      raw = await fs.readFile(this.journalPath, 'utf8');
    } catch {
      return { archived: 0, kept: 0 };
    }

    const lines = raw.trim().split('\n').filter(Boolean);
    if (lines.length <= this.maxActiveJournalEntries) {
      return { archived: 0, kept: lines.length };
    }

    const overflowCount = lines.length - this.maxActiveJournalEntries;
    const toArchive = lines.slice(0, overflowCount);
    const toKeep = lines.slice(overflowCount);

    const dateStamp = new Date().toISOString().slice(0, 10);
    const archiveFile = path.join(this.archiveDir, `journal-${dateStamp}.jsonl`);
    await fs.mkdir(this.archiveDir, { recursive: true });
    await fs.appendFile(archiveFile, toArchive.join('\n') + '\n', 'utf8');
    await fs.writeFile(this.journalPath, toKeep.join('\n') + '\n', 'utf8');

    // Batasi jumlah file arsip lama agar penyimpanan tidak penuh bertahun-tahun
    const files = (await fs.readdir(this.archiveDir))
      .filter((f) => f.startsWith('journal-') && f.endsWith('.jsonl'))
      .sort();

    if (files.length > this.maxArchiveFiles) {
      const oldFiles = files.slice(0, files.length - this.maxArchiveFiles);
      for (const oldFile of oldFiles) {
        await fs.unlink(path.join(this.archiveDir, oldFile)).catch(() => {});
      }
    }

    return {
      archived: overflowCount,
      kept: toKeep.length,
      archiveFile: path.relative(process.cwd(), archiveFile)
    };
  }

  async syncWithFailover(transport) {
    let rawOutbox = '';
    try {
      rawOutbox = await fs.readFile(this.outboxPath, 'utf8');
    } catch {
      return { synced: 0, status: 'EMPTY_OUTBOX' };
    }

    const batch = rawOutbox.trim().split('\n').filter(Boolean);
    if (batch.length === 0) {
      return { synced: 0, status: 'EMPTY_OUTBOX' };
    }

    const result = await transport.sendBatch(this.peers, batch);
    if (result.delivered) {
      await fs.writeFile(this.outboxPath, '', 'utf8');
      return {
        synced: batch.length,
        targetPeer: result.peer,
        status: 'SYNCED'
      };
    }

    return {
      synced: 0,
      status: 'PENDING_RETRY',
      reason: result.reason
    };
  }
}
