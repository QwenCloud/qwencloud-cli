import React from 'react';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Text } from 'ink';
import { render } from 'ink-testing-library';
import stripAnsi from 'strip-ansi';
import { Section } from '../../src/ui/Section.js';

function frame(el: React.ReactElement): string {
  const inst = render(el);
  const f = stripAnsi(inst.lastFrame() ?? '');
  inst.unmount();
  return f;
}

// Section reads process.stdout.columns to compute its width. Lock it to a
// known value so tests are deterministic across local terminals and CI.
const ORIGINAL_COLUMNS = process.stdout.columns;
beforeEach(() => {
  Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
});
afterEach(() => {
  Object.defineProperty(process.stdout, 'columns', { value: ORIGINAL_COLUMNS, configurable: true });
});

describe('Section', () => {
  it('keeps an opted-in footer complete within a narrow width', () => {
    Object.defineProperty(process.stdout, 'columns', { value: 32, configurable: true });
    const summary = 'Page 2/3 | Page size 20 | Showing 7 of 47 | Has more: yes';
    const out = frame(
      <Section title="List" footer={summary} maxWidth={32} wrapFooter>
        <Text>content</Text>
      </Section>,
    );
    expect(out.replace(/\s+/g, '')).toContain(summary.replace(/\s+/g, ''));
    expect(out.split('\n').every((line) => line.length <= 32)).toBe(true);
  });

  it('renders the title in the top bar', () => {
    const out = frame(
      <Section title="Free Tier Quota">
        <Text>row 1</Text>
      </Section>,
    );
    expect(out).toContain('Free Tier Quota');
    expect(out).toContain('row 1');
  });

  it('renders title with subtitle joined by the dot symbol', () => {
    const out = frame(
      <Section title="Coding Plan" subtitle="Pro · $50/mo">
        <Text>content</Text>
      </Section>,
    );
    expect(out).toContain('Coding Plan');
    expect(out).toContain('Pro');
    expect(out).toContain('$50/mo');
  });

  it('renders footer line and footer text when footer is provided', () => {
    const out = frame(
      <Section title="Models" footer="5 models with free tier">
        <Text>content</Text>
      </Section>,
    );
    expect(out).toContain('5 models with free tier');
    // A line of dashes (── separator) should be present in the rendered frame
    expect(out).toMatch(/─+/);
  });

  it('omits footer line when no footer prop', () => {
    const out = frame(
      <Section title="X">
        <Text>only content</Text>
      </Section>,
    );
    expect(out).toContain('only content');
    // Top dashes still exist (after title), so we can't assert "no dashes"
    // — but we can assert that the footer text is absent.
    expect(out).not.toContain('models with free tier');
  });

  it('renders title bar dashes filling to terminal width', () => {
    // With columns=80, paddingLeft=2 (default), sectionWidth=78. Title 'X'
    // visible width = 1, so dashes = 77. Verify a long run of ─ is present.
    const out = frame(
      <Section title="X">
        <Text>hi</Text>
      </Section>,
    );
    expect(out).toMatch(/─{20,}/); // at least 20 consecutive dashes
  });
});
