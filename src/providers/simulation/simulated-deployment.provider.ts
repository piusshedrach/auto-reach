import { sha256Hex } from '../../utils/hash.js';
import type {
  DeploymentInput,
  DeploymentProvider,
  DeploymentResult,
  ProviderMeta,
} from '../contracts.js';

/**
 * Simulation deployment boundary.
 *
 * The URL uses the reserved `.invalid` TLD, so it can never resolve to a public
 * website. No Vercel API is called and no files leave the machine.
 */
export class SimulatedDeploymentProvider implements DeploymentProvider {
  readonly meta: ProviderMeta = {
    name: 'simulated-deployment',
    mode: 'simulation',
    simulated: true,
  };

  async deploy(input: DeploymentInput): Promise<DeploymentResult> {
    if (input.scenario === 'failed_deployment') {
      return {
        provider: this.meta.name,
        externalDeploymentId: null,
        url: null,
        status: 'failed',
        simulated: true,
        error: {
          code: 'simulated_deployment_failure',
          message: 'Simulated deployment provider rejected the build',
        },
      };
    }

    const externalDeploymentId = `simdep_${sha256Hex(
      `${input.businessId}|${input.generationVersion}|${input.taskId}`,
    ).slice(0, 20)}`;

    return {
      provider: this.meta.name,
      externalDeploymentId,
      url: `https://preview.simulated.invalid/${input.businessId}/${input.generationVersion}`,
      status: 'deployed',
      simulated: true,
    };
  }
}
