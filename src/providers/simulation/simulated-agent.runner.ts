import type {
  AgentExecutionRequest,
  AgentExecutionResult,
  AgentProgressEvent,
  AgentRole,
  AgentRunner,
  ProviderMeta,
} from '../contracts.js';
import {
  writeDesignFixture,
  writeDevelopmentFixture,
  writeResearchFixture,
  type FixtureResult,
} from './fixtures.js';

export interface SimulatedAgentRunnerOptions {
  clock?: () => Date;
}

/**
 * The simulated external agent.
 *
 * It writes real files into the business workspace and reports progress through
 * the same hook the execution manager gives a real runner. It cannot mark a
 * stage successful — the execution manager validates the artifact and only then
 * advances the pipeline.
 *
 * Terminal scenarios are returned as *results*, not thrown, so the execution
 * manager records the correct terminal state:
 *   - `agent_timeout` → execution `timed_out`
 *   - `agent_cancel`  → execution `cancelled`
 * `agent_crash` throws without a result, which leaves the execution running for
 * the stale-execution sweeper to mark as completion missing.
 */
export class SimulatedAgentRunner implements AgentRunner {
  readonly meta: ProviderMeta = {
    name: 'simulated-agent',
    mode: 'simulation',
    simulated: true,
  };

  private readonly clock: () => Date;

  constructor(options: SimulatedAgentRunnerOptions = {}) {
    this.clock = options.clock ?? (() => new Date());
  }

  async execute(
    request: AgentExecutionRequest,
    hooks: { onProgress: (event: AgentProgressEvent) => Promise<void> | void },
  ): Promise<AgentExecutionResult> {
    const scenario = request.scenario ?? 'happy';
    const role: AgentRole = request.agentRole;

    await hooks.onProgress({
      message: `${role} agent started`,
      payload: { simulated: true, provider: this.meta.name, scenario },
    });

    if (scenario === 'agent_timeout') {
      return {
        executionId: request.executionId,
        status: 'failed',
        error: { code: 'timeout', message: 'Simulated agent exceeded its timeout' },
      };
    }

    if (scenario === 'agent_cancel') {
      return {
        executionId: request.executionId,
        status: 'failed',
        error: { code: 'cancelled', message: 'Simulated agent was cancelled' },
      };
    }

    if (scenario === 'agent_crash') {
      throw new Error('Simulated agent process exited without a completion callback');
    }

    await hooks.onProgress({
      message: `${role} agent is generating fixture artifacts`,
      payload: { simulated: true, step: 'generate' },
    });

    const now = this.clock();
    const fixture = await this.generate(role, request, now);

    await hooks.onProgress({
      message: `${role} agent wrote its artifact`,
      payload: { simulated: true, artifact: fixture.artifact, written: fixture.written },
    });

    return {
      executionId: request.executionId,
      status: 'completed',
      summary: `Simulated ${role} stage completed (${scenario})`,
      output: {
        simulated: true,
        provider: this.meta.name,
        scenario,
        artifact: fixture.artifact,
        written: fixture.written,
      },
      artifacts: [fixture.artifact],
    };
  }

  async cancel(_executionId: string): Promise<void> {
    // Nothing external to stop. The execution manager persists the cancellation.
  }

  private async generate(
    role: AgentRole,
    request: AgentExecutionRequest,
    now: Date,
  ): Promise<FixtureResult> {
    switch (role) {
      case 'research':
        return writeResearchFixture(request, now);
      case 'design':
        return writeDesignFixture(request, now);
      case 'development':
        return writeDevelopmentFixture(request, now);
    }
  }
}
