import crypto from 'node:crypto';
import os from 'node:os';

export function registerExpandedConnectors(bus) {
  // 1. Sektor Industri Teknologi: Diagnostik runtime & kapasitas node
  bus.registerTool({
    name: 'tech.node_diagnostics',
    sector: 'tech',
    protocol: 'SYSTEM_TELEMETRY',
    handler: async () => {
      const totalMem = os.totalmem();
      const freeMem = os.freemem();
      const usedRatio = Number((((totalMem - freeMem) / totalMem) * 100).toFixed(1));
      return {
        platform: os.platform(),
        arch: os.arch(),
        uptimeSec: Math.floor(os.uptime()),
        memoryUsedPercent: usedRatio,
        registeredTools: bus.registry.size
      };
    }
  });

  // 2. Sektor Sains & Energi Terbarukan: Indeks keberlanjutan komputasi
  bus.registerTool({
    name: 'science.energy_balance',
    sector: 'science',
    protocol: 'GREEN_COMPUTE',
    handler: async ({ renewableShare = 0.5, computeLoadIndex = 0.4, site = 'ID-EDGE' }) => {
      const greenScore = Number(Math.max(0, Math.min(100, (renewableShare * 100) - (computeLoadIndex * 20))).toFixed(1));
      return {
        site,
        renewableShare,
        computeLoadIndex,
        greenScore,
        mode: greenScore >= 60 ? 'SUSTAINABLE_FULL' : 'ECO_THROTTLED'
      };
    }
  });

  // 3. Sektor Kesehatan: Pseudonimisasi / masking metadata sebelum pertukaran
  bus.registerTool({
    name: 'health.privacy_guard',
    sector: 'health',
    protocol: 'PRIVACY_BY_DESIGN',
    handler: async ({ patientId = 'UNKNOWN', encounterType = 'GENERAL', notes = '' }) => {
      const pseudoId = 'PX-' + crypto.createHash('sha256').update(String(patientId)).digest('hex').slice(0, 10).toUpperCase();
      return {
        pseudoId,
        encounterType,
        hasNotes: Boolean(notes && notes.trim().length > 0),
        privacyPolicy: 'LOCAL_MASKED_SHA256'
      };
    }
  });

  // 4. Sektor Kesehatan Finansial: Proyeksi akumulasi berkala (DCA) & diversifikasi
  bus.registerTool({
    name: 'finance.dca_projection',
    sector: 'finance',
    protocol: 'PORTFOLIO_MODEL',
    handler: async ({ monthlyContribution = 500000, months = 12, annualReturnRate = 0.08 }) => {
      const r = annualReturnRate / 12;
      let balance = 0;
      for (let i = 0; i < months; i++) {
        balance = (balance + monthlyContribution) * (1 + r);
      }
      const totalInvested = monthlyContribution * months;
      return {
        months,
        totalInvested,
        projectedValue: Math.round(balance),
        estimatedGain: Math.round(balance - totalInvested),
        disclaimer: 'Simulasi edukatif berbasis asumsi parameter, bukan nasihat investasi.'
      };
    }
  });
}
