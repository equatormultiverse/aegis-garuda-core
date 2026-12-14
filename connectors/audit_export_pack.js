import fs from 'node:fs/promises';
import path from 'node:path';

export function registerAuditExportConnectors(bus, { baseDir = process.cwd() } = {}) {
  const resolvedBase = path.resolve(baseDir);
  const safePrefix = resolvedBase.endsWith(path.sep) ? resolvedBase : `${resolvedBase}${path.sep}`;

  bus.registerTool({
    name: 'audit.export_summary',
    sector: 'tech',
    protocol: 'AUDIT_SNAPSHOT',
    handler: async ({ outputFile = '.garuda_data/audit_summary.json', format = 'json' } = {}) => {
      const journalPath = path.resolve(resolvedBase, '.garuda_data/journal.jsonl');
      const targetPath = path.resolve(resolvedBase, outputFile);

      if (targetPath !== resolvedBase && !targetPath.startsWith(safePrefix)) {
        throw new Error('Path output di luar direktori kerja ditolak.');
      }

      let entries = [];
      try {
        const raw = await fs.readFile(journalPath, 'utf8');
        entries = raw
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
          .map((line) => {
            try {
              return JSON.parse(line);
            } catch {
              return null;
            }
          })
          .filter(Boolean);
      } catch {
        entries = [];
      }

      const byType = {};
      for (const item of entries) {
        const t = item.type || 'UNKNOWN';
        byType[t] = (byType[t] || 0) + 1;
      }

      const lastEntry = entries.length > 0 ? entries[entries.length - 1] : null;
      const summary = {
        exportedAt: new Date().toISOString(),
        totalJournalEntries: entries.length,
        countsByType: byType,
        latestHash: lastEntry?.hash || 'NONE',
        lastEventAt: lastEntry?.ts || null,
        registeredTools: Array.from(bus.registry.keys())
      };

      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      if (format === 'markdown' || format === 'md') {
        const lines = [
          '# Ringkasan Audit Simpul Mercusuar',
          `- Diekspor pada: ${summary.exportedAt}`,
          `- Total entri jurnal: ${summary.totalJournalEntries}`,
          `- Hash terakhir: \`${summary.latestHash}\``,
          `- Total konektor terdaftar: ${summary.registeredTools.length}`,
          '',
          '## Rincian Event per Tipe'
        ];
        for (const [k, v] of Object.entries(byType)) {
          lines.push(`- **${k}**: ${v}`);
        }
        await fs.writeFile(targetPath, `${lines.join('\n')}\n`, 'utf8');
      } else {
        await fs.writeFile(targetPath, JSON.stringify(summary, null, 2), 'utf8');
      }

      return {
        outputFile,
        format,
        totalJournalEntries: summary.totalJournalEntries,
        latestHash: summary.latestHash
      };
    }
  });
}
