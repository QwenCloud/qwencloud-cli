# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.10.0] - 2026-12-16

### Added

- Added `--workspace` to select a workspace for pay-as-you-go (PAYG) usage queries.
- Added individual Token Plan usage history to `usage summary`.

### Changed

- Changed `usage payg` to show totals for all matching models alongside paginated results.
- Changed `usage breakdown` to show a single model's usage by minute, hour, or day.
- Changed `usage logs` to show PAYG consumption for each request.

### Deprecated

- `usage free-tier` no longer returns quota data. Use `benefit free-tier` to check the remaining free quota for each model in your account.

## [1.9.0] - 2026-12-09

### Added

- Added model free-quota queries and account coupon queries.
- Added model free-quota-only status queries and settings.

### Deprecated

- `usage free-tier`; use `benefit free-tier` instead

## [1.8.0] - 2026-12-03

### Added

- `billing overview`: View monthly billed totals by currency, with separate PAYG and subscription amounts.
- `billing total-due`: Check the account's outstanding billed amounts by currency.
- `billing payg-breakdown`: Review monthly PAYG bills by model, or filter daily charge items by API key or workspace.
- Token Plan add-on listing and seat filters, plus subscription order filters and details

### Deprecated

- `billing summary` and `billing breakdown`; use `billing overview` and `billing payg-breakdown` instead
- `--spec-type` for `subscription tokenplan seats`; use `--seat-type` instead

## [1.7.0] - 2026-11-19

### Added

- `subscription tokenplan list` with personal/team editions, billing cycles, anonymous pricing, and supported models
- Individual Token Plan status in `subscription status` and edition selection in `subscription tokenplan status`

## [1.6.0] - 2026-11-18

### Added

- Added plugin management, runtime loading, recovery and cancellation

### Fixed

- Fixed Qwen filetrans models to use asynchronous transcription
- Fixed ASR model overrides selecting an incompatible transcription protocol

## [1.5.0] - 2026-09-21

### Changed

- Unified model retirement info into `lifecycle` nested field in `models list`/`models info` JSON output
- Added `model_offline_warning` in `meta` for model invocation JSON outputs when the model is scheduled for retirement
- Model invocation commands no longer require a prior login

### Fixed

- Corrected tokenplan subscription date display and reset date source
- Corrected input time parameter parsing

## [1.4.1] - 2026-09-06

### Fixed

- Use correct credential priority chain for model invocation API key

## [1.4.0] - 2026-09-01

### Added

- `chat create` command for single-turn chat completions
- `image generate` command for image generation and editing
- `video generate` command for video generation
- `audio transcribe` command for speech-to-text
- `audio speech` command for text-to-speech
- `task get` command for querying async generation tasks

## [1.3.0] - 2026-06-30

### Added

- `billing payment-method bind/list` commands

## [1.2.0] - 2026-06-26

### Added

- `support list`, `support view`, `support create`, `support reply`, `support close`, `support rate` commands for ticket lifecycle management

## [1.1.0] - 2026-06-19

### Added

- `docs search` / `docs view` commands for browsing QwenCloud documentation
- `billing summary`, `billing breakdown`, `billing limit` commands
- `workspace list` / `workspace limit` commands
- `subscription status`, `subscription orders`, `subscription tokenplan` commands
- `usage logs` command for detailed API call history
- Interactive paginated tables for long list outputs

### Changed

- Expanded model metadata in `models info` with pricing and capability details

### Fixed

- Windows ConHost terminal compatibility for interactive UI
- Usage logs timestamp precision (full datetime)

## [1.0.2] - 2026-05-20

### Added

- Compatibility with itemized pricing data
- Compatibility with dynamic billing units (e.g. `voices`)

### Changed

- Show full numeric digits in usage percentage and free-tier remaining
- Unify `—` for zero-value cells

### Fixed

- Defensive null checks for `InitCapacity` / `CurrCapacity` in `fetchFreeTierQuotas`
- Align displayed fields across `usage` subcommands

## [1.0.1] - 2026-05-14

### Added

- Install scripts: `install.sh` (macOS/Linux) and `install.ps1` (Windows, PowerShell 5.1 / CLM compatible)
- Upgrade check with update notification in the `version` command

### Changed

- Unified CLI option formatting; optimized free model and pricing display
- Usage breakdown: rename `isToday` → `isCurrent` for period-agnostic semantics
- Windows standalone binary: when falling back to the encrypted credential file, derive the encryption key from the persisted device ID instead of the hardware fingerprint

## [1.0.0] - 2026-04-30

### Added

- Initial public release of QwenCloud CLI
- OAuth 2.0 Device Flow with PKCE authentication (`auth login`, `auth logout`, `auth status`)
- Interactive REPL and one-shot command execution modes
- Model discovery (`models list`, `models info`, `models search`)
- Usage tracking for Free Tier, Coding Plan, and PAYG (`usage summary`, `usage breakdown`, `usage free-tier`, `usage payg`)
- Configuration management (`config list`, `config get`, `config set`, `config unset`)
- Environment diagnostics (`doctor`) and shell completion for zsh, bash, and fish
- Secure credential storage: OS keychain with AES-256-GCM encrypted file fallback
- Agent-friendly output: `--format json`, `--quiet`, and standardized exit codes (0–4, 130)
- Global config at `~/.qwencloud/config.json` with auto-migration from `<cwd>/.qwencloud.json`
