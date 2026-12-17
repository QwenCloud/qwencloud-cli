import { registerPluginManagementCommands } from './commands/plugin/index.js';
import {
  registerDefaultPluginCommands,
  registerPluginCommands,
  loadInstalledPlugins,
} from './plugins/loader.js';
import { getPluginsDir, getPluginsManifestPath } from './config/paths.js';
import { Command } from 'commander';
import { VERSION } from './version.js';
import { registerModelsCommands as registerModelsCommandsImpl } from './commands/models/index.js';
import { registerChatCommands } from './commands/chat/index.js';
import { registerImageCommands } from './commands/image/index.js';
import { registerVideoCommands } from './commands/video/index.js';
import { registerAudioCommands } from './commands/audio/index.js';
import { registerTaskCommands } from './commands/task/index.js';
import { registerConfigCommands } from './commands/config/index.js';
import { registerDoctorCommand } from './commands/doctor.js';
import { registerCompletionCommand } from './commands/completion.js';
import { registerVersionCommand, registerUpdateCommand } from './commands/version.js';
import { formatCmd } from './utils/runtime-mode.js';
import { registerUsageCommands } from './commands/usage/index.js';
import { formatUsageHelp } from './commands/usage/help.js';
import { registerBenefitCommands } from './commands/benefit/index.js';
import { registerAuthCommands } from './commands/auth/index.js';
import { registerDocsCommands } from './commands/docs/index.js';
import { registerWorkspaceCommands } from './commands/workspace/index.js';
import { registerBillingCommands } from './commands/billing/index.js';
import { registerSubscriptionCommands } from './commands/subscription/index.js';
import { registerSupportCommands } from './commands/support/index.js';
import {
  setCommandHelpMetadata,
  setCommandHidden,
  setLongDescription,
  addExamples,
} from './utils/commander-helpers.js';
import { formatHelp } from './output/help-formatter.js';
import { isHelpRequest } from './utils/cli-help.js';
import { createClient, type ClientFactory } from './api/client.js';
import { EXIT_CODES } from './utils/exit-codes.js';

// ---------------------------------------------------------------------------
// Apply custom help to every command recursively
// ---------------------------------------------------------------------------

function applyCustomHelp(cmd: Command, force = false): void {
  cmd.configureHelp({
    formatHelp: () =>
      cmd.name() === 'usage' ||
      (cmd.parent?.name() === 'usage' &&
        ['summary', 'payg', 'breakdown', 'logs', 'free-tier'].includes(cmd.name()))
        ? formatUsageHelp(cmd)
        : formatHelp(cmd),
  });
  cmd.helpOption('-h, --help', 'Show this help');
  for (const sub of cmd.commands) {
    applyCustomHelp(sub, force);
  }
}

// Apply .exitOverride() and silence Commander's default writeErr on every
// subcommand so a missing `<id>` arg under `models info`, an unknown subcommand
// under `usage`, etc. all surface through bin/qwencloud.ts as structured JSON
// when --format json is in effect.
export function applyExitOverride(cmd: Command): void {
  const tokenPlanOptions =
    cmd.parent?.name() === 'tokenplan' &&
    cmd.parent.parent?.name() === 'subscription' &&
    (cmd.name() === 'list' || cmd.name() === 'status')
      ? cmd.options.filter(
          (option) => option.long === '--edition' || option.long === '--billing-cycle',
        )
      : [];
  const parentPath = [cmd.parent?.parent?.name(), cmd.parent?.name(), cmd.name()].join(' ');
  const newFlags =
    cmd.parent?.name() === 'billing' &&
    ['overview', 'total-due', 'payg-breakdown'].includes(cmd.name())
      ? cmd.options
      : parentPath === 'subscription tokenplan seats'
        ? cmd.options.filter((option) =>
            ['--seat-type', '--assignment', '--member-id'].includes(option.long ?? ''),
          )
        : parentPath === 'tokenplan addons list'
          ? cmd.options
          : cmd.parent?.name() === 'subscription' && cmd.name() === 'orders'
            ? cmd.options.filter((option) =>
                ['--order-id', '--payment-status'].includes(option.long ?? ''),
              )
            : [];
  const strictOptions = [...tokenPlanOptions, ...newFlags];
  if (strictOptions.length > 0) {
    cmd.exitOverride((error) => {
      // Commander identifies a missing option only through its flags in the message.
      if (
        error.code === 'commander.optionMissingArgument' &&
        strictOptions.some((option) => error.message.includes(`'${option.flags}'`))
      ) {
        error.exitCode = EXIT_CODES.INVALID_ARGUMENT;
      }
      throw error;
    });
  } else {
    cmd.exitOverride();
  }
  cmd.configureOutput({ writeErr: () => {} });
  for (const sub of cmd.commands) {
    applyExitOverride(sub);
  }
}

// Commander assigns the token after a value-taking option as that option's
// value, so `<cmd> --opt --help` swallows the help flag instead of triggering
// help. Reaching preAction with a -h/--help token still in the raw args means
// it was swallowed (a standalone help flag fires during parsing and never gets
// here), so render the action command's help instead. Scanning the raw args
// rather than parsed options also catches options whose argParser would have
// turned the swallowed flag into NaN/other values.
function applyHelpFlagGuard(program: Command): void {
  program.hook('preAction', (_thisCommand, actionCommand) => {
    const rawArgs = (program as unknown as { rawArgs?: string[] }).rawArgs ?? [];
    if (isHelpRequest(...rawArgs)) {
      actionCommand.outputHelp();
      throw Object.assign(new Error('(outputHelp)'), {
        code: 'commander.helpDisplayed',
        exitCode: 0,
      });
    }
  });
}

function setTopLevelHelpMetadata(
  program: Command,
  commandName: string,
  group: string,
  order: number,
): void {
  const command = program.commands.find((c) => c.name() === commandName);
  if (command) setCommandHelpMetadata(command, group, order);
}

function applyTopLevelHelpMetadata(program: Command): void {
  setTopLevelHelpMetadata(program, 'chat', 'Core', 90);
  setTopLevelHelpMetadata(program, 'image', 'Core', 95);
  setTopLevelHelpMetadata(program, 'video', 'Core', 96);
  setTopLevelHelpMetadata(program, 'audio', 'Core', 97);
  setTopLevelHelpMetadata(program, 'models', 'Core', 100);
  setTopLevelHelpMetadata(program, 'task', 'Core', 110);
  setTopLevelHelpMetadata(program, 'docs', 'Core', 120);

  setTopLevelHelpMetadata(program, 'auth', 'Account & access', 200);
  setTopLevelHelpMetadata(program, 'workspace', 'Account & access', 210);
  setTopLevelHelpMetadata(program, 'benefit', 'Account & access', 220);

  setTopLevelHelpMetadata(program, 'usage', 'Usage & billing', 300);
  setTopLevelHelpMetadata(program, 'billing', 'Usage & billing', 310);
  setTopLevelHelpMetadata(program, 'subscription', 'Usage & billing', 320);

  setTopLevelHelpMetadata(program, 'doctor', 'Operations', 400);
  setTopLevelHelpMetadata(program, 'config', 'Operations', 410);
  setTopLevelHelpMetadata(program, 'completion', 'Operations', 420);
  setTopLevelHelpMetadata(program, 'version', 'Operations', 430);

  setTopLevelHelpMetadata(program, 'support', 'Support', 500);
  setTopLevelHelpMetadata(program, 'update', 'Support', 510);
}

// ---------------------------------------------------------------------------
// Command registration
// ---------------------------------------------------------------------------

function registerModelsCommands(program: Command, getClient: ClientFactory): void {
  // Delegate to real implementation
  registerModelsCommandsImpl(program, getClient);

  // Apply descriptions and examples to the registered commands
  const models = program.commands.find((c) => c.name() === 'models')!;
  setLongDescription(models, 'Browse, search, and inspect available models on QwenCloud.');

  const list = models.commands.find((c) => c.name() === 'list')!;
  setLongDescription(list, 'List available models with pricing, modality, and free tier info.');
  addExamples(list, [
    formatCmd('models list'),
    formatCmd('models list --input image --output text'),
    formatCmd('models list --all --format json'),
  ]);

  const info = models.commands.find((c) => c.name() === 'info')!;
  addExamples(info, [
    formatCmd('models info qwen3.6-plus'),
    formatCmd('models info qwen3.6-plus --format json'),
  ]);

  const search = models.commands.find((c) => c.name() === 'search')!;
  addExamples(search, [
    formatCmd('models search "function calling"'),
    formatCmd('models search image --format json'),
  ]);
}

// Config commands are now in src/commands/config/index.ts

// Doctor command is now in src/commands/doctor.ts

// Completion command is now in src/commands/completion.ts

// Version command is now in src/commands/version.ts

// Update command is now in src/commands/version.ts

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function createProgram(options: { loadPlugins?: boolean } = {}): Command {
  const program = new Command();

  // Lazy singleton client factory — shared across all commands in this process
  let clientPromise: Promise<import('./api/client.js').CliFacade> | null = null;
  const getClient: ClientFactory = () => {
    if (!clientPromise) clientPromise = createClient();
    return clientPromise;
  };

  program
    .name('qwencloud')
    .description('Manage QwenCloud models, usage, and configuration from your terminal.')
    .version(VERSION, '-v, --version', 'Show version')
    .option('--format <table|json|text>', 'Output format (default: auto)')
    .option('-q, --quiet', 'Suppress all output; rely on exit code only');

  // Register all command groups
  registerAuthCommands(program, getClient);
  registerBenefitCommands(program, getClient);
  registerModelsCommands(program, getClient);
  registerChatCommands(program);
  registerImageCommands(program);
  registerVideoCommands(program);
  registerAudioCommands(program);
  registerTaskCommands(program);
  registerUsageCommands(program, getClient);
  registerConfigCommands(program);
  registerDoctorCommand(program, getClient);
  registerCompletionCommand(program);
  registerVersionCommand(program, getClient);
  registerUpdateCommand(program, getClient);
  registerDocsCommands(program, getClient);
  registerWorkspaceCommands(program, getClient);
  registerBillingCommands(program, getClient);
  registerSubscriptionCommands(program, getClient);
  registerSupportCommands(program, getClient);
  applyTopLevelHelpMetadata(program);

  // Hide the top-level login/logout aliases from L0 help
  const loginAlias = program.commands.find((c) => c.name() === 'login');
  if (loginAlias) setCommandHidden(loginAlias, true);
  const logoutAlias = program.commands.find((c) => c.name() === 'logout');
  if (logoutAlias) setCommandHidden(logoutAlias, true);

  // Apply custom help formatting to all commands
  registerPluginManagementCommands(program);
  if (options.loadPlugins !== false) {
    registerDefaultPluginCommands(program, {
      onCommandsChanged(command) {
        applyCustomHelp(command, true);
        applyExitOverride(command);
      },
    });
    registerPluginCommands(
      program,
      loadInstalledPlugins(getPluginsManifestPath(), getPluginsDir()),
    );
  }
  applyCustomHelp(program);
  applyExitOverride(program);
  applyHelpFlagGuard(program);

  // Override the top-level help
  program.configureHelp({
    formatHelp: () => formatHelp(program),
  });

  return program;
}
