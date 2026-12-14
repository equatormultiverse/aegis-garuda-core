export class AutonomousPolicyEngine {
  constructor({ localLlmUrl = null, timeoutMs = 1500 } = {}) {
    this.localLlmUrl = localLlmUrl;
    this.timeoutMs = timeoutMs;
  }

  // Penasihat Transformer/LLM opsional (non-blocking): jika mati/lambat, langsung kembali ke mode lokal
  async queryOptionalTransformer(mission, currentPlan) {
    if (!this.localLlmUrl) {
      return { used: false, reason: 'NO_LOCAL_LLM_CONFIGURED', extraSteps: [] };
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);

    try {
      const res = await fetch(this.localLlmUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          role: 'MULTI_AGENT_ADVISOR',
          missionGoal: mission.goal || 'UNNAMED_MISSION',
          plannedTools: currentPlan.map((p) => p.tool)
        }),
        signal: ctrl.signal
      });
      clearTimeout(timer);

      if (!res.ok) {
        return { used: false, reason: `HTTP_${res.status}`, extraSteps: [] };
      }

      const data = await res.json();
      const allowedTools = new Set([
        'tech.node_diagnostics',
        'science.energy_balance',
        'science.open_bridge',
        'finance.cashflow_health',
        'finance.dca_projection',
        'git.status_summary',
        'audit.export_summary'
      ]);

      const extraSteps = Array.isArray(data?.suggestedSteps)
        ? data.suggestedSteps
            .filter((s) => s && allowedTools.has(s.tool) && typeof s.input === 'object')
            .slice(0, 3)
        : [];

      return {
        used: true,
        reason: 'TRANSFORMER_ADVISORY_OK',
        extraSteps
      };
    } catch {
      clearTimeout(timer);
      return { used: false, reason: 'TRANSFORMER_UNAVAILABLE_LOCAL_AUTONOMY', extraSteps: [] };
    }
  }

  async buildPlan(mission) {
    const plan = [];
    const agentsInvolved = ['PlannerAgent', 'GuardianAgent', 'AuditorAgent'];

    // --- PlannerAgent: Menyusun langkah utama berdasarkan misi ---
    if (mission.ensureGitignore) {
      plan.push({ agent: 'GuardianAgent', tool: 'git.ensure_gitignore', input: mission.ensureGitignore });
    }

    if (mission.gitStatus) {
      plan.push({ agent: 'GuardianAgent', tool: 'git.status_summary', input: mission.gitStatus });
    }

    if (mission.httpGet) {
      plan.push({ agent: 'PlannerAgent', tool: 'net.http_json_get', input: mission.httpGet });
    }

    if (mission.readFile) {
      plan.push({ agent: 'PlannerAgent', tool: 'io.read_file', input: mission.readFile });
    }

    if (mission.techDiag) {
      plan.push({ agent: 'GuardianAgent', tool: 'tech.node_diagnostics', input: mission.techDiag });
    }

    if (mission.healthData) {
      plan.push({ agent: 'PlannerAgent', tool: 'health.fhir_validator', input: mission.healthData });
      plan.push({
        agent: 'GuardianAgent',
        tool: 'health.privacy_guard',
        input: {
          patientId: mission.healthData.id,
          encounterType: mission.healthData.encounterType || 'TELEMETRY',
          notes: mission.healthData.notes || ''
        }
      });
    }

    // --- GuardianAgent: Evaluasi ambang batas risiko & self-healing ---
    if (mission.financeData) {
      plan.push({ agent: 'PlannerAgent', tool: 'finance.cashflow_health', input: mission.financeData });
      const { income = 0, expense = 0, reserve = 0 } = mission.financeData;
      const runway = expense > 0 ? reserve / expense : 999;
      if (income < expense || runway < 6) {
        plan.push({
          agent: 'GuardianAgent',
          tool: 'science.open_bridge',
          input: {
            title: 'Alert Ketahanan Arus Kas & Efisiensi Biaya',
            domain: 'FinancialResilience',
            metrics: { runwayMonths: Number(runway.toFixed(1)), netFlow: income - expense }
          }
        });
      }
    }

    if (mission.dcaPlan) {
      plan.push({ agent: 'PlannerAgent', tool: 'finance.dca_projection', input: mission.dcaPlan });
    }

    if (mission.energyData) {
      plan.push({ agent: 'PlannerAgent', tool: 'science.energy_balance', input: mission.energyData });
      const { renewableShare = 1, computeLoadIndex = 0 } = mission.energyData;
      if (renewableShare < 0.5 || computeLoadIndex > 0.8) {
        plan.push({
          agent: 'GuardianAgent',
          tool: 'science.open_bridge',
          input: {
            title: 'Self-Healing Energi & Beban Komputasi',
            domain: 'RenewableEdgeBalance',
            metrics: { renewableShare, computeLoadIndex }
          }
        });
      }
    }

    if (mission.scienceData) {
      plan.push({ agent: 'PlannerAgent', tool: 'science.open_bridge', input: mission.scienceData });
    }

    // --- Transformer opsional (non-blocking) ---
    const llmAdvice = await this.queryOptionalTransformer(mission, plan);
    for (const extra of llmAdvice.extraSteps) {
      plan.push({
        agent: 'TransformerAdvisorAgent',
        tool: extra.tool,
        input: extra.input
      });
    }

    // --- Transport, Audit & Persistence ---
    if (mission.webhook) {
      plan.push({ agent: 'AuditorAgent', tool: 'net.webhook_push', input: mission.webhook });
    }

    if (mission.flushWebhookQueue) {
      plan.push({ agent: 'GuardianAgent', tool: 'net.flush_webhook_queue', input: mission.flushWebhookQueue });
    }

    if (mission.exportAudit) {
      plan.push({ agent: 'AuditorAgent', tool: 'audit.export_summary', input: mission.exportAudit });
    }

    if (mission.writeFile) {
      plan.push({ agent: 'AuditorAgent', tool: 'io.write_file', input: mission.writeFile });
    }

    return {
      plan,
      agents: agentsInvolved,
      transformer: {
        used: llmAdvice.used,
        reason: llmAdvice.reason,
        addedSteps: llmAdvice.extraSteps.length
      },
      advisory: 'MULTI_AGENT_LOCAL_FIRST_ACTIVE'
    };
  }
}
