import { PassThrough, Writable } from 'node:stream';
import { getEventListeners } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  canConfirmInteractively,
  clearActiveBenefitPromptInterface,
  confirmPrompt,
  setActiveBenefitPromptInterface,
} from '../../src/commands/benefit/confirm.js';

type AnswerCallback = (answer: string) => void;
const native = vi.hoisted(() => ({
  createInterface: vi.fn(),
  question: vi.fn((_query: string, _options: unknown, _callback?: (answer: string) => void) => {}),
  close: vi.fn(),
}));
vi.mock('node:readline', () => ({ createInterface: native.createInterface }));

const inputDescriptor = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
const outputDescriptor = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');

function tty(input: boolean, output: boolean) {
  Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: input });
  Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: output });
}

function restoreTTY() {
  if (inputDescriptor) Object.defineProperty(process.stdin, 'isTTY', inputDescriptor);
  else Reflect.deleteProperty(process.stdin, 'isTTY');
  if (outputDescriptor) Object.defineProperty(process.stdout, 'isTTY', outputDescriptor);
  else Reflect.deleteProperty(process.stdout, 'isTTY');
}

function output() {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      chunks.push(chunk.toString());
      callback();
    },
  });
  return { stream, chunks };
}

describe('benefit confirmation boundaries', () => {
  beforeEach(() => {
    clearActiveBenefitPromptInterface();
    tty(false, false);
    native.createInterface.mockReturnValue({ question: native.question, close: native.close });
  });
  afterEach(() => {
    clearActiveBenefitPromptInterface();
    restoreTTY();
  });

  it('requires either the active REPL or both terminal streams', () => {
    expect(canConfirmInteractively()).toBe(false);
    tty(true, false);
    expect(canConfirmInteractively()).toBe(false);
    tty(true, true);
    expect(canConfirmInteractively()).toBe(true);
    tty(false, false);
    setActiveBenefitPromptInterface({ question: (_query, callback) => callback('n') });
    expect(canConfirmInteractively()).toBe(true);
  });

  it.each(['n', 'yes', ''])(
    'treats %s as cancellation through a two-argument active prompt',
    async (answer) => {
      const question = vi.fn((_query: string, callback: AnswerCallback) => callback(answer));
      setActiveBenefitPromptInterface({ question });
      expect(await confirmPrompt('Continue?')).toBe(false);
      expect(question.mock.calls[0]).toHaveLength(2);
      expect(native.createInterface).not.toHaveBeenCalled();
    },
  );

  it('uses the requested output stream and preserves active prompt reuse', async () => {
    const captured = output();
    const original = output();
    const active = {
      output: original.stream as NodeJS.WritableStream,
      question: vi.fn((query: string, callback: AnswerCallback) => {
        active.output.write(query);
        callback('y');
      }),
    };
    setActiveBenefitPromptInterface(active);
    expect(await confirmPrompt('Apply selected models?', { output: captured.stream })).toBe(true);
    expect(captured.chunks.join('')).toContain('Apply selected models?');
    expect(await confirmPrompt('Continue?')).toBe(true);
    expect(original.chunks.join('')).toBe('Continue? ');
    expect(active.question).toHaveBeenCalledTimes(2);
    expect(native.close).not.toHaveBeenCalled();
  });

  it('supports a standalone two-argument question', async () => {
    tty(true, true);
    const question = vi.fn((_query: string, callback: AnswerCallback) => callback('y'));
    native.createInterface.mockReturnValue({ question, close: native.close });
    expect(await confirmPrompt('Continue?')).toBe(true);
    expect(question.mock.calls[0]).toHaveLength(2);
    expect(native.close).toHaveBeenCalledTimes(1);
  });

  it('uses the native signal-aware question signature and cleans its resources after answering', async () => {
    tty(true, true);
    const controller = new AbortController();
    const captured = output();
    native.question.mockImplementation(
      (_query: string, _options: unknown, callback?: AnswerCallback) => {
        if (!callback) throw new Error('Expected three-argument question');
        callback('y');
      },
    );
    expect(
      await confirmPrompt('Continue?', { output: captured.stream, signal: controller.signal }),
    ).toBe(true);
    expect(native.createInterface).toHaveBeenCalledWith(
      expect.objectContaining({ output: captured.stream }),
    );
    expect(native.question.mock.calls[0]).toHaveLength(3);
    expect(native.question.mock.calls[0]?.[1]).toEqual({ signal: expect.any(AbortSignal) });
    expect(native.close).toHaveBeenCalledTimes(1);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });

  it('rejects with exit 130 on readline Ctrl+C and delivers the next line to the REPL', async () => {
    const { createInterface } =
      await vi.importActual<typeof import('node:readline')>('node:readline');
    const input = new PassThrough();
    const { stream, chunks } = output();
    const rl = createInterface({ input, output: stream, terminal: true });
    const onLine = vi.fn();
    rl.on('line', onLine);
    setActiveBenefitPromptInterface(rl);
    try {
      const signal = new AbortController().signal;
      const pending = confirmPrompt('Apply selected models? [y/N]', { signal });
      expect(chunks.join('')).toContain('Apply selected models? [y/N]');
      input.write('\u0003');
      await expect(pending).rejects.toMatchObject({ code: 'USER_INTERRUPT', exitCode: 130 });
      input.write('help\r');
      expect(onLine.mock.calls).toEqual([['help']]);
    } finally {
      rl.close();
      input.destroy();
      stream.destroy();
    }
  });

  it('returns false on real readline EOF', async () => {
    const { createInterface } =
      await vi.importActual<typeof import('node:readline')>('node:readline');
    const input = new PassThrough();
    const { stream } = output();
    const rl = createInterface({ input, output: stream });
    setActiveBenefitPromptInterface(rl);
    try {
      const signal = new AbortController().signal;
      const pending = confirmPrompt('Apply selected models? [y/N]', { signal });
      input.end();
      await expect(pending).resolves.toBe(false);
      expect(getEventListeners(signal, 'abort')).toHaveLength(0);
    } finally {
      rl.close();
      input.destroy();
      stream.destroy();
    }
  });

  it('rejects an interrupted active prompt with exit 130 and removes its listener', async () => {
    const controller = new AbortController();
    const question = vi.fn((_query: string, _callback: AnswerCallback) => {});
    setActiveBenefitPromptInterface({ question });
    const pending = confirmPrompt('Continue?', { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ exitCode: 130 });
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    expect(native.close).not.toHaveBeenCalled();
  });
});
