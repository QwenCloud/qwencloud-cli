import { formatCmd } from './runtime-mode.js';

export function benefitNote(): string {
  return `For current model free quotas and free quota only settings, use ${formatCmd('benefit free-tier')}.`;
}
