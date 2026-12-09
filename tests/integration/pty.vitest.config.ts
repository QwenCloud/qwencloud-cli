/** Select the Benefit tests that use a real pseudo-terminal. */
import { defineConfig } from 'vitest/config';
import baseConfig from '../../vitest.config.js';

export default defineConfig({
  ...baseConfig,
  test: {
    ...baseConfig.test,
    include: ['tests/integration/benefit-pty.spec.ts'],
  },
});
