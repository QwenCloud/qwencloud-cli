import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render } from 'ink-testing-library';
import stripAnsi from 'strip-ansi';
import { ModelInfoInk } from '../../src/ui/ModelInfo.js';
import type { ModelDetailViewModel } from '../../src/view-models/models/index.js';

function frame(el: React.ReactElement): string {
  const inst = render(el);
  const f = stripAnsi(inst.lastFrame() ?? '');
  inst.unmount();
  return f;
}

// ── Test fixtures: minimal ModelDetailViewModel for each pricingType ──
//
// We build VMs directly (rather than running buildModelDetailViewModel) so each
// test isolates a single rendering branch. This keeps failures pointing at the
// presentation layer instead of the upstream view-model.

function baseMetadata() {
  return {
    version: 'MAJOR',
    openSource: 'No',
    updated: '2026-04-01',
  };
}

const ORIGINAL_COLUMNS = process.stdout.columns;
beforeEach(() => {
  // Pin terminal width so column math is deterministic.
  Object.defineProperty(process.stdout, 'columns', { value: 100, configurable: true });
});
afterEach(() => {
  Object.defineProperty(process.stdout, 'columns', { value: ORIGINAL_COLUMNS, configurable: true });
});

describe('ModelInfoInk', () => {
  it('renders LLM model: header, metadata, modality, pricing table headers', () => {
    const builtInTools = [
      { name: 'web_search', price: '$10.00 / 1K calls', api: 'Responses API' },
      { name: 'web_search', price: '$10.00 / 1K calls', api: 'Chat API' },
      { name: 'web_search', price: '$5.00 / 1K calls', api: 'Responses API' },
      // Distinct raw units can format to the same display row.
      { name: 'web_search', price: '$10.00 / 1K calls', api: 'Responses API' },
    ];
    const vm: ModelDetailViewModel = {
      id: 'qwen3.6-plus',
      description: 'A flagship LLM.',
      tags: 'Reasoning · Vision',
      modalityInput: 'Text · Img',
      modalityOutput: 'Text',
      features: 'Cache · Tools',
      pricingType: 'llm',
      pricingLines: [
        { cells: { label: '0-128k', input: '$0.50/1M', output: '$3.00/1M' } },
        { cells: { label: '128k-1M', input: '$2.00/1M', output: '$6.00/1M' } },
      ],
      builtInTools,
      context: { window: '1M tok', maxInput: '991.8K tok', maxOutput: '65.5K tok' },
      rateLimits: 'RPM   15K          TPM   5M',
      metadata: baseMetadata(),
    };

    const consoleError = vi.spyOn(console, 'error');
    const out = frame(<ModelInfoInk vm={vm} />);
    const errors = consoleError.mock.calls.map(([message]) => String(message));
    consoleError.mockRestore();

    // Card title (model id)
    expect(out).toContain('qwen3.6-plus');
    // Sections
    expect(out).toContain('Metadata');
    expect(out).toContain('Description');
    expect(out).toContain('Tags');
    expect(out).toContain('Modality');
    expect(out).toContain('Pricing');
    expect(out).toContain('Context');
    expect(out).toContain('Rate Limits');
    // LLM pricing table headers
    expect(out).toContain('Tier');
    expect(out).toContain('Input');
    expect(out).toContain('Output');
    // Built-in tools subsection
    expect(out).toContain('Built-in Tools');
    const toolRows = out.split('\n').filter((line) => line.includes('web_search'));
    expect(toolRows).toHaveLength(builtInTools.length);
    for (const [index, tool] of builtInTools.entries()) {
      expect(toolRows[index]).toContain(tool.api);
      expect(toolRows[index]).toContain(tool.price);
    }
    expect(errors.join('\n')).not.toMatch(/same key|unique "key"/);
    // Description text
    expect(out).toContain('A flagship LLM.');
  });

  it('renders LLM model with cache pricing columns', () => {
    const vm: ModelDetailViewModel = {
      id: 'qwen3.5-plus',
      description: '.',
      tags: '—', // hidden when '—'
      modalityInput: 'Text',
      modalityOutput: 'Text',
      features: '—',
      pricingType: 'llm',
      pricingLines: [
        {
          cells: {
            label: '0-128k',
            input: '$0.50/1M',
            output: '$3.00/1M',
            cacheCreation: '$0.625/1M',
            cacheRead: '$0.05/1M',
          },
        },
      ],
      builtInTools: [],
      context: { window: '128K tok', maxInput: '120K tok', maxOutput: '8K tok' },
      rateLimits: 'RPM   15K',
      metadata: baseMetadata(),
    };

    const out = frame(<ModelInfoInk vm={vm} />);
    // Cache columns appear when any tier has cache_creation
    expect(out).toContain('Cache Write');
    expect(out).toContain('Cache Read');
    // Tags section omitted when tags === '—'
    expect(out).not.toMatch(/^\s*Tags\s*$/m);
  });

  it('renders all-free LLM as "Free (Early Access)"', () => {
    const vm: ModelDetailViewModel = {
      id: 'free-llm',
      description: 'free',
      tags: '—',
      modalityInput: 'Text',
      modalityOutput: 'Text',
      features: '—',
      pricingType: 'llm',
      pricingLines: [{ cells: { label: 'all', input: '$0.00/1M', output: '$0.00/1M' } }],
      builtInTools: [],
      rateLimits: 'RPM   100',
      metadata: baseMetadata(),
      freeTier: { mode: 'only' },
    };
    const out = frame(<ModelInfoInk vm={vm} />);
    expect(out).toContain('Free');
    expect(out).toContain('FreeTier Only');
  });

  it('renders image model with single price line', () => {
    const vm: ModelDetailViewModel = {
      id: 'wan2.6-t2i',
      description: 'image gen',
      tags: '—',
      modalityInput: 'Text',
      modalityOutput: 'Img',
      features: '—',
      pricingType: 'image',
      pricingLines: [{ cells: { label: 'Image Generation', price: '$0.03 / image' } }],
      builtInTools: [],
      rateLimits: 'RPM   60',
      metadata: baseMetadata(),
    };
    const out = frame(<ModelInfoInk vm={vm} />);
    expect(out).toContain('Image Generation');
    expect(out).toContain('$0.03 / image');
    // No Context section for non-LLM
    expect(out).not.toContain('Context');
  });

  it('renders video model with per-resolution pricing table', () => {
    const vm: ModelDetailViewModel = {
      id: 'wan2.7-r2v',
      description: 'video gen',
      tags: '—',
      modalityInput: 'Text · Img',
      modalityOutput: 'Video',
      features: '—',
      pricingType: 'video',
      pricingLines: [
        { cells: { resolution: '480p', price: '$0.10 / second' } },
        { cells: { resolution: '720p', price: '$0.25 / second' } },
        { cells: { resolution: '1080p', price: '$0.50 / second' } },
      ],
      builtInTools: [],
      rateLimits: 'RPM   30',
      metadata: baseMetadata(),
    };
    const out = frame(<ModelInfoInk vm={vm} />);
    expect(out).toContain('Resolution');
    expect(out).toContain('480p');
    expect(out).toContain('1080p');
    expect(out).toContain('$0.50 / second');
  });

  it('renders TTS model with single price line', () => {
    const vm: ModelDetailViewModel = {
      id: 'cosyvoice-v1',
      description: 'tts',
      tags: '—',
      modalityInput: 'Text',
      modalityOutput: 'Audio',
      features: '—',
      pricingType: 'tts',
      pricingLines: [{ cells: { label: 'TTS', price: '$0.70 / 10,000 characters' } }],
      builtInTools: [],
      rateLimits: 'RPM   60',
      metadata: baseMetadata(),
    };
    const out = frame(<ModelInfoInk vm={vm} />);
    expect(out).toContain('TTS');
    expect(out).toContain('$0.70 / 10,000 characters');
  });

  it('renders ASR model with single price line', () => {
    const vm: ModelDetailViewModel = {
      id: 'paraformer-v2',
      description: 'asr',
      tags: '—',
      modalityInput: 'Audio',
      modalityOutput: 'Text',
      features: '—',
      pricingType: 'asr',
      pricingLines: [{ cells: { label: 'ASR', price: '$0.00012 / second' } }],
      builtInTools: [],
      rateLimits: 'RPM   30',
      metadata: baseMetadata(),
    };
    const out = frame(<ModelInfoInk vm={vm} />);
    expect(out).toContain('ASR');
    expect(out).toContain('$0.00012 / second');
  });

  describe('Free Tier rendering', () => {
    const baseVm: ModelDetailViewModel = {
      id: 'qwen-test',
      description: 'x',
      tags: '—',
      modalityInput: 'Text',
      modalityOutput: 'Text',
      features: '—',
      pricingType: 'image', // simplest pricing branch
      pricingLines: [{ cells: { label: 'Image', price: '$0.03 / image' } }],
      builtInTools: [],
      rateLimits: 'RPM   60',
      metadata: baseMetadata(),
    };

    it('renders "only" free tier with Free + Early Access label', () => {
      const vm: ModelDetailViewModel = { ...baseVm, freeTier: { mode: 'only' } };
      const out = frame(<ModelInfoInk vm={vm} />);
      expect(out).toContain('Free Tier');
      expect(out).toContain('Free');
      expect(out).toContain('FreeTier Only');
    });

    it('renders "standard" free tier with quota: total, remaining bar, reset date', () => {
      const vm: ModelDetailViewModel = {
        ...baseVm,
        freeTier: {
          mode: 'standard',
          total: '1M tok',
          remaining: '850K tok',
          remainingPct: 85,
          resetDate: '2026-05-01',
        },
      };
      const out = frame(<ModelInfoInk vm={vm} />);
      expect(out).toContain('Free Tier');
      expect(out).toContain('Total');
      expect(out).toContain('1M tok');
      expect(out).toContain('Remaining');
      expect(out).toContain('850K tok');
      expect(out).toContain('85%');
      expect(out).toContain('Resets');
      expect(out).toContain('2026-05-01');
    });

    it('renders "standard" free tier without quota → unavailable message', () => {
      const vm: ModelDetailViewModel = { ...baseVm, freeTier: { mode: 'standard' } };
      const out = frame(<ModelInfoInk vm={vm} />);
      expect(out).toContain('Quota data unavailable');
    });

    it('shows status label (e.g. "(expired)") in place of percentage when set', () => {
      const vm: ModelDetailViewModel = {
        ...baseVm,
        freeTier: {
          mode: 'standard',
          total: '1M tok',
          remaining: '0 tok',
          remainingPct: 0,
          statusLabel: '(expired)',
        },
      };
      const out = frame(<ModelInfoInk vm={vm} />);
      expect(out).toContain('(expired)');
    });
  });

  it('renders optional metadata fields (category, snapshot) when present', () => {
    const vm: ModelDetailViewModel = {
      id: 'qwen-flagship',
      description: 'x',
      tags: '—',
      modalityInput: 'Text',
      modalityOutput: 'Text',
      features: '—',
      pricingType: 'image',
      pricingLines: [{ cells: { label: 'Image', price: '$0.03 / image' } }],
      builtInTools: [],
      rateLimits: 'RPM   60',
      metadata: {
        category: 'Flagship',
        version: 'MAJOR',
        snapshot: 'v3.6.0',
        openSource: 'Yes',
        updated: '2026-04-01',
      },
    };
    const out = frame(<ModelInfoInk vm={vm} />);
    expect(out).toContain('Category');
    expect(out).toContain('Flagship');
    expect(out).toContain('Snapshot');
    expect(out).toContain('v3.6.0');
    expect(out).toContain('Open Source');
    expect(out).toContain('Yes');
  });
});
