import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export class VerifiedSkillLoader {
  constructor({ verifiedDir, maxCachedModules = 50 }) {
    this.verifiedDir = path.resolve(verifiedDir);
    this.maxCachedModules = maxCachedModules;
    this.cache = new Map();
  }

  async listSkills() {
    try {
      const entries = await fs.readdir(this.verifiedDir, { withFileTypes: true });
      return entries
        .filter((e) => e.isFile() && /\.(mjs|js)$/i.test(e.name))
        .map((e) => e.name)
        .sort();
    } catch {
      return [];
    }
  }

  resolveSafeSkillPath(fileName) {
    const cleaned = path.basename(String(fileName || ''));
    if (!cleaned || !/\.(mjs|js)$/i.test(cleaned)) {
      throw new Error('Nama file skill tidak valid');
    }
    const resolved = path.resolve(this.verifiedDir, cleaned);
    if (!resolved.startsWith(this.verifiedDir + path.sep)) {
      throw new Error('Akses path skill di luar verified_skills ditolak');
    }
    return resolved;
  }

  async loadSkillModule(fileName) {
    const resolvedPath = this.resolveSafeSkillPath(fileName);
    const cacheKey = path.basename(resolvedPath);

    if (this.cache.has(cacheKey)) {
      const mod = this.cache.get(cacheKey);
      this.cache.delete(cacheKey);
      this.cache.set(cacheKey, mod);
      return mod;
    }

    await fs.access(resolvedPath);
    const mod = await import(`${pathToFileURL(resolvedPath).href}?t=${Date.now()}`);

    if (this.cache.size >= this.maxCachedModules) {
      const oldestKey = this.cache.keys().next().value;
      this.cache.delete(oldestKey);
    }
    this.cache.set(cacheKey, mod);
    return mod;
  }

  async invokeAdvisory(fileName, payload = {}) {
    const mod = await this.loadSkillModule(fileName);
    if (typeof mod.adviseMission !== 'function') {
      throw new Error(`Skill '${fileName}' tidak memiliki fungsi adviseMission`);
    }
    return await mod.adviseMission(payload);
  }
}
