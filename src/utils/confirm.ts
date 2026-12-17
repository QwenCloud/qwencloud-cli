/** Handle confirmation prompts on standalone and shared readline interfaces. */
import { createInterface, type Interface } from 'readline';
import type { Writable } from 'stream';
import { CliError } from './errors.js';

type PromptInterface = {
  question(query: string, callback: (answer: string) => void): void;
  output?: NodeJS.WritableStream;
};
let activePromptInterface: { rl: PromptInterface; onClose?: () => void } | null = null;

/** Notify the REPL when EOF closes its shared input during a confirmation. */
export function setActivePromptInterface(rl: PromptInterface, onClose?: () => void): void {
  activePromptInterface = { rl, onClose };
}
export function clearActivePromptInterface(): void {
  activePromptInterface = null;
}
export function canConfirmInteractively(): boolean {
  return activePromptInterface !== null || !!(process.stdin.isTTY && process.stdout.isTTY);
}

export async function confirmPrompt(
  message: string,
  options: { output?: Writable; signal?: AbortSignal } = {},
): Promise<boolean> {
  if (options.signal?.aborted)
    throw new CliError({ code: 'USER_INTERRUPT', message: 'Command interrupted.', exitCode: 130 });
  if (!canConfirmInteractively()) return false;
  const shared = activePromptInterface;
  const own = !shared;
  if (own) {
    process.stdin.ref();
    process.stdin.resume();
  }
  const rl: PromptInterface =
    shared?.rl ??
    createInterface({
      input: process.stdin,
      output: options.output ?? process.stdout,
      terminal: false,
    });
  const output = rl.output;
  if (options.output && !own) rl.output = options.output;
  return new Promise<boolean>((resolve, reject) => {
    let settled = false;
    const controller = new AbortController();
    const events = rl as Interface;
    const finish = (answer: boolean, error?: Error) => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener('abort', interrupt);
      events.removeListener?.('SIGINT', interrupt);
      events.removeListener?.('close', close);
      controller.abort();
      if (!own) rl.output = output;
      else {
        events.close();
        process.stdin.pause();
        process.stdin.unref();
      }
      if (error) reject(error);
      else resolve(answer);
    };
    const interrupt = () =>
      options.signal
        ? finish(
            false,
            new CliError({
              code: 'USER_INTERRUPT',
              message: 'Command interrupted.',
              exitCode: 130,
            }),
          )
        : finish(false);
    const close = () => {
      shared?.onClose?.();
      finish(false);
    };
    events.once?.('SIGINT', interrupt);
    events.once?.('close', close);
    options.signal?.addEventListener('abort', interrupt, { once: true });
    if (events.question.length >= 3) {
      // Readline cancellation releases the question so the next REPL line is a command.
      events.question(`${message} `, { signal: controller.signal }, (answer) =>
        finish(answer.trim().toLowerCase() === 'y'),
      );
    } else rl.question(`${message} `, (answer) => finish(answer.trim().toLowerCase() === 'y'));
  });
}
