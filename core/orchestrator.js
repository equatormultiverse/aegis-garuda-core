import { AutonomousPolicyEngine } from './policy_engine.js';

export class AutonomousBeaconAgent {
  constructor(nodeId, connectorBus, meshSync = null, policyEngine = new AutonomousPolicyEngine()) {
    this.nodeId = nodeId;
    this.bus = connectorBus;
    this.mesh = meshSync;
    this.policy = policyEngine;
  }

  async executeMission(mission) {
    console.log(`[NODE:${this.nodeId}] Menerima misi: ${mission.goal}`);
    if (this.mesh) {
      await this.mesh.appendEvent('MISSION_STARTED', { goal: mission.goal });
    }

    const { plan, advisory } = await this.policy.buildPlan(mission);
    const results = [];

    for (const step of plan) {
      const output = await this.bus.dispatch(step.tool, step.input);
      results.push({ step: step.tool, output });
    }

    const report = {
      nodeId: this.nodeId,
      mission: mission.goal,
      advisory,
      completedAt: new Date().toISOString(),
      results,
      auditTrailCount: this.bus.auditLogs.length
    };

    if (this.mesh) {
      await this.mesh.appendEvent('MISSION_COMPLETED', {
        goal: mission.goal,
        stepsCount: results.length,
        advisory
      });
    }

    return report;
  }
}
