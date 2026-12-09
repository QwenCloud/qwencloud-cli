/** Capture the script emitted by the completion command without starting a Shell. */
import { expect, vi } from 'vitest';
import { registerCompletionCommand } from '../../src/commands/completion.js';
import { runCommand } from './run-command.js';

export async function generateCompletionScript(shell: string): Promise<string> {
  const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  try {
    const result = await runCommand(registerCompletionCommand, [
      'completion',
      'generate',
      '--shell',
      shell,
    ]);
    expect(result.exitCode).toBeUndefined();
    return write.mock.calls.map(([chunk]) => String(chunk)).join('');
  } finally {
    write.mockRestore();
  }
}
