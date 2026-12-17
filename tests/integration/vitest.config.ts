/** Select the completion tests that require Bash and Zsh. */
import { defineConfig } from 'vitest/config';
import baseConfig from '../../vitest.config.js';

export default defineConfig({
  ...baseConfig,
  test: {
    ...baseConfig.test,
    include: ['tests/integration/completion.shell.spec.ts'],
  },
});
