import { describe, expect, it } from 'vitest';
import { renderResearchInstructions } from '../../src/modules/research/prompts/research.prompt.js';
import { renderTaskFile } from '../../src/providers/agents/freebuff.runner.js';
import type { AgentExecutionRequest } from '../../src/providers/contracts.js';

const request: AgentExecutionRequest = {
  executionId: 'exe_abcdefgh12345678',
  taskId: 'tsk_abcdefgh12345678',
  businessId: 'biz_abcdefgh12345678',
  agentRole: 'research',
  instructions: 'Research the business.',
  workspace: {
    root: 'C:/tmp/business',
    workingDirectory: 'C:/tmp/business/research',
  },
  context: { knownFacts: { name: 'Acme Dental' } },
  callback: {
    baseUrl: 'http://127.0.0.1:3000',
    token: 'callback-token-value',
  },
  timeoutMs: 300_000,
};

describe('research prompt', () => {
  it('states the required artifacts and the no-fabrication rules', () => {
    const prompt = renderResearchInstructions({
      businessId: 'biz_abcdefgh12345678',
      workspaceDir: 'C:/tmp/business',
      knownFacts: {
        name: 'Acme Dental',
        category: 'dental clinic',
        city: 'Lagos',
        website: null,
        phone: '+2348031234567',
        email: null,
        location: 'Lagos',
      },
    });

    expect(prompt).toContain('research/research-package.json');
    expect(prompt).toContain('research/notes.md');
    expect(prompt).toContain('research/review-request.json');
    expect(prompt).toContain('claimsSupported');
    expect(prompt).toContain('sourceType');
    expect(prompt).toContain('Do not fabricate information or assets');
    expect(prompt).toContain('Never pass an AI-generated image off as a');
    expect(prompt).toContain('Acme Dental');
    expect(prompt).toContain('dental clinic');
    expect(prompt).toContain('"status": "complete|partial"');
  });

  it('keeps callback credentials out of the reusable instructions', () => {
    const prompt = renderResearchInstructions({
      businessId: 'biz_abcdefgh12345678',
      workspaceDir: 'C:/tmp/business',
      knownFacts: {
        name: 'Acme Dental',
        category: null,
        city: null,
        website: null,
        phone: null,
        email: null,
        location: null,
      },
    });

    expect(prompt).not.toContain('callback-token-value');
    expect(prompt).not.toContain('http://127.0.0.1:3000');
  });

  it('puts the scoped callback credentials in the rendered task file', () => {
    const task = renderTaskFile(request);

    expect(task).toContain('## Callback');
    expect(task).toContain(`${request.callback.baseUrl}/api/agent-executions/${request.executionId}/progress`);
    expect(task).toContain(`${request.callback.baseUrl}/api/agent-executions/${request.executionId}/review`);
    expect(task).toContain(`${request.callback.baseUrl}/api/agent-executions/${request.executionId}/complete`);
    expect(task).toContain(request.callback.token);
    expect(task).toContain('scoped to this execution');
  });
});
