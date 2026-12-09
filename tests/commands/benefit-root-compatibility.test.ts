import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProgram } from '../../src/cli.js';

describe('benefit parser compatibility with existing command positions', () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => vi.stubGlobal('fetch', fetchMock));
  afterEach(() => vi.unstubAllGlobals());

  it.each<{ args: string[]; leaf: string; option: string; expected: unknown }>([
    {
      args: ['models', 'info', 'qwen-plus', '--quiet'],
      leaf: 'info',
      option: 'quiet',
      expected: true,
    },
    {
      args: ['models', '--format', 'json', 'info', 'qwen-plus'],
      leaf: 'info',
      option: 'format',
      expected: 'json',
    },
    { args: ['usage', 'summary', '--quiet'], leaf: 'summary', option: 'quiet', expected: true },
  ])('preserves the existing argument position $args', async ({ args, leaf, option, expected }) => {
    const sentinel = new Error('Stop before any business action');
    let captured: { leaf: string; options: Record<string, unknown> } | undefined;
    const program = createProgram();
    program.exitOverride().configureOutput({ writeOut: () => {}, writeErr: () => {} });
    program.hook('preAction', (_command, actionCommand) => {
      captured = { leaf: actionCommand.name(), options: actionCommand.optsWithGlobals() };
      throw sentinel;
    });
    await expect(program.parseAsync(['node', 'qwencloud', ...args])).rejects.toBe(sentinel);
    expect(captured?.leaf).toBe(leaf);
    expect(captured?.options[option]).toBe(expected);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
