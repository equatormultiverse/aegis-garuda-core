export function registerCoreConnectors(bus) {
  bus.registerTool({
    name: 'health.fhir_validator',
    sector: 'health',
    protocol: 'FHIR_R4',
    handler: async (patientRecord) => {
      const valid = Boolean(patientRecord?.resourceType === 'Patient' && patientRecord?.id);
      return {
        interoperable: valid,
        standard: 'HL7-FHIR-R4',
        note: valid ? 'Struktur siap pertukaran lintas faskes' : 'Format tidak memenuhi standar FHIR'
      };
    }
  });

  bus.registerTool({
    name: 'finance.cashflow_health',
    sector: 'finance',
    protocol: 'OPEN_LEDGER',
    handler: async ({ income, expense, reserve }) => {
      const netFlow = income - expense;
      const runwayMonths = expense > 0 ? Number((reserve / expense).toFixed(1)) : 999;
      return {
        netFlow,
        runwayMonths,
        status: runwayMonths >= 6 ? 'RESILIENT' : 'NEEDS_BUFFER'
      };
    }
  });

  bus.registerTool({
    name: 'science.open_bridge',
    sector: 'science',
    protocol: 'JSON_LD',
    handler: async ({ title, domain, metrics }) => ({
      '@context': 'https://schema.org',
      '@type': 'Dataset',
      name: title,
      about: domain,
      verifiedMetrics: metrics,
      nodeOrigin: 'ID-AEGIS-NODE'
    }),
    fallback: async (payload) => ({
      queuedForSync: true,
      localDraft: payload
    })
  });
}
