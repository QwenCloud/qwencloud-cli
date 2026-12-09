import { createInterface, type Interface } from 'node:readline';
import type { Writable } from 'node:stream';
import { CliError } from '../../utils/errors.js';

type PromptInterface = {
  question(query: string, callback: (answer: string) => void): void;
  output?: NodeJS.WritableStream;
};

let activePrompt: { readline: PromptInterface; onClose?: () => void } | null = null;

export function setActiveBenefitPromptInterface(rl: PromptInterface, onClose?: () => void): void {
  activePrompt = { readline: rl, onClose };
}

export function clearActiveBenefitPromptInterface(): void {
  activePrompt = null;
}

export function canConfirmInteractively(): boolean {
  return activePrompt !== null || !!(process.stdin.isTTY && process.stdout.isTTY);
}

function interruptError(): CliError {
  return new CliError({ code: 'USER_INTERRUPT', message: 'Command interrupted.', exitCode: 130 });
}

export async function confirmPrompt(
  message: string,
  options: { output?: Writable; signal?: AbortSignal } = {},
): Promise<boolean> {
  if (options.signal?.aborted) throw interruptError();
  if (!canConfirmInteractively()) return false;

  const active = activePrompt;
  const own = active === null;
  if (own) {
    process.stdin.ref();
    process.stdin.resume();
  }
  const rl: PromptInterface =
    active?.readline ??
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
    const interrupt = () => finish(false, interruptError());
    const close = () => {
      active?.onClose?.();
      finish(false);
    };
    const answer = (value: string) => finish(value.trim().toLowerCase() === 'y');

    events.once?.('SIGINT', interrupt);
    events.once?.('close', close);
    options.signal?.addEventListener('abort', interrupt, { once: true });
    if (events.question.length >= 3) {
      // Cancel the native question so the next REPL line reaches the command handler.
      events.question(`${message} `, { signal: controller.signal }, answer);
    } else rl.question(`${message} `, answer);
  });
}
