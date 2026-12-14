import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';

const execFileAsync = promisify(execFile);

export function registerGitAndRepoConnectors(bus, { baseDir = process.cwd() } = {}) {
  const resolvedBase = path.resolve(baseDir);

  // 1. Cek ringkasan status repo Git lokal
  bus.registerTool({
    name: 'git.status_summary',
    sector: 'tech',
    protocol: 'GIT_CLI',
    handler: async () => {
      try {
        const { stdout: inside } = await execFileAsync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: resolvedBase });
        if (inside.trim() !== 'true') {
          return { isRepo: false, note: 'Direktori belum diinisialisasi sebagai repo Git' };
        }

        const { stdout: branchRaw } = await execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: resolvedBase });
        const { stdout: statusRaw } = await execFileAsync('git', ['status', '--porcelain'], { cwd: resolvedBase });
        let lastCommit = 'NONE';
        try {
          const { stdout: logRaw } = await execFileAsync('git', ['log', '-1', '--oneline'], { cwd: resolvedBase });
          lastCommit = logRaw.trim() || 'NONE';
        } catch {
          lastCommit = 'NO_COMMITS_YET';
        }

        const dirtyFiles = statusRaw.trim().split('\n').filter(Boolean);
        return {
          isRepo: true,
          branch: branchRaw.trim(),
          lastCommit,
          dirtyCount: dirtyFiles.length,
          dirtyPreview: dirtyFiles.slice(0, 10)
        };
      } catch (err) {
        return {
          isRepo: false,
          error: err.message
        };
      }
    }
  });

  // 2. Pastikan .gitignore aman untuk data runtime & kredensial
  bus.registerTool({
    name: 'git.ensure_gitignore',
    sector: 'tech',
    protocol: 'REPO_HYGIENE',
    handler: async () => {
      const gitignorePath = path.join(resolvedBase, '.gitignore');
      const requiredEntries = [
        '.garuda_data/',
        'node_modules/',
        '.env',
        '.env.*',
        '*.log'
      ];

      let existing = '';
      try {
        existing = await fs.readFile(gitignorePath, 'utf8');
      } catch {
        existing = '';
      }

      const existingLines = new Set(
        existing.split('\n').map((l) => l.trim()).filter(Boolean)
      );

      const added = [];
      for (const entry of requiredEntries) {
        if (!existingLines.has(entry)) {
          existingLines.add(entry);
          added.push(entry);
        }
      }

      const finalContent = Array.from(existingLines).join('\n') + '\n';
      await fs.writeFile(gitignorePath, finalContent, 'utf8');

      return {
        file: '.gitignore',
        addedEntries: added,
        totalRules: existingLines.size
      };
    }
  });
}
