import chalk from 'chalk';
import { theme, colors } from './theme.js';
import { truncateByDisplayWidth, visibleWidth } from './textWrap.js';

// Braille dot frames — smooth 10-frame cycle (sourced from theme)
const FRAMES = theme.symbols.spinnerFrames;
const INTERVAL_MS = 80;

// Brand purple spinner, matching CLI theme
const spin = chalk.hex(colors.brand);

/**
 * Run `fn` while showing an animated spinner on stdout.
 * Automatically skips animation in non-TTY or JSON contexts.
 *
 * @param label  Text shown next to the spinner, e.g. "Fetching models"
 * @param fn     Async work to perform
 * @param format Optional resolved format — pass 'json' to suppress output
 */
export async function withSpinner<T>(
  label: string,
  fn: () => Promise<T>,
  format?: string,
): Promise<T> {
  const silent = format === 'json' || format === 'text' || !process.stdout.isTTY;

  if (silent) return fn();

  let frame = 0;
  let lastFrameWidth = 0;
  const clearSequence = (columns = process.stdout.columns ?? 80): string =>
    lastFrameWidth > columns ? '\r\x1b[J' : '\r\x1b[K';
  const drawFrame = () => {
    const columns = process.stdout.columns ?? 80;
    const labelWidth = columns - 6;
    const symbol = spin(FRAMES[frame]);
    const content =
      labelWidth > 0 ? `  ${symbol}  ${truncateByDisplayWidth(label + '…', labelWidth)}` : symbol;
    process.stdout.write(`${clearSequence(columns)}${content}\r`);
    lastFrameWidth = visibleWidth(content);
  };

  // Draw first frame immediately so there's no blank gap
  drawFrame();

  const timer = setInterval(() => {
    frame = (frame + 1) % FRAMES.length;
    drawFrame();
  }, INTERVAL_MS);

  try {
    const result = await fn();
    return result;
  } finally {
    clearInterval(timer);
    // Erase the spinner line completely
    process.stdout.write(clearSequence());
  }
}
