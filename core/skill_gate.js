import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';

const RISKY_PATTERNS = [
  { id: 'CHILD_PROCESS', regex: /\b(child_process|execSync|execFileSync|spawnSync)\b/ },
  { id: 'DYNAMIC_EXEC', regex: /\b(exec|execFile|spawn)\s*\(/ },
  { id: 'DYNAMIC_EVAL', regex: /\b(eval\s*\(|new\s+Function\s*\()/ },
  { id: 'PROCESS_EXIT_KILL', regex: /\bprocess\.(exit|kill)\s*\(/ },
  { id: 'UNSAFE_FS_ROOT', regex: /\b(rm\s+-rf|chmod\s+777|\/etc\/passwd|\/etc\/shadow)\b/ },
  { id: 'PATH_TRAVERSAL', regex: /(\.\.\/|\.\.\\){2,}/ },
  { id: 'OBFUSCATED_HEX_CHAIN', regex: /(\\x[0-9a-fA-F]{2}){16,}/ },
];

function checkSyntaxWithoutExecuting(codeText, filename = 'skill_check.js') {
  try {
    const isEsmSyntax = /^\s*(import|export)\b/m.test(codeText);
    if (isEsmSyntax) {
      const normalized = codeText
        .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"]\s*;?/gm, '')
        .replace(/^\s*import\s+['"][^'"]+['"]\s*;?/gm, '')
        .replace(/^\s*export\s+default\s+/gm, 'const __default_export__ = ')
        .replace(/^\s*export\s+(const|let|var|function|async\s+function|class)\b/gm, '$1');
      new vm.Script(normalized, { filename });
      return { ok: true };
    }

    new vm.Script(codeText, { filename });
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err?.message || 'Syntax error' };
  }
}

export class SkillQuarantineGate {
  constructor({
    quarantineDir = './.garuda_data/skill_quarantine',
    verifiedDir = './.garuda_data/verified_skills',
    archiveDir = './.garuda_data/verified_skills_archive',
    maxBytes = 256 * 1024,
    maxQuarantineFiles = 100,
    maxVerifiedSkills = 500,
    maxArchiveSkills = 500,
    staleDays = 90,
    quarantineExpireDays = 450,
  } = {}) {
    this.quarantineDir = quarantineDir;
    this.verifiedDir = verifiedDir;
    this.archiveDir = archiveDir;
    this.maxBytes = maxBytes;
    this.maxQuarantineFiles = maxQuarantineFiles;
    this.maxVerifiedSkills = maxVerifiedSkills;
    this.maxArchiveSkills = maxArchiveSkills;
    this.staleDays = staleDays;
    this.staleMs = staleDays * 24 * 60 * 60 * 1000;
    this.quarantineExpireDays = quarantineExpireDays;
    this.quarantineExpireMs = quarantineExpireDays * 24 * 60 * 60 * 1000;
  }

  async init() {
    await fs.mkdir(this.quarantineDir, { recursive: true });
    await fs.mkdir(this.verifiedDir, { recursive: true });
    await fs.mkdir(this.archiveDir, { recursive: true });
  }

  sha256(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
  }

  scanCodeContent(codeText) {
    const findings = [];
    for (const rule of RISKY_PATTERNS) {
      if (rule.regex.test(codeText)) {
        findings.push(rule.id);
      }
    }
    return findings;
  }

  async listVerifiedSkillFiles() {
    await this.init();
    const entries = await fs.readdir(this.verifiedDir);
    return entries.filter((f) => f.endsWith('.js') || f.endsWith('.mjs'));
  }

  async countVerifiedSkills() {
    const files = await this.listVerifiedSkillFiles();
    return files.length;
  }

  async moveSkillToArchive(baseName) {
    await this.init();
    const srcSkill = path.join(this.verifiedDir, baseName);
    const srcMeta = `${srcSkill}.meta.json`;
    const stamp = Date.now();
    const dstSkill = path.join(this.archiveDir, `${stamp}_${baseName}`);
    const dstMeta = `${dstSkill}.meta.json`;

    await fs.rename(srcSkill, dstSkill).catch(() => {});
    await fs.rename(srcMeta, dstMeta).catch(() => {});

    return { file: baseName, archivedTo: dstSkill };
  }

  async enforceArchiveRetention() {
    await this.init();
    const entries = await fs.readdir(this.archiveDir);
    const archivedFiles = entries
      .filter((f) => !f.endsWith('.meta.json'))
      .sort();

    if (archivedFiles.length <= this.maxArchiveSkills) {
      return { pruned: 0, remaining: archivedFiles.length };
    }

    const overflow = archivedFiles.slice(0, archivedFiles.length - this.maxArchiveSkills);
    for (const fname of overflow) {
      const target = path.join(this.archiveDir, fname);
      await fs.unlink(target).catch(() => {});
      await fs.unlink(`${target}.meta.json`).catch(() => {});
    }

    return {
      pruned: overflow.length,
      remaining: archivedFiles.length - overflow.length,
    };
  }

  async archiveStaleSkills() {
    await this.init();
    const files = await this.listVerifiedSkillFiles();
    const now = Date.now();
    const items = [];

    for (const fname of files) {
      const fullPath = path.join(this.verifiedDir, fname);
      const stat = await fs.stat(fullPath).catch(() => null);
      if (!stat) continue;
      items.push({
        fname,
        mtimeMs: stat.mtimeMs,
      });
    }

    items.sort((a, b) => a.mtimeMs - b.mtimeMs);
    const toArchiveSet = new Set();

    for (const item of items) {
      if (now - item.mtimeMs >= this.staleMs) {
        toArchiveSet.add(item.fname);
      }
    }

    const projectedCountAfterStale = items.length - toArchiveSet.size;
    if (projectedCountAfterStale > this.maxVerifiedSkills) {
      const needMore = projectedCountAfterStale - this.maxVerifiedSkills;
      for (const item of items) {
        if (toArchiveSet.size >= needMore + [...toArchiveSet].filter((f) => {
          const found = items.find((x) => x.fname === f);
          return found && now - found.mtimeMs >= this.staleMs;
        }).length) {
          break;
        }
        toArchiveSet.add(item.fname);
      }
    }

    const archived = [];
    for (const fname of toArchiveSet) {
      const moved = await this.moveSkillToArchive(fname);
      archived.push(moved);
    }

    const archiveRetention = await this.enforceArchiveRetention();

    return {
      archivedCount: archived.length,
      archived,
      archiveRetention,
    };
  }

  async enforceQuarantineRetention() {
    await this.init();
    const now = Date.now();
    const entries = await fs.readdir(this.quarantineDir);
    const skillFiles = entries
      .filter((f) => !f.endsWith('.report.json'))
      .sort();

    let expiredCount = 0;
    const remainingFiles = [];

    for (const fname of skillFiles) {
      const fullPath = path.join(this.quarantineDir, fname);
      const stat = await fs.stat(fullPath).catch(() => null);
      if (!stat) continue;

      if (now - stat.mtimeMs >= this.quarantineExpireMs) {
        await fs.unlink(fullPath).catch(() => {});
        await fs.unlink(`${fullPath}.report.json`).catch(() => {});
        expiredCount += 1;
      } else {
        remainingFiles.push(fname);
      }
    }

    let overflowPruned = 0;
    if (remainingFiles.length > this.maxQuarantineFiles) {
      const overflow = remainingFiles.slice(0, remainingFiles.length - this.maxQuarantineFiles);
      for (const fname of overflow) {
        const target = path.join(this.quarantineDir, fname);
        await fs.unlink(target).catch(() => {});
        await fs.unlink(`${target}.report.json`).catch(() => {});
        overflowPruned += 1;
      }
    }

    const finalRemaining = Math.max(0, remainingFiles.length - overflowPruned);
    return {
      expiredPruned: expiredCount,
      overflowPruned,
      pruned: expiredCount + overflowPruned,
      remaining: finalRemaining,
    };
  }

  async quarantineFile(sourceFilePath, status, extra = {}) {
    await this.init();
    const baseName = path.basename(sourceFilePath);
    const qFile = path.join(this.quarantineDir, `${Date.now()}_${baseName}`);
    const rawBuf = await fs.readFile(sourceFilePath).catch(() => Buffer.alloc(0));

    await fs.writeFile(qFile, rawBuf);
    await fs.writeFile(
      `${qFile}.report.json`,
      JSON.stringify(
        {
          file: baseName,
          status,
          quarantinedAt: new Date().toISOString(),
          ...extra,
        },
        null,
        2
      ),
      'utf8'
    );

    const retention = await this.enforceQuarantineRetention();
    return {
      accepted: false,
      status,
      quarantinePath: qFile,
      retention,
      ...extra,
    };
  }

  async inspectAndPromote(sourceFilePath) {
    await this.init();
    const baseName = path.basename(sourceFilePath);
    const ext = path.extname(baseName).toLowerCase();

    if (ext !== '.js' && ext !== '.mjs') {
      return this.quarantineFile(sourceFilePath, 'QUARANTINED_EXT', {
        reason: `Ekstensi tidak diizinkan: ${ext || '(tanpa ekstensi)'}`,
      });
    }

    const rawBuf = await fs.readFile(sourceFilePath);
    const hash = this.sha256(rawBuf);

    if (rawBuf.length === 0 || rawBuf.length > this.maxBytes) {
      return this.quarantineFile(sourceFilePath, 'QUARANTINED_SIZE', {
        hash,
        reason: `Ukuran file ${rawBuf.length} byte di luar batas (1..${this.maxBytes})`,
      });
    }

    const codeText = rawBuf.toString('utf8');
    const findings = this.scanCodeContent(codeText);

    if (findings.length > 0) {
      return this.quarantineFile(sourceFilePath, 'QUARANTINED_RISK', {
        hash,
        findings,
      });
    }

    const syntaxCheck = checkSyntaxWithoutExecuting(codeText, baseName);
    if (!syntaxCheck.ok) {
      return this.quarantineFile(sourceFilePath, 'QUARANTINED_BROKEN_MODULE', {
        hash,
        reason: syntaxCheck.reason,
      });
    }

    const verifiedPath = path.join(this.verifiedDir, baseName);
    const existsAlready = await fs.access(verifiedPath).then(() => true).catch(() => false);
    const currentVerifiedCount = await this.countVerifiedSkills();

    if (!existsAlready && currentVerifiedCount >= this.maxVerifiedSkills) {
      await this.archiveStaleSkills();
      const afterArchiveCount = await this.countVerifiedSkills();
      if (afterArchiveCount >= this.maxVerifiedSkills) {
        return this.quarantineFile(sourceFilePath, 'QUARANTINED_SKILL_CAP', {
          hash,
          reason: `Batas maksimum ${this.maxVerifiedSkills} skill aktif tercapai`,
        });
      }
    }

    await fs.writeFile(verifiedPath, rawBuf);
    await fs.writeFile(
      `${verifiedPath}.meta.json`,
      JSON.stringify(
        {
          file: baseName,
          sha256: hash,
          verifiedAt: new Date().toISOString(),
          status: 'VERIFIED_LOCAL',
        },
        null,
        2
      ),
      'utf8'
    );

    return {
      accepted: true,
      status: 'VERIFIED',
      hash,
      verifiedPath,
    };
  }

  async processIncomingFolder(incomingDir, batchLimit = 10) {
    await this.init();
    await fs.mkdir(incomingDir, { recursive: true });

    const files = (await fs.readdir(incomingDir)).sort();
    const batch = files.slice(0, batchLimit);
    const results = [];

    for (const fname of batch) {
      const fullPath = path.join(incomingDir, fname);
      const stat = await fs.stat(fullPath).catch(() => null);
      if (!stat || !stat.isFile()) continue;

      const outcome = await this.inspectAndPromote(fullPath);
      await fs.unlink(fullPath).catch(() => {});
      results.push({ file: fname, ...outcome });
    }

    const staleArchive = await this.archiveStaleSkills();
    const retention = await this.enforceQuarantineRetention();

    return {
      processedCount: results.length,
      results,
      staleArchive,
      quarantineRetention: retention,
    };
  }
}
