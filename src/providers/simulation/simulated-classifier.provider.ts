import type { ClassificationCategory } from '../../domain/lifecycle.js';
import type {
  ClassificationInput,
  ClassificationProvider,
  ClassificationResult,
  ProviderMeta,
} from '../contracts.js';

interface FixtureClassification {
  category: ClassificationCategory;
  confidence: number;
  reasoning: string;
}

/**
 * Deterministic fixture classifications. A test selects one by setting the
 * conversation scenario, or by using text that matches the rules below.
 * No model is called and no randomness is involved.
 */
const SCENARIOS = {
  interested: {
    category: 'interested',
    confidence: 0.92,
    reasoning: 'Fixture: recipient asked for the sample',
  },
  automated: {
    category: 'automated_reply',
    confidence: 0.96,
    reasoning: 'Fixture: automated acknowledgement',
  },
  not_interested: {
    category: 'not_interested',
    confidence: 0.95,
    reasoning: 'Fixture: recipient declined',
  },
  ambiguous: {
    category: 'ambiguous',
    confidence: 0.2,
    reasoning: 'Fixture: reply is too vague to act on',
  },
  opt_out: {
    category: 'opt_out',
    confidence: 0.99,
    reasoning: 'Fixture: recipient asked to stop',
  },
  requesting_information: {
    category: 'requesting_information',
    confidence: 0.82,
    reasoning: 'Fixture: recipient asked for details',
  },
  requesting_call: {
    category: 'requesting_call',
    confidence: 0.85,
    reasoning: 'Fixture: recipient asked for a call',
  },
  follow_up_later: {
    category: 'follow_up_later',
    confidence: 0.84,
    reasoning: 'Fixture: recipient asked to be contacted later',
  },
  other: {
    category: 'other',
    confidence: 0.5,
    reasoning: 'Fixture: no configured category matched',
  },
} satisfies Record<string, FixtureClassification>;

const SCENARIO_INDEX: Record<string, FixtureClassification> = SCENARIOS;

const TEXT_RULES: ReadonlyArray<{ pattern: RegExp; fixture: FixtureClassification }> = [
  {
    pattern: /\b(stop|unsubscribe|opt[\s-]?out|remove me|do not (contact|message)|don't (contact|message))\b/i,
    fixture: SCENARIOS.opt_out,
  },
  {
    pattern: /\b(not interested|no thanks|no thank you|not for us)\b/i,
    fixture: SCENARIOS.not_interested,
  },
  {
    pattern:
      /\b(auto(matic)?[\s-]?reply|thank you for (your )?message|out of office|we will get back|this is an automated)\b/i,
    fixture: SCENARIOS.automated,
  },
  {
    pattern: /\b(call me|phone me|give me a call|let'?s talk|speak to you)\b/i,
    fixture: SCENARIOS.requesting_call,
  },
  {
    pattern: /\b(more (info|information|details)|send (me )?(details|info)|price|pricing|cost|how much)\b/i,
    fixture: SCENARIOS.requesting_information,
  },
  {
    pattern: /\b(later|next (week|month|year)|not now|follow up)\b/i,
    fixture: SCENARIOS.follow_up_later,
  },
  {
    pattern: /\b(yes|interested|send (me )?(a )?sample|sounds good|tell me more|go ahead)\b/i,
    fixture: SCENARIOS.interested,
  },
  {
    pattern: /\b(maybe|not sure|perhaps|hmm|i don'?t know)\b/i,
    fixture: SCENARIOS.ambiguous,
  },
];

export class SimulatedClassificationProvider implements ClassificationProvider {
  readonly meta: ProviderMeta = {
    name: 'simulated-classifier',
    mode: 'simulation',
    simulated: true,
  };

  constructor(
    private readonly overrides: Record<string, FixtureClassification> = {},
  ) {}

  async classify(input: ClassificationInput): Promise<ClassificationResult> {
    const fixture = this.pick(input);
    return {
      provider: this.meta.name,
      category: fixture.category,
      confidence: fixture.confidence,
      reasoning: fixture.reasoning,
      simulated: true,
    };
  }

  private pick(input: ClassificationInput): FixtureClassification {
    if (input.scenario) {
      const override = this.overrides[input.scenario] ?? SCENARIO_INDEX[input.scenario];
      if (override) return override;
    }

    for (const rule of TEXT_RULES) {
      if (rule.pattern.test(input.messageText)) return rule.fixture;
    }

    if (input.messageText.trim().length < 3) return SCENARIOS.ambiguous;
    return SCENARIOS.other;
  }
}

/** Exposed for tests that need to assert the fixture table itself. */
export const SIMULATED_CLASSIFICATION_SCENARIOS = SCENARIOS;
