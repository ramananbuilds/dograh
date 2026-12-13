import { describe, expect, it } from 'vitest';

import { findTemplate,VERTICAL_TEMPLATES } from './verticalTemplates';

describe('vertical templates', () => {
  it('ships at least one template per onboarding use case', () => {
    const ids = VERTICAL_TEMPLATES.map((template) => template.id);
    expect(ids).toContain('receptionist');
    expect(ids).toContain('appointment-setter');
    expect(ids).toContain('support');
  });

  it('gives every template a greeting and a prompt', () => {
    for (const template of VERTICAL_TEMPLATES) {
      expect(template.greeting.length).toBeGreaterThan(10);
      expect(template.prompt.length).toBeGreaterThan(40);
      expect(template.pitch.length).toBeGreaterThan(10);
    }
  });

  it('has unique ids', () => {
    const ids = VERTICAL_TEMPLATES.map((template) => template.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('only suggests tiers the pricing model defines', () => {
    for (const template of VERTICAL_TEMPLATES) {
      const tier = template.suggestedVoice.tier;
      if (tier) {
        expect(['economy', 'standard', 'premium']).toContain(tier);
      }
    }
  });

  it('finds a template by id and returns undefined otherwise', () => {
    expect(findTemplate('receptionist')?.name).toBe('Receptionist');
    expect(findTemplate('nope')).toBeUndefined();
  });

  it('never names a provider', () => {
    // A template is client-facing; it must not disclose who the platform buys
    // voices from.
    const text = JSON.stringify(VERTICAL_TEMPLATES).toLowerCase();
    for (const provider of ['elevenlabs', 'deepgram', 'cartesia', 'sarvam', 'openai']) {
      expect(text).not.toContain(provider);
    }
  });
});
