import { describe, expect, it, vi } from 'vitest';
import {
  beginCommandInterrupt,
  interruptActiveCommand,
  registerCommandInterrupt,
} from '../../src/utils/command-interrupt.js';
import { CliError } from '../../src/utils/errors.js';

describe('command interrupt registration', () => {
  it('restores an existing handler after a scoped command finishes', () => {
    const handler = vi.fn();
    const unregister = registerCommandInterrupt(handler);
    const command = beginCommandInterrupt();
    try {
      expect(interruptActiveCommand()).toBe(true);
      expect(command.signal.aborted).toBe(true);
      expect(command.signal.reason).toBeInstanceOf(CliError);
      expect(command.signal.reason).toMatchObject({ code: 'USER_INTERRUPT', exitCode: 130 });
      expect(handler).not.toHaveBeenCalled();

      command.dispose();
      expect(interruptActiveCommand()).toBe(true);
      expect(handler).toHaveBeenCalledOnce();
    } finally {
      command.dispose();
      unregister();
    }
    expect(interruptActiveCommand()).toBe(false);
  });

  it('restores the scoped command after a nested handler is removed', () => {
    const command = beginCommandInterrupt();
    const handler = vi.fn();
    const unregister = registerCommandInterrupt(handler);
    try {
      expect(interruptActiveCommand()).toBe(true);
      expect(handler).toHaveBeenCalledOnce();
      expect(command.signal.aborted).toBe(false);

      unregister();
      expect(interruptActiveCommand()).toBe(true);
      expect(command.signal.aborted).toBe(true);
      expect(handler).toHaveBeenCalledOnce();
    } finally {
      unregister();
      command.dispose();
    }
    expect(interruptActiveCommand()).toBe(false);
  });
});
