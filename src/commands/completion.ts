/** Generate and install shell completions for the CLI. */
import type { Command } from 'commander';
import { existsSync, readFileSync, appendFileSync, mkdirSync } from 'fs';
import { homedir } from 'os';
import { join, dirname } from 'path';
import { theme } from '../ui/theme.js';
import { USAGE_LOG_PERIODS, USAGE_PAYG_PAGE_SIZES } from '../utils/usage-query.js';
import { benefitShellBlock, benefitFishCompletion } from './benefit/completion.js';

type ShellType = 'zsh' | 'bash' | 'fish';

// Consumption queries have a shorter lookback contract than request logs.
const USAGE_PERIODS = USAGE_LOG_PERIODS.filter((period) => !['7d', '14d'].includes(period));

function detectShell(): ShellType | null {
  const shell = process.env.SHELL ?? '';
  if (shell.includes('zsh')) return 'zsh';
  if (shell.includes('bash')) return 'bash';
  if (shell.includes('fish')) return 'fish';
  return null;
}

function getShellRcPath(shell: ShellType): string {
  switch (shell) {
    case 'zsh':
      return join(homedir(), '.zshrc');
    case 'bash':
      return join(homedir(), '.bashrc');
    case 'fish':
      return join(homedir(), '.config', 'fish', 'config.fish');
  }
}

function getSourceCommand(shell: ShellType): string {
  switch (shell) {
    case 'zsh':
      return 'source ~/.zshrc';
    case 'bash':
      return 'source ~/.bashrc';
    case 'fish':
      return 'source ~/.config/fish/config.fish';
  }
}

function getCompletionLine(shell: ShellType): string {
  switch (shell) {
    case 'zsh':
      return '\n# QwenCloud CLI completion\neval "$(qwencloud completion generate --shell zsh)"\n';
    case 'bash':
      return '\n# QwenCloud CLI completion\neval "$(qwencloud completion generate --shell bash)"\n';
    case 'fish':
      return '\n# QwenCloud CLI completion\nqwencloud completion generate --shell fish | source\n';
  }
}

function generateZshCompletion(): string {
  // The script is meant to be eval'd from .zshrc, not placed in $fpath, so the
  // `#compdef` magic comment is dropped. Before calling `compdef` we ensure
  // compinit has run — otherwise zsh emits
  // `compdef:153: _comps: assignment to invalid subscript range` on every
  // command and the noise pollutes Agent stderr parsing.
  return `# QwenCloud CLI zsh completion (generated)
if ! whence compdef >/dev/null 2>&1; then
  autoload -Uz compinit
  compinit -i
fi

_qwencloud() {
  local -a words=("\${words[@]}")
  local CURRENT=$CURRENT prefixIndex=2
  # Keep dispatch positions relative to the command after leading global flags.
  while (( prefixIndex < CURRENT )); do
    case "\${words[prefixIndex]}" in
      --format)
        if (( prefixIndex + 1 >= CURRENT )); then break; fi
        (( prefixIndex += 2 )) ;;
      --format=*|--quiet|-q) (( prefixIndex += 1 )) ;;
      *) break ;;
    esac
  done
  if (( prefixIndex > 2 )); then
    words=("\${words[1]}" "\${(@)words[prefixIndex,-1]}")
    (( CURRENT -= prefixIndex - 2 ))
  fi
  local cur="\${words[-1]}" prev="\${words[-2]}"
  local cmd="\${words[2]}"
  ${benefitShellBlock('zsh')}
  local fixtureEdition='' token expectEdition=0
  for token in "\${words[@]}"; do
    if (( expectEdition )); then fixtureEdition="$token"; expectEdition=0; fi
    case "$token" in
      --edition) expectEdition=1 ;;
      --edition=*) fixtureEdition="\${token#--edition=}"; expectEdition=0 ;;
    esac
  done

  if [[ "\${words[2]}" == usage ]]; then
    # Editing an earlier option must ignore the trailing words.
    cur="\${words[CURRENT]}"
    prev="\${words[CURRENT-1]}"
    case "$cur" in
      --*=*) prev="\${cur%%=*}"; cur="\${cur#*=}"; compset -P '*=' ;;
    esac
    case "$prev" in
      --format) compadd table json text auto; return ;;
      --period)
        case "\${words[3]}" in
          summary|payg|breakdown) compadd ${USAGE_PERIODS.join(' ')} ;;
          logs) compadd ${USAGE_LOG_PERIODS.join(' ')} ;;
        esac
        return ;;
      --granularity) [[ "\${words[3]}" == breakdown ]] && compadd minute hour day; return ;;
      --sort-field) [[ "\${words[3]}" == payg ]] && compadd callCount callSuccessCount; return ;;
      --sort-order) [[ "\${words[3]}" == payg ]] && compadd asc desc none; return ;;
      --page-size) [[ "\${words[3]}" == payg ]] && compadd ${USAGE_PAYG_PAGE_SIZES.join(' ')}; return ;;
      --status) [[ "\${words[3]}" == logs ]] && compadd 0 2xx 4xx 5xx; return ;;
      --from|--to|--model|--workspace|--page|--days|--request-id) return ;;
    esac
  fi

  # ── Option value completions (global, position-independent) ──────────────
  case "$prev" in
    --edition)     if [[ "\${words[2]} \${words[3]} \${words[4]} \${words[5]}" == "subscription tokenplan addons list" ]]; then compadd individual team; else compadd individual team all; fi; return ;;
    --payment-status) compadd paid unpaid canceled; return ;;
    --seat-type) compadd standard pro max; return ;;
    --assignment) compadd assigned unassigned; return ;;
    --status) if [[ "\${words[2]} \${words[3]} \${words[4]}" == "subscription tokenplan seats" ]]; then compadd active expired refunded all; return; fi; if [[ "\${words[2]} \${words[3]} \${words[4]} \${words[5]}" == "subscription tokenplan addons list" ]]; then
      if [[ "$fixtureEdition" == team ]]; then compadd active expired refunded all;
      elif [[ "$fixtureEdition" == individual ]]; then compadd active all;
      else compadd all; fi; return; fi ;;
    --billing-cycle) compadd monthly quarterly yearly; return ;;
    --format)      compadd table json text; return ;;
    --granularity) compadd day month; return ;;
    --period) compadd today yesterday week month last-month quarter year; return ;;
    --shell)       compadd bash zsh fish; return ;;
    --input|--output) compadd text image audio video; return ;;
    --charge-type) compadd all subscription payg; return ;;
    --group-by)    if [[ " \${words[*]} " == *" billing breakdown "* ]]; then compadd model api-key; fi; return ;;
    --list-filter-values) compadd service model api-key production-step fee-type; return ;;
    --type) compadd purchase renew upgrade refund; return ;;
    --response-format) compadd url b64; return ;;
  esac

  # ── Top-level dispatch ────────────────────────────────────────────────────
  local -a top_commands
  top_commands=(
    'auth:Manage authentication'
    'benefit:View and manage account benefits'
    'chat:Chat completions with Qwen models'
    'image:Image generation and editing'
    'video:Video generation and editing'
    'audio:Audio synthesis and transcription'
    'task:Query asynchronous tasks'
    'billing:Inspect billing limits, breakdown, and summaries'
    'completion:Install shell tab completion'
    'config:Manage CLI configuration'
    'docs:Search documentation'
    'doctor:Run diagnostics'
    'models:Browse and search models'
    'subscription:Manage subscriptions and token plans'
    'support:Manage support tickets'
    'usage:View usage and billing'
    'version:Show CLI version'
    'workspace:Manage workspaces'
    'update:Update CLI to the latest version'
  )

  if (( CURRENT == 2 )); then
    _describe -t commands 'qwencloud command' top_commands
    _arguments '(-h --help)'{-h,--help}'[Show help]'
    return
  fi

  # ── Subcommand dispatch ───────────────────────────────────────────────────
  case "$cmd" in
    auth)
      if (( CURRENT == 3 )); then
        local -a subs
        subs=('login:Login via Device Flow' 'logout:Remove credentials' 'status:Auth status')
        _describe -t commands 'auth subcommand' subs
        _arguments '(-h --help)'{-h,--help}'[Show help]'
      else
        case "\${words[3]}" in
          login)
            _arguments \\
              '--format[Output format]:format:(table json text)' \\
              '--init-only[Output device code and exit]' \\
              '--complete[Resume pending login session]' \\
              '--timeout[Polling timeout seconds]:n:()' \\
              '(-h --help)'{-h,--help}'[Show help]'
            ;;
          logout|status)
            _arguments \\
              '--format[Output format]:format:(table json text)' \\
              '(-h --help)'{-h,--help}'[Show help]'
            ;;
        esac
      fi
      ;;

    chat)
      if (( CURRENT == 3 )); then
        local -a subs
        subs=('create:Create a chat completion')
        _describe -t commands 'chat subcommand' subs
      else
        case "\${words[3]}" in
          create)
            _arguments \\
              '1:prompt:()' \\
              '--model[Model to use]:id:()' \\
              '--temperature[Sampling temperature]:n:()' \\
              '--max-tokens[Output token budget]:n:()' \\
              '--stream[Stream the response as NDJSON]' \\
              '--thinking[Reveal the model reasoning]' \\
              '--no-thinking[Hide the model reasoning]' \\
              '--image[Attach one image]:path:_files' \\
              '--video[Attach one video]:path:_files' \\
              '--request[Native request body passthrough]:json:()' \\
              '--api-key[API key for this invocation]:key:()' \\
              '--format[Output format]:format:(table json text)' \\
              '(-h --help)'{-h,--help}'[Show help]'
            ;;
        esac
      fi
      ;;

    image)
      if (( CURRENT == 3 )); then
        local -a subs
        subs=('generate:Generate or edit an image')
        _describe -t commands 'image subcommand' subs
      else
        case "\${words[3]}" in
          generate)
            _arguments \\
              '1:prompt:()' \\
              '--model[Model to use]:id:()' \\
              '--size[Output image size, e.g. 1024*1024]:size:()' \\
              '--n[Number of images]:count:()' \\
              '--image[Source image to edit]:path:_files' \\
              '--out[Output file or directory]:path:_files' \\
              '--response-format[Response format]:fmt:(url b64)' \\
              '--request[Native request body passthrough]:json:()' \\
              '--no-wait[Return the task id immediately]' \\
              '--timeout[Max seconds to wait]:seconds:()' \\
              '--api-key[API key for this invocation]:key:()' \\
              '--format[Output format]:format:(table json text)' \\
              '(-h --help)'{-h,--help}'[Show help]'
            ;;
        esac
      fi
      ;;

    video)
      if (( CURRENT == 3 )); then
        local -a subs
        subs=('generate:Generate a video')
        _describe -t commands 'video subcommand' subs
      else
        case "\${words[3]}" in
          generate)
            _arguments \\
              '1:prompt:()' \\
              '--model[Model to use]:id:()' \\
              '--image[First-frame image (I2V)]:path:_files' \\
              '--wait[Wait for the task to complete]' \\
              '--no-wait[Return the task id immediately]' \\
              '--timeout[Max seconds to wait]:seconds:()' \\
              '--out[Output file or directory]:path:_files' \\
              '--request[Native request body passthrough]:json:()' \\
              '--api-key[API key for this invocation]:key:()' \\
              '--format[Output format]:format:(table json text)' \\
              '(-h --help)'{-h,--help}'[Show help]'
            ;;
        esac
      fi
      ;;

    audio)
      if (( CURRENT == 3 )); then
        local -a subs
        subs=('speech:Synthesize speech from text' 'transcribe:Transcribe audio to text')
        _describe -t commands 'audio subcommand' subs
      else
        case "\${words[3]}" in
          speech)
            _arguments \\
              '1:text:()' \\
              '--model[Model to use]:id:()' \\
              '--voice[Voice id or name]:voice:()' \\
              '--out[Output file or directory]:path:_files' \\
              '--request[Native request body passthrough]:json:()' \\
              '--api-key[API key for this invocation]:key:()' \\
              '--format[Output format]:format:(table json text)' \\
              '(-h --help)'{-h,--help}'[Show help]'
            ;;
          transcribe)
            _arguments \\
              '1:file-or-url:_files' \\
              '--model[Model to use]:id:()' \\
              '--language[Language hint]:lang:(en zh)' \\
              '--wait[Wait for the task to complete]' \\
              '--no-wait[Return the task id immediately]' \\
              '--timeout[Max seconds to wait]:seconds:()' \\
              '--request[Native request body passthrough]:json:()' \\
              '--api-key[API key for this invocation]:key:()' \\
              '--format[Output format]:format:(table json text)' \\
              '(-h --help)'{-h,--help}'[Show help]'
            ;;
        esac
      fi
      ;;

    task)
      if (( CURRENT == 3 )); then
        local -a subs
        subs=('get:Query an asynchronous task')
        _describe -t commands 'task subcommand' subs
      else
        case "\${words[3]}" in
          get)
            _arguments \\
              '1:task-id:()' \\
              '--api-key[API key for this invocation]:key:()' \\
              '--format[Output format]:format:(table json text)' \\
              '(-h --help)'{-h,--help}'[Show help]'
            ;;
        esac
      fi
      ;;

    models)
      if (( CURRENT == 3 )); then
        local -a subs
        subs=('list:List models' 'info:Model details' 'search:Search models')
        _describe -t commands 'models subcommand' subs
      else
        case "\${words[3]}" in
          list)
            _arguments \\
              '--input[Input modality]:modality:(text image audio video)' \\
              '--output[Output modality]:modality:(text image audio video)' \\
              '--all[Show all models]' \\
              '--free-tier[Free tier models only]' \\
              '--page[Page number]:n:()' \\
              '--per-page[Models per page]:n:()' \\
              '--verbose[Include extended details]' \\
              '--format[Output format]:format:(table json text)' \\
              '(-h --help)'{-h,--help}'[Show help]'
            ;;
          info)
            _arguments \\
              '--model[Model ID]:model:()' \\
              '1:model:()' \\
              '--format[Output format]:format:(table json text)' \\
              '(-h --help)'{-h,--help}'[Show help]'
            ;;
          search)
            _arguments \\
              '1:query:()' \\
              '--page[Page number]:n:()' \\
              '--per-page[Models per page]:n:()' \\
              '--all[Return all results]' \\
              '--format[Output format]:format:(table json text)' \\
              '(-h --help)'{-h,--help}'[Show help]'
            ;;
        esac
      fi
      ;;

    billing)
      if (( CURRENT == 3 )); then
        local -a subs
        subs=('overview:Billing overview' 'total-due:Total amount due' 'payg-breakdown:PAYG billing items' 'limit:View billing limit' 'payment-method:Manage payment methods' 'breakdown:Cost breakdown (deprecated; use payg-breakdown)' 'summary:Billing summary (deprecated; use overview)')
        _describe -t commands 'billing subcommand' subs
      else
        case "\${words[3]}" in
          payment-method)
            if (( CURRENT == 4 )); then
              local -a subs
              subs=('bind:Open payment method management' 'list:List payment methods')
              _describe -t commands 'payment-method subcommand' subs
            elif [[ "\${words[4]}" == bind || "\${words[4]}" == list ]]; then
              words=("\${words[1]}" "\${(@)words[5,-1]}")
              (( CURRENT -= 3 ))
              _arguments '--format[Output format]:format:(table json text)' '(-h --help)'{-h,--help}'[Show help]'
            fi
            ;;
          limit|total-due)
            _arguments '--format[Output format]:format:(table json text)' '(-h --help)'{-h,--help}'[Show help]'
            ;;
          breakdown)
            _arguments \\
              '--group-by[Group by]:group:(model api-key)' \\
              '--granularity[Granularity]:granularity:(day month)' \\
              '--from[Start date]:date:()' \\
              '--to[End date]:date:()' \\
              '--period[Period preset]:period:(today yesterday week month last-month quarter year)' \\
              '--charge-type[Charge type]:type:(all subscription payg)' \\
              '--top[Top N]:n:()' \\
              '--format[Output format]:format:(table json text)' \\
              '(-h --help)'{-h,--help}'[Show help]'
            ;;
          payg-breakdown)
            _arguments '--granularity[Granularity]:unit:(month day)' '--from[Inclusive start]:date:()' '--to[Inclusive end]:date:()' '*--service[Exact service code]:code:()' '*--model[Base model ID]:id:()' '*--api-key-id[API Key ID]:id:()' '--workspace-id[Workspace ID]:id:()' '*--fee-type[Fee type]:type:()' '--list-filter-values[List account filter values]:dimension:(service model api-key production-step fee-type)' '*--production-step[Production step code]:code:()' '--page[Page]:n:()' '--page-size[Page size]:n:()' '--format[Output format]:format:(table json text)' '(-h --help)'{-h,--help}'[Show help]'
            ;;
          summary|overview)
            _arguments \\
              '--from[Start date]:date:()' \\
              '--to[End date]:date:()' \\
              '--charge-type[Charge type]:type:(all subscription payg)' \\
              '--format[Output format]:format:(table json text)' \\
              '(-h --help)'{-h,--help}'[Show help]'
            ;;
        esac
      fi
      ;;

    docs)
      if (( CURRENT == 3 )); then
        local -a subs
        subs=('search:Search documentation' 'view:View a docs page')
        _describe -t commands 'docs subcommand' subs
      else
        case "\${words[3]}" in
          search)
            _arguments \\
              '--limit[Result limit]:n:()' \\
              '--page[Page number]:n:()' \\
              '--language[Language]:lang:(en zh)' \\
              '--view[View result by index]:n:()' \\
              '--format[Output format]:format:(table json text)' \\
              '(-h --help)'{-h,--help}'[Show help]'
            ;;
          view)
            _arguments \\
              '1:path:_files' \\
              '--format[Output format]:format:(table json text)' \\
              '(-h --help)'{-h,--help}'[Show help]'
            ;;
        esac
      fi
      ;;

    subscription)
      if (( CURRENT == 3 )); then
        local -a subs
        subs=('status:Subscription status' 'orders:Subscription orders' 'tokenplan:Token plan management')
        _describe -t commands 'subscription subcommand' subs
      else
        case "\${words[3]}" in
          status)
            _arguments \\
              '--plan[Plan type]:plan:(token coding)' \\
              '--format[Output format]:format:(table json text)' \\
              '(-h --help)'{-h,--help}'[Show help]'
            ;;
          orders)
            _arguments \\
              '--from[Start date]:date:()' \\
              '--to[End date]:date:()' \\
              '--order-id[Order ID]:id:()' '--payment-status[Payment status]:status:(paid unpaid canceled)' '--detail[Order details]' '--type[Order type]:type:(purchase renew upgrade refund)'\\
              '--page[Page number]:n:()' \\
              '--page-size[Page size]:n:()' \\
              '--format[Output format]:format:(table json text)' \\
              '(-h --help)'{-h,--help}'[Show help]'
            ;;
          tokenplan)
            if (( CURRENT == 4 )); then
              local -a tpsubs
              tpsubs=('list:Token plan catalog' 'status:Token plan status' 'seats:Token plan seats' 'addons:Token Plan add-ons')
              _describe -t commands 'tokenplan subcommand' tpsubs
            else
              case "\${words[4]}" in
                list)
                  _arguments \\
                    '--edition[Edition]:edition:(individual team all)' \\
                    '--billing-cycle[Billing cycle]:cycle:(monthly quarterly yearly)' \\
                    '--include-models[Include supported models]' \\
                    '--format[Output format]:format:(table json text)' \\
                    '(-h --help)'{-h,--help}'[Show help]'
                  ;;
                status)
                  _arguments '--edition[Edition]:edition:(individual team all)' '--format[Output format]:format:(table json text)' '(-h --help)'{-h,--help}'[Show help]'
                  ;;
                addons)
                  if (( CURRENT == 5 )); then compadd list; else
                    _arguments '--edition[Edition]:edition:(individual team)' '--status[Status]:state:()' '--addon-id[Add-on ID]:id:()' '--page[Page]:n:()' '--page-size[Page size]:n:()' '--format[Output format]:format:(table json text)' '(-h --help)'{-h,--help}'[Show help]'
                  fi
                  ;;
                seats)
                  _arguments \\
                    '--seat-type[Seat type]:type:(standard pro max)' '--status[Seat status]:status:(active expired refunded all)' '--assignment[Assignment]:state:(assigned unassigned)' '--member-id[Member ID]:id:()' \\
                    '--page[Page number]:n:()' \\
                    '--page-size[Page size]:n:()' \\
                    '--format[Output format]:format:(table json text)' \\
                    '(-h --help)'{-h,--help}'[Show help]'
                  ;;
              esac
            fi
            ;;
        esac
      fi
      ;;

    support)
      if (( CURRENT == 3 )); then
        local -a subs
        subs=('list:List tickets' 'view:View ticket' 'create:Create ticket' 'close:Close ticket' 'reply:Reply to ticket' 'rate:Rate ticket')
        _describe -t commands 'support subcommand' subs
      else
        case "\${words[3]}" in
          list)
            _arguments \\
              '--page[Page number]:n:()' \\
              '--page-size[Page size]:n:()' \\
              '--format[Output format]:format:(table json text)' \\
              '(-h --help)'{-h,--help}'[Show help]'
            ;;
          view|create)
            _arguments '--format[Output format]:format:(table json text)' '(-h --help)'{-h,--help}'[Show help]'
            ;;
          close)
            _arguments '--yes[Skip confirmation]' '--format[Output format]:format:(table json text)' '(-h --help)'{-h,--help}'[Show help]'
            ;;
          reply)
            _arguments '--message[Reply message]:msg:()' '--format[Output format]:format:(table json text)' '(-h --help)'{-h,--help}'[Show help]'
            ;;
          rate)
            _arguments '--rating[Rating]:rating:()' '--comment[Comment]:comment:()' '--format[Output format]:format:(table json text)' '(-h --help)'{-h,--help}'[Show help]'
            ;;
        esac
      fi
      ;;

    workspace)
      if (( CURRENT == 3 )); then
        local -a subs
        subs=('list:List workspaces' 'limit:View workspace limits')
        _describe -t commands 'workspace subcommand' subs
      else
        _arguments '--format[Output format]:format:(table json text)' '(-h --help)'{-h,--help}'[Show help]'
      fi
      ;;

    usage)
      if (( CURRENT == 3 )); then
        local -a subs
        subs=(
          'summary:PAYG and Token Plan consumed usage'
          'breakdown:Consumption by model and time'
          'free-tier:Migration guidance for benefit quota'
          'payg:Pay-as-you-go usage'
          'logs:Browse call logs'
        )
        _describe -t commands 'usage subcommand' subs
      else
        local -a date_opts
        date_opts=(
          '--from[Start date or RFC3339 timestamp]:date:()'
          '--to[End date or RFC3339 timestamp]:date:()'
          '--period[Period preset]:period:(${USAGE_PERIODS.join(' ')})'
          '--workspace[Workspace ID]:id:()'
          '--format[Output format]:format:(table json text auto)'
        )
        local -a help_opts
        help_opts=('(-h --help)-h[Show help]' '(-h --help)--help[Show help]')
        # _arguments parses this leaf command; usage and its subcommand are not operands.
        local usage_command="\${words[3]}"
        local -a words=("\${words[1]}" "\${(@)words[4,-1]}")
        local CURRENT=$((CURRENT - 2))
        case "$usage_command" in
          summary)
            _arguments $date_opts $help_opts
            ;;
          free-tier)
            _arguments '--format[Output format]:format:(table json text auto)' $help_opts
            ;;
          payg)
            _arguments $date_opts \\
              '*--model[Model ID; repeat for multiple models]:model:()' \\
              '--days[Days to look back]:n:()' \\
              '--page[Page number]:n:()' \\
              '--page-size[Page size]:size:(${USAGE_PAYG_PAGE_SIZES.join(' ')})' \\
              '--sort-field[Sort field]:field:(callCount callSuccessCount)' \\
              '--sort-order[Sort direction]:order:(asc desc none)' $help_opts
            ;;
          breakdown)
            _arguments $date_opts \\
              '--model[Model ID (required)]:model:()' \\
              '--granularity[Time granularity]:granularity:(minute hour day)' \\
              '--days[Days to look back]:n:()' $help_opts
            ;;
          logs)
            _arguments \\
              '--from[Start date or RFC3339 timestamp]:date:()' \\
              '--to[End date or RFC3339 timestamp]:date:()' \\
              '--period[Period preset]:period:(${USAGE_LOG_PERIODS.join(' ')})' \\
              '*--model[Model ID; repeat for multiple models]:model:()' \\
              '*--status[Status filter; repeat for multiple statuses]:status:(0 2xx 4xx 5xx)' \\
              '--request-id[Request ID]:id:()' \\
              '--page[Page number]:n:()' \\
              '--page-size[Page size (1-50)]:n:()' \\
              '--workspace[Workspace ID]:id:()' \\
              '--format[Output format]:format:(table json text auto)' $help_opts
            ;;
        esac
      fi
      ;;

    config)
      if (( CURRENT == 3 )); then
        local -a subs
        subs=('list:List all config' 'get:Get a value' 'set:Set a value' 'unset:Remove a value')
        _describe -t commands 'config subcommand' subs
      else
        case "\${words[3]}" in
          list) _arguments '--format[Output format]:format:(table json text)' '(-h --help)'{-h,--help}'[Show help]' ;;
          get|unset) _arguments '1:key:()' '--format[Output format]:format:(table json text)' '(-h --help)'{-h,--help}'[Show help]' ;;
          set) _arguments '1:key:()' '1:value:()' '--format[Output format]:format:(table json text)' '(-h --help)'{-h,--help}'[Show help]' ;;
        esac
      fi
      ;;

    completion)
      if (( CURRENT == 3 )); then
        local -a subs
        subs=('install:Install tab completion' 'generate:Print completion script')
        _describe -t commands 'completion subcommand' subs
      else
        _arguments '--shell[Shell type]:shell:(bash zsh fish)' '(-h --help)'{-h,--help}'[Show help]'
      fi
      ;;

    update)
      _arguments '(-h --help)'{-h,--help}'[Show help]'
      ;;

    doctor)
      _arguments \\
        '--format[Output format]:format:(table json text)' \\
        '(-h --help)'{-h,--help}'[Show help]'
      ;;

    version)
      _arguments \\
        '--check[Check for updates]' \\
        '(-h --help)'{-h,--help}'[Show help]'
      ;;
  esac
}

compdef _qwencloud qwencloud
`;
}

function generateBashCompletion(): string {
  return `_qwencloud() {
  local -a completion_words=("\${COMP_WORDS[@]}")
  local -a COMP_WORDS=("\${completion_words[@]}")
  local COMP_CWORD=$COMP_CWORD prefix_index=1
  while (( prefix_index < COMP_CWORD )); do
    case "\${COMP_WORDS[prefix_index]}" in
      --format)
        if [[ "\${COMP_WORDS[prefix_index+1]}" == = ]]; then
          if (( prefix_index + 2 >= COMP_CWORD )); then break; fi
          (( prefix_index += 3 ))
        else
          if (( prefix_index + 1 >= COMP_CWORD )); then break; fi
          (( prefix_index += 2 ))
        fi ;;
      --format=*|--quiet|-q) (( prefix_index += 1 )) ;;
      *) break ;;
    esac
  done
  if (( prefix_index > 1 )); then
    COMP_WORDS=("\${COMP_WORDS[0]}" "\${COMP_WORDS[@]:prefix_index}")
    (( COMP_CWORD -= prefix_index - 1 ))
  fi
  local cur prev cmd sub
  COMPREPLY=()
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prev="\${COMP_WORDS[COMP_CWORD-1]}"
  if [[ "$prev" == = && "\${COMP_WORDS[COMP_CWORD-2]}" == --format ]]; then prev=--format; fi
  cmd="\${COMP_WORDS[1]}"
  sub="\${COMP_WORDS[2]}"
  ${benefitShellBlock('bash')}
  local fixtureEdition='' token expectEdition=0
  for token in "\${COMP_WORDS[@]}"; do
    if [ "$expectEdition" -eq 1 ] && [[ "$token" != = ]]; then fixtureEdition="$token"; expectEdition=0; fi
    case "$token" in
      --edition) expectEdition=1 ;;
      --edition=*) fixtureEdition="\${token#--edition=}"; expectEdition=0 ;;
    esac
  done

  if [[ "$cmd" == usage ]]; then
    local usageValuePrefix=''
    if [[ "$prev" == = ]]; then prev="\${COMP_WORDS[COMP_CWORD-2]}"; fi
    case "$cur" in
      --*=*)
        prev="\${cur%%=*}"
        # Bash 3.2 can keep the whole word even when Readline replaces only the value.
        if [[ "$COMP_WORDBREAKS" != *=* ]]; then usageValuePrefix="$prev="; fi
        cur="\${cur#*=}" ;;
    esac
    local usageValues='' usageValueOption=1
    case "$prev" in
      --format) usageValues='table json text auto' ;;
      --period)
        case "$sub" in
          summary|payg|breakdown) usageValues='${USAGE_PERIODS.join(' ')}' ;;
          logs) usageValues='${USAGE_LOG_PERIODS.join(' ')}' ;;
        esac ;;
      --granularity) [[ "$sub" == breakdown ]] && usageValues='minute hour day' ;;
      --sort-field) [[ "$sub" == payg ]] && usageValues='callCount callSuccessCount' ;;
      --sort-order) [[ "$sub" == payg ]] && usageValues='asc desc none' ;;
      --page-size) [[ "$sub" == payg ]] && usageValues='${USAGE_PAYG_PAGE_SIZES.join(' ')}' ;;
      --status) [[ "$sub" == logs ]] && usageValues='0 2xx 4xx 5xx' ;;
      --from|--to|--model|--workspace|--page|--days|--request-id) return 0 ;;
      *) usageValueOption=0 ;;
    esac
    if (( usageValueOption )); then
      COMPREPLY=( $(compgen -P "$usageValuePrefix" -W "$usageValues" -- "$cur") )
      return 0
    fi
  fi

  # ── Option value completions ──────────────────────────────────────────────
  case "$prev" in
    --edition)
      if [[ "\${COMP_WORDS[1]} \${COMP_WORDS[2]} \${COMP_WORDS[3]} \${COMP_WORDS[4]}" == "subscription tokenplan addons list" ]]; then COMPREPLY=( $(compgen -W "individual team" -- "$cur") ); else COMPREPLY=( $(compgen -W "individual team all" -- "$cur") ); fi; return 0 ;;
    --payment-status) COMPREPLY=( $(compgen -W "paid unpaid canceled" -- "$cur") ); return 0 ;;
    --seat-type) COMPREPLY=( $(compgen -W "standard pro max" -- "$cur") ); return 0 ;;
    --assignment) COMPREPLY=( $(compgen -W "assigned unassigned" -- "$cur") ); return 0 ;;
    --status)
      if [[ "\${COMP_WORDS[1]} \${COMP_WORDS[2]} \${COMP_WORDS[3]}" == "subscription tokenplan seats" ]]; then COMPREPLY=( $(compgen -W "active expired refunded all" -- "$cur") ); return 0; fi
      if [[ "\${COMP_WORDS[1]} \${COMP_WORDS[2]} \${COMP_WORDS[3]} \${COMP_WORDS[4]}" == "subscription tokenplan addons list" ]]; then
        if [[ "$fixtureEdition" == team ]]; then COMPREPLY=( $(compgen -W "active expired refunded all" -- "$cur") );
        elif [[ "$fixtureEdition" == individual ]]; then COMPREPLY=( $(compgen -W "active all" -- "$cur") );
        else COMPREPLY=( $(compgen -W "all" -- "$cur") ); fi; return 0; fi ;;
    --billing-cycle)
      COMPREPLY=( $(compgen -W "monthly quarterly yearly" -- "$cur") ); return 0 ;;
    --format)
      COMPREPLY=( $(compgen -W "table json text" -- "$cur") ); return 0 ;;
    --granularity)
      COMPREPLY=( $(compgen -W "day month" -- "$cur") ); return 0 ;;
    --period)
      COMPREPLY=( $(compgen -W "today yesterday week month last-month quarter year" -- "$cur") ); return 0 ;;
    --shell)
      COMPREPLY=( $(compgen -W "bash zsh fish" -- "$cur") ); return 0 ;;
    --input|--output)
      COMPREPLY=( $(compgen -W "text image audio video" -- "$cur") ); return 0 ;;
    --charge-type)
      COMPREPLY=( $(compgen -W "all subscription payg" -- "$cur") ); return 0 ;;
    --group-by)
      if [[ "$cmd $sub" == "billing breakdown" ]]; then
        COMPREPLY=( $(compgen -W "model api-key" -- "$cur") )
      fi
      return 0 ;;
    --list-filter-values)
      COMPREPLY=( $(compgen -W "service model api-key production-step fee-type" -- "$cur") ); return 0 ;;
    --type)
      COMPREPLY=( $(compgen -W "purchase renew upgrade refund" -- "$cur") ); return 0 ;;
    --response-format)
      COMPREPLY=( $(compgen -W "url b64" -- "$cur") ); return 0 ;;
    --language)
      COMPREPLY=( $(compgen -W "en zh" -- "$cur") ); return 0 ;;
  esac

  # ── Subcommand option completions ─────────────────────────────────────────
  if [ "$COMP_CWORD" -ge 3 ]; then
    case "$cmd" in
      billing)
        case "$sub" in
          payment-method)
            if [ "$COMP_CWORD" -eq 3 ]; then
              COMPREPLY=( $(compgen -W "bind list -h --help" -- "$cur") )
            elif [[ "\${COMP_WORDS[3]}" == bind || "\${COMP_WORDS[3]}" == list ]]; then
              COMPREPLY=( $(compgen -W "--format -h --help" -- "$cur") )
            fi; return 0 ;;
          limit|total-due) COMPREPLY=( $(compgen -W "--format -h --help" -- "$cur") ); return 0 ;;
          breakdown) COMPREPLY=( $(compgen -W "--group-by --granularity --from --to --period --charge-type --top --format -h --help" -- "$cur") ); return 0 ;;
          payg-breakdown) COMPREPLY=( $(compgen -W "--granularity --from --to --service --model --api-key-id --workspace-id --fee-type --list-filter-values --production-step --page --page-size --format -h --help" -- "$cur") ); return 0 ;;
          summary|overview) COMPREPLY=( $(compgen -W "--from --to --charge-type --format -h --help" -- "$cur") ); return 0 ;;
        esac ;;
      chat)
        case "$sub" in
          create) COMPREPLY=( $(compgen -W "--model --temperature --max-tokens --stream --thinking --no-thinking --image --video --request --api-key --format -h --help" -- "$cur") ); return 0 ;;
        esac ;;
      image)
        case "$sub" in
          generate) COMPREPLY=( $(compgen -W "--model --size --n --image --out --response-format --request --no-wait --timeout --api-key --format -h --help" -- "$cur") ); return 0 ;;
        esac ;;
      video)
        case "$sub" in
          generate) COMPREPLY=( $(compgen -W "--model --image --wait --no-wait --timeout --out --request --api-key --format -h --help" -- "$cur") ); return 0 ;;
        esac ;;
      audio)
        case "$sub" in
          speech)     COMPREPLY=( $(compgen -W "--model --voice --out --request --api-key --format -h --help" -- "$cur") ); return 0 ;;
          transcribe) COMPREPLY=( $(compgen -W "--model --language --wait --no-wait --timeout --request --api-key --format -h --help" -- "$cur") ); return 0 ;;
        esac ;;
      task)
        case "$sub" in
          get) COMPREPLY=( $(compgen -W "--api-key --format -h --help" -- "$cur") ); return 0 ;;
        esac ;;
      docs)
        case "$sub" in
          search) COMPREPLY=( $(compgen -W "--limit --page --language --view --format -h --help" -- "$cur") ); return 0 ;;
          view)   COMPREPLY=( $(compgen -W "--format -h --help" -- "$cur") ); return 0 ;;
        esac ;;
      models)
        case "$sub" in
          list)   COMPREPLY=( $(compgen -W "--input --output --all --free-tier --page --per-page --verbose --format -h --help" -- "$cur") ); return 0 ;;
          info)   COMPREPLY=( $(compgen -W "--model --format -h --help" -- "$cur") ); return 0 ;;
          search) COMPREPLY=( $(compgen -W "--page --per-page --all --format -h --help" -- "$cur") ); return 0 ;;
        esac ;;
      subscription)
        local sub3="\${COMP_WORDS[3]}"
        case "$sub" in
          status)    COMPREPLY=( $(compgen -W "--plan --format -h --help" -- "$cur") ); return 0 ;;
          orders)    COMPREPLY=( $(compgen -W "--from --to --type --order-id --payment-status --detail --page --page-size --format -h --help" -- "$cur") ); return 0 ;;
          tokenplan)
            case "$sub3" in
              list)   COMPREPLY=( $(compgen -W "--edition --billing-cycle --include-models --format -h --help" -- "$cur") ); return 0 ;;
              status) COMPREPLY=( $(compgen -W "--edition --format -h --help" -- "$cur") ); return 0 ;;
              seats)  COMPREPLY=( $(compgen -W "--seat-type --status --assignment --member-id --page --page-size --format -h --help" -- "$cur") ); return 0 ;;
              addons)
                if [ "$COMP_CWORD" -eq 4 ]; then COMPREPLY=( $(compgen -W "list -h --help" -- "$cur") );
                else COMPREPLY=( $(compgen -W "--edition --status --addon-id --page --page-size --format -h --help" -- "$cur") ); fi; return 0 ;;
              *)      COMPREPLY=( $(compgen -W "list status seats addons -h --help" -- "$cur") ); return 0 ;;
            esac ;;
        esac ;;
      support)
        case "$sub" in
          list)    COMPREPLY=( $(compgen -W "--page --page-size --format -h --help" -- "$cur") ); return 0 ;;
          view|create) COMPREPLY=( $(compgen -W "--format -h --help" -- "$cur") ); return 0 ;;
          close) COMPREPLY=( $(compgen -W "--yes --format -h --help" -- "$cur") ); return 0 ;;
          reply)   COMPREPLY=( $(compgen -W "--message --format -h --help" -- "$cur") ); return 0 ;;
          rate)    COMPREPLY=( $(compgen -W "--rating --comment --format -h --help" -- "$cur") ); return 0 ;;
        esac ;;
      usage)
        local date_opts="--from --to --period --workspace --format"
        case "$sub" in
          summary)   COMPREPLY=( $(compgen -W "$date_opts -h --help" -- "$cur") ); return 0 ;;
          free-tier) COMPREPLY=( $(compgen -W "--format -h --help" -- "$cur") ); return 0 ;;
          payg)      COMPREPLY=( $(compgen -W "$date_opts --model --days --page --page-size --sort-field --sort-order -h --help" -- "$cur") ); return 0 ;;
          breakdown) COMPREPLY=( $(compgen -W "$date_opts --model --granularity --days -h --help" -- "$cur") ); return 0 ;;
          logs)      COMPREPLY=( $(compgen -W "$date_opts --model --status --request-id --page --page-size -h --help" -- "$cur") ); return 0 ;;
        esac ;;
      config)
        case "$sub" in
          list)        COMPREPLY=( $(compgen -W "--format -h --help" -- "$cur") ); return 0 ;;
          get|unset)   COMPREPLY=( $(compgen -W "--format -h --help" -- "$cur") ); return 0 ;;
          set)         COMPREPLY=( $(compgen -W "--format -h --help" -- "$cur") ); return 0 ;;
        esac ;;
      completion)
        COMPREPLY=( $(compgen -W "--shell -h --help" -- "$cur") ); return 0 ;;
      auth)
        case "$sub" in
          login)  COMPREPLY=( $(compgen -W "--format --init-only --complete --timeout -h --help" -- "$cur") ); return 0 ;;
          logout|status) COMPREPLY=( $(compgen -W "--format -h --help" -- "$cur") ); return 0 ;;
        esac ;;
      doctor)
        COMPREPLY=( $(compgen -W "--format -h --help" -- "$cur") ); return 0 ;;
      version)
        COMPREPLY=( $(compgen -W "--check -h --help" -- "$cur") ); return 0 ;;
      workspace)
        COMPREPLY=( $(compgen -W "--format -h --help" -- "$cur") ); return 0 ;;
      update)
        COMPREPLY=( $(compgen -W "-h --help" -- "$cur") ); return 0 ;;
    esac
  fi

  # ── Subcommand completions ────────────────────────────────────────────────
  if [ "$COMP_CWORD" -eq 2 ]; then
    case "$cmd" in
      auth)         COMPREPLY=( $(compgen -W "login logout status" -- "$cur") ); return 0 ;;
      chat)         COMPREPLY=( $(compgen -W "create" -- "$cur") ); return 0 ;;
      image)        COMPREPLY=( $(compgen -W "generate" -- "$cur") ); return 0 ;;
      video)        COMPREPLY=( $(compgen -W "generate" -- "$cur") ); return 0 ;;
      audio)        COMPREPLY=( $(compgen -W "speech transcribe" -- "$cur") ); return 0 ;;
      task)         COMPREPLY=( $(compgen -W "get" -- "$cur") ); return 0 ;;
      billing)      COMPREPLY=( $(compgen -W "overview total-due payg-breakdown limit payment-method breakdown summary" -- "$cur") ); return 0 ;;
      completion)   COMPREPLY=( $(compgen -W "install generate" -- "$cur") ); return 0 ;;
      config)       COMPREPLY=( $(compgen -W "list get set unset" -- "$cur") ); return 0 ;;
      docs)         COMPREPLY=( $(compgen -W "search view" -- "$cur") ); return 0 ;;
      models)       COMPREPLY=( $(compgen -W "list info search" -- "$cur") ); return 0 ;;
      subscription) COMPREPLY=( $(compgen -W "status orders tokenplan" -- "$cur") ); return 0 ;;
      support)      COMPREPLY=( $(compgen -W "list view create close reply rate" -- "$cur") ); return 0 ;;
      usage)        COMPREPLY=( $(compgen -W "summary breakdown free-tier payg logs" -- "$cur") ); return 0 ;;
      workspace)    COMPREPLY=( $(compgen -W "list limit" -- "$cur") ); return 0 ;;
    esac
  fi

  # ── Top-level command completions ─────────────────────────────────────────
  if [ "$COMP_CWORD" -eq 1 ]; then
    COMPREPLY=( $(compgen -W "auth benefit chat image video audio task billing completion config docs doctor models subscription support usage version workspace update -h --help" -- "$cur") )
  fi
}

complete -F _qwencloud qwencloud
`;
}

function generateFishCompletion(): string {
  // Single source of truth for the top-level command list so the "not seen"
  // guard and the offered completions can never drift apart.
  const topCommands = [
    'auth',
    'benefit',
    'chat',
    'image',
    'video',
    'audio',
    'task',
    'billing',
    'completion',
    'config',
    'docs',
    'doctor',
    'models',
    'subscription',
    'support',
    'usage',
    'version',
    'workspace',
    'update',
  ];
  const topGuard = `not __fish_seen_subcommand_from ${topCommands.join(' ')}`;
  return `# QwenCloud CLI completions for fish
${benefitFishCompletion()}

# ── Helpers ───────────────────────────────────────────────────────────────────
function __qwencloud_seen_cmd
  set -l cmd (commandline -opc)
  contains -- $argv[1] $cmd
end

function __qwencloud_seen_sub
  set -l cmd (commandline -opc)
  contains -- $argv[1] $cmd and contains -- $argv[2] $cmd
end

function __qwencloud_seen_path
  set -l tokens (commandline -opc)
  if test (count $tokens) -gt 0; and test "$tokens[1]" = qwencloud
    set -e tokens[1]
  end
  # Only Usage opts in to matching after global options.
  if test "$argv[1]" = usage
    while test (count $tokens) -gt 0
      switch $tokens[1]
        case --format
          set -e tokens[1..2]
        case '--format=*' --quiet -q
          set -e tokens[1]
        case '*'
          break
      end
    end
  end
  if test (count $tokens) -lt (count $argv)
    return 1
  end
  for index in (seq (count $argv))
    if test "$tokens[$index]" != "$argv[$index]"
      return 1
    end
  end
  return 0
end

# ── Top-level commands ────────────────────────────────────────────────────────
complete -c qwencloud -n '${topGuard}' -f
complete -c qwencloud -n '${topGuard}' -a auth         -d 'Manage authentication'
complete -c qwencloud -n '${topGuard}' -a chat         -d 'Chat completions with Qwen models'
complete -c qwencloud -n '${topGuard}' -a image        -d 'Image generation and editing'
complete -c qwencloud -n '${topGuard}' -a video        -d 'Video generation and editing'
complete -c qwencloud -n '${topGuard}' -a audio        -d 'Audio synthesis and transcription'
complete -c qwencloud -n '${topGuard}' -a task         -d 'Query asynchronous tasks'
complete -c qwencloud -n '${topGuard}' -a billing      -d 'Inspect billing limits, breakdown, and summaries'
complete -c qwencloud -n '${topGuard}' -a completion   -d 'Install shell tab completion'
complete -c qwencloud -n '${topGuard}' -a config       -d 'Manage CLI configuration'
complete -c qwencloud -n '${topGuard}' -a docs         -d 'Search documentation'
complete -c qwencloud -n '${topGuard}' -a doctor       -d 'Run diagnostics'
complete -c qwencloud -n '${topGuard}' -a models       -d 'Browse and search models'
complete -c qwencloud -n '${topGuard}' -a subscription -d 'Manage subscriptions'
complete -c qwencloud -n '${topGuard}' -a support      -d 'Manage support tickets'
complete -c qwencloud -n '${topGuard}' -a usage        -d 'View usage and billing'
complete -c qwencloud -n '${topGuard}' -a version      -d 'Show CLI version'
complete -c qwencloud -n '${topGuard}' -a workspace    -d 'Manage workspaces'
complete -c qwencloud -n '${topGuard}' -a update       -d 'Update CLI'

# ── chat subcommands ──────────────────────────────────────────────────────────
complete -c qwencloud -n '__fish_seen_subcommand_from chat; and not __fish_seen_subcommand_from create' -f
complete -c qwencloud -n '__fish_seen_subcommand_from chat; and not __fish_seen_subcommand_from create' -a create -d 'Create a chat completion'
complete -c qwencloud -n '__fish_seen_subcommand_from chat; and __fish_seen_subcommand_from create' -l model       -d 'Model to use'
complete -c qwencloud -n '__fish_seen_subcommand_from chat; and __fish_seen_subcommand_from create' -l temperature -d 'Sampling temperature'
complete -c qwencloud -n '__fish_seen_subcommand_from chat; and __fish_seen_subcommand_from create' -l max-tokens  -d 'Output token budget'
complete -c qwencloud -n '__fish_seen_subcommand_from chat; and __fish_seen_subcommand_from create' -l stream      -d 'Stream the response as NDJSON'
complete -c qwencloud -n '__fish_seen_subcommand_from chat; and __fish_seen_subcommand_from create' -l thinking    -d 'Reveal the model reasoning'
complete -c qwencloud -n '__fish_seen_subcommand_from chat; and __fish_seen_subcommand_from create' -l no-thinking -d 'Hide the model reasoning'
complete -c qwencloud -n '__fish_seen_subcommand_from chat; and __fish_seen_subcommand_from create' -l image       -d 'Attach one image' -r
complete -c qwencloud -n '__fish_seen_subcommand_from chat; and __fish_seen_subcommand_from create' -l video       -d 'Attach one video' -r
complete -c qwencloud -n '__fish_seen_subcommand_from chat; and __fish_seen_subcommand_from create' -l request     -d 'Native request body passthrough'
complete -c qwencloud -n '__fish_seen_subcommand_from chat; and __fish_seen_subcommand_from create' -l api-key     -d 'API key for this invocation'
complete -c qwencloud -n '__fish_seen_subcommand_from chat; and __fish_seen_subcommand_from create' -l format      -d 'Output format' -a 'table json text'

# ── image subcommands ─────────────────────────────────────────────────────────
complete -c qwencloud -n '__fish_seen_subcommand_from image; and not __fish_seen_subcommand_from generate' -f
complete -c qwencloud -n '__fish_seen_subcommand_from image; and not __fish_seen_subcommand_from generate' -a generate -d 'Generate or edit an image'
complete -c qwencloud -n '__fish_seen_subcommand_from image; and __fish_seen_subcommand_from generate' -l model           -d 'Model to use'
complete -c qwencloud -n '__fish_seen_subcommand_from image; and __fish_seen_subcommand_from generate' -l size            -d 'Output image size, e.g. 1024*1024'
complete -c qwencloud -n '__fish_seen_subcommand_from image; and __fish_seen_subcommand_from generate' -l n               -d 'Number of images'
complete -c qwencloud -n '__fish_seen_subcommand_from image; and __fish_seen_subcommand_from generate' -l image           -d 'Source image to edit' -r
complete -c qwencloud -n '__fish_seen_subcommand_from image; and __fish_seen_subcommand_from generate' -l out             -d 'Output file or directory' -r
complete -c qwencloud -n '__fish_seen_subcommand_from image; and __fish_seen_subcommand_from generate' -l response-format -d 'Response format' -a 'url b64'
complete -c qwencloud -n '__fish_seen_subcommand_from image; and __fish_seen_subcommand_from generate' -l request         -d 'Native request body passthrough'
complete -c qwencloud -n '__fish_seen_subcommand_from image; and __fish_seen_subcommand_from generate' -l no-wait         -d 'Return the task id immediately'
complete -c qwencloud -n '__fish_seen_subcommand_from image; and __fish_seen_subcommand_from generate' -l timeout         -d 'Max seconds to wait'
complete -c qwencloud -n '__fish_seen_subcommand_from image; and __fish_seen_subcommand_from generate' -l api-key         -d 'API key for this invocation'
complete -c qwencloud -n '__fish_seen_subcommand_from image; and __fish_seen_subcommand_from generate' -l format          -d 'Output format' -a 'table json text'

# ── video subcommands ─────────────────────────────────────────────────────────
complete -c qwencloud -n '__fish_seen_subcommand_from video; and not __fish_seen_subcommand_from generate' -f
complete -c qwencloud -n '__fish_seen_subcommand_from video; and not __fish_seen_subcommand_from generate' -a generate -d 'Generate a video'
complete -c qwencloud -n '__fish_seen_subcommand_from video; and __fish_seen_subcommand_from generate' -l model   -d 'Model to use'
complete -c qwencloud -n '__fish_seen_subcommand_from video; and __fish_seen_subcommand_from generate' -l image   -d 'First-frame image (I2V)' -r
complete -c qwencloud -n '__fish_seen_subcommand_from video; and __fish_seen_subcommand_from generate' -l wait    -d 'Wait for the task to complete'
complete -c qwencloud -n '__fish_seen_subcommand_from video; and __fish_seen_subcommand_from generate' -l no-wait -d 'Return the task id immediately'
complete -c qwencloud -n '__fish_seen_subcommand_from video; and __fish_seen_subcommand_from generate' -l timeout -d 'Max seconds to wait'
complete -c qwencloud -n '__fish_seen_subcommand_from video; and __fish_seen_subcommand_from generate' -l out     -d 'Output file or directory' -r
complete -c qwencloud -n '__fish_seen_subcommand_from video; and __fish_seen_subcommand_from generate' -l request -d 'Native request body passthrough'
complete -c qwencloud -n '__fish_seen_subcommand_from video; and __fish_seen_subcommand_from generate' -l api-key -d 'API key for this invocation'
complete -c qwencloud -n '__fish_seen_subcommand_from video; and __fish_seen_subcommand_from generate' -l format  -d 'Output format' -a 'table json text'

# ── audio subcommands ─────────────────────────────────────────────────────────
complete -c qwencloud -n '__fish_seen_subcommand_from audio; and not __fish_seen_subcommand_from speech transcribe' -f
complete -c qwencloud -n '__fish_seen_subcommand_from audio; and not __fish_seen_subcommand_from speech transcribe' -a speech     -d 'Synthesize speech from text'
complete -c qwencloud -n '__fish_seen_subcommand_from audio; and not __fish_seen_subcommand_from speech transcribe' -a transcribe -d 'Transcribe audio to text'
complete -c qwencloud -n '__fish_seen_subcommand_from audio; and __fish_seen_subcommand_from speech' -l model   -d 'Model to use'
complete -c qwencloud -n '__fish_seen_subcommand_from audio; and __fish_seen_subcommand_from speech' -l voice   -d 'Voice id or name'
complete -c qwencloud -n '__fish_seen_subcommand_from audio; and __fish_seen_subcommand_from speech' -l out     -d 'Output file or directory' -r
complete -c qwencloud -n '__fish_seen_subcommand_from audio; and __fish_seen_subcommand_from speech' -l request -d 'Native request body passthrough'
complete -c qwencloud -n '__fish_seen_subcommand_from audio; and __fish_seen_subcommand_from speech' -l api-key -d 'API key for this invocation'
complete -c qwencloud -n '__fish_seen_subcommand_from audio; and __fish_seen_subcommand_from speech' -l format  -d 'Output format' -a 'table json text'
complete -c qwencloud -n '__fish_seen_subcommand_from audio; and __fish_seen_subcommand_from transcribe' -l model    -d 'Model to use'
complete -c qwencloud -n '__fish_seen_subcommand_from audio; and __fish_seen_subcommand_from transcribe' -l language -d 'Language hint' -a 'en zh'
complete -c qwencloud -n '__fish_seen_subcommand_from audio; and __fish_seen_subcommand_from transcribe' -l wait     -d 'Wait for the task to complete'
complete -c qwencloud -n '__fish_seen_subcommand_from audio; and __fish_seen_subcommand_from transcribe' -l no-wait  -d 'Return the task id immediately'
complete -c qwencloud -n '__fish_seen_subcommand_from audio; and __fish_seen_subcommand_from transcribe' -l timeout  -d 'Max seconds to wait'
complete -c qwencloud -n '__fish_seen_subcommand_from audio; and __fish_seen_subcommand_from transcribe' -l request  -d 'Native request body passthrough'
complete -c qwencloud -n '__fish_seen_subcommand_from audio; and __fish_seen_subcommand_from transcribe' -l api-key  -d 'API key for this invocation'
complete -c qwencloud -n '__fish_seen_subcommand_from audio; and __fish_seen_subcommand_from transcribe' -l format   -d 'Output format' -a 'table json text'

# ── task subcommands ──────────────────────────────────────────────────────────
complete -c qwencloud -n '__fish_seen_subcommand_from task; and not __fish_seen_subcommand_from get' -f
complete -c qwencloud -n '__fish_seen_subcommand_from task; and not __fish_seen_subcommand_from get' -a get -d 'Query an asynchronous task'
complete -c qwencloud -n '__fish_seen_subcommand_from task; and __fish_seen_subcommand_from get' -l api-key -d 'API key for this invocation'
complete -c qwencloud -n '__fish_seen_subcommand_from task; and __fish_seen_subcommand_from get' -l format  -d 'Output format' -a 'table json text'

function __qwencloud_addon_edition
  set -l edition all
  set -l expectEdition 0
  for token in (commandline -opc)
    if test $expectEdition -eq 1
      set edition $token
      set expectEdition 0
    end
    switch $token
      case --edition
        set expectEdition 1
      case '--edition=*'
        set edition (string sub -s 11 -- $token)
        set expectEdition 0
    end
  end
  echo $edition
end

# ── billing subcommands ──────────────────────────────────────────────────
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and not __fish_seen_subcommand_from limit summary overview total-due breakdown payg-breakdown payment-method' -a limit -d 'limit'
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from limit' -l format -a 'table json text'
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and not __fish_seen_subcommand_from limit summary overview total-due breakdown payg-breakdown payment-method' -a summary -d 'summary (deprecated; use overview)'
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from summary' -l from
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from summary' -l to
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from summary' -l charge-type -a 'all subscription payg'
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from summary' -l format -a 'table json text'
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and not __fish_seen_subcommand_from limit summary overview total-due breakdown payg-breakdown payment-method' -a overview -d 'overview'
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from overview' -l from
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from overview' -l to
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from overview' -l charge-type -a 'all subscription payg'
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from overview' -l format -a 'table json text'
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and not __fish_seen_subcommand_from limit summary overview total-due breakdown payg-breakdown payment-method' -a total-due -d 'total-due'
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from total-due' -l format -a 'table json text'
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and not __fish_seen_subcommand_from limit summary overview total-due breakdown payg-breakdown payment-method' -a breakdown -d 'breakdown (deprecated; use payg-breakdown)'
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from breakdown' -l group-by -a 'model api-key'
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from breakdown' -l granularity -a 'day month'
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from breakdown' -l from
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from breakdown' -l to
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from breakdown' -l period -a 'today yesterday week month last-month quarter year'
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from breakdown' -l charge-type -a 'all subscription payg'
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from breakdown' -l top
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from breakdown' -l format -a 'table json text'
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and not __fish_seen_subcommand_from limit summary overview total-due breakdown payg-breakdown payment-method' -a payg-breakdown -d 'payg-breakdown'
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from payg-breakdown' -l granularity -a 'month day'
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from payg-breakdown' -l from
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from payg-breakdown' -l to
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from payg-breakdown' -l service
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from payg-breakdown' -l model
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from payg-breakdown' -l api-key-id
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from payg-breakdown' -l workspace-id
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from payg-breakdown' -l fee-type
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from payg-breakdown' -l list-filter-values -d 'List account filter values' -r -a 'service model api-key production-step fee-type'
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from payg-breakdown' -l production-step -r
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from payg-breakdown' -l page
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from payg-breakdown' -l page-size
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from payg-breakdown' -l format -a 'table json text'

complete -c qwencloud -n '__fish_seen_subcommand_from billing; and not __fish_seen_subcommand_from limit summary overview total-due breakdown payg-breakdown payment-method' -a payment-method -d 'Manage payment methods'
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from payment-method; and not __fish_seen_subcommand_from bind list' -f
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from payment-method; and not __fish_seen_subcommand_from bind list' -a bind -d 'Open payment method management'
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from payment-method; and not __fish_seen_subcommand_from bind list' -a list -d 'List payment methods'
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from payment-method; and __fish_seen_subcommand_from bind list' -l format -r -a 'table json text'
complete -c qwencloud -n '__fish_seen_subcommand_from billing; and __fish_seen_subcommand_from payment-method' -s h -l help -d 'Show help'

# ── docs subcommands ─────────────────────────────────────────────────────
complete -c qwencloud -n '__fish_seen_subcommand_from docs; and not __fish_seen_subcommand_from search view' -f
complete -c qwencloud -n '__fish_seen_subcommand_from docs; and not __fish_seen_subcommand_from search view' -a search -d 'Search documentation'
complete -c qwencloud -n '__fish_seen_subcommand_from docs; and not __fish_seen_subcommand_from search view' -a view   -d 'View a docs page'
complete -c qwencloud -n '__fish_seen_subcommand_from docs; and __fish_seen_subcommand_from search' -l limit    -d 'Result limit'
complete -c qwencloud -n '__fish_seen_subcommand_from docs; and __fish_seen_subcommand_from search' -l page     -d 'Page number'
complete -c qwencloud -n '__fish_seen_subcommand_from docs; and __fish_seen_subcommand_from search' -l language -d 'Language' -a 'en zh'
complete -c qwencloud -n '__fish_seen_subcommand_from docs; and __fish_seen_subcommand_from search' -l view     -d 'View result by index'
complete -c qwencloud -n '__fish_seen_subcommand_from docs; and __fish_seen_subcommand_from search' -l format   -d 'Output format' -a 'table json text'

# ── auth subcommands ──────────────────────────────────────────────────────────
complete -c qwencloud -n '__fish_seen_subcommand_from auth; and not __fish_seen_subcommand_from login logout status' -f
complete -c qwencloud -n '__fish_seen_subcommand_from auth; and not __fish_seen_subcommand_from login logout status' -a login   -d 'Login via Device Flow'
complete -c qwencloud -n '__fish_seen_subcommand_from auth; and not __fish_seen_subcommand_from login logout status' -a logout  -d 'Remove credentials'
complete -c qwencloud -n '__fish_seen_subcommand_from auth; and not __fish_seen_subcommand_from login logout status' -a status  -d 'Auth status'

# ── models subcommands ────────────────────────────────────────────────────────
complete -c qwencloud -n '__fish_seen_subcommand_from models; and not __fish_seen_subcommand_from list info search' -f
complete -c qwencloud -n '__fish_seen_subcommand_from models; and not __fish_seen_subcommand_from list info search' -a list   -d 'List models'
complete -c qwencloud -n '__fish_seen_subcommand_from models; and not __fish_seen_subcommand_from list info search' -a info   -d 'Model details'
complete -c qwencloud -n '__fish_seen_subcommand_from models; and not __fish_seen_subcommand_from list info search' -a search -d 'Search models'

complete -c qwencloud -n '__fish_seen_subcommand_from models; and __fish_seen_subcommand_from list'   -l input      -d 'Input modality'   -a 'text image audio video'
complete -c qwencloud -n '__fish_seen_subcommand_from models; and __fish_seen_subcommand_from list'   -l output     -d 'Output modality'  -a 'text image audio video'
complete -c qwencloud -n '__fish_seen_subcommand_from models; and __fish_seen_subcommand_from list'   -l all        -d 'Show all models'
complete -c qwencloud -n '__fish_seen_subcommand_from models; and __fish_seen_subcommand_from list'   -l free-tier  -d 'Free tier only'
complete -c qwencloud -n '__fish_seen_subcommand_from models; and __fish_seen_subcommand_from list'   -l page      -d 'Page number'
complete -c qwencloud -n '__fish_seen_subcommand_from models; and __fish_seen_subcommand_from list'   -l per-page  -d 'Models per page'
complete -c qwencloud -n '__fish_seen_subcommand_from models; and __fish_seen_subcommand_from list'   -l verbose   -d 'Include extended details'
complete -c qwencloud -n '__fish_seen_subcommand_from info'    -l model    -d 'Model ID'
complete -c qwencloud -n '__fish_seen_subcommand_from info'    -l format   -d 'Output format' -a 'table json text'
complete -c qwencloud -n '__fish_seen_subcommand_from search' -l page      -d 'Page number'
complete -c qwencloud -n '__fish_seen_subcommand_from search' -l per-page  -d 'Models per page'
complete -c qwencloud -n '__fish_seen_subcommand_from search' -l all       -d 'Return all results'

# ── usage subcommands ─────────────────────────────────────────────────────────
complete -c qwencloud -n '__qwencloud_seen_path usage; and not __fish_seen_subcommand_from summary breakdown free-tier payg logs' -f -a summary -d 'PAYG and Token Plan consumed usage'
complete -c qwencloud -n '__qwencloud_seen_path usage; and not __fish_seen_subcommand_from summary breakdown free-tier payg logs' -f -a breakdown -d 'Consumption by model and time'
complete -c qwencloud -n '__qwencloud_seen_path usage; and not __fish_seen_subcommand_from summary breakdown free-tier payg logs' -f -a free-tier -d 'Migration guidance for benefit quota'
complete -c qwencloud -n '__qwencloud_seen_path usage; and not __fish_seen_subcommand_from summary breakdown free-tier payg logs' -f -a payg -d 'Pay-as-you-go usage'
complete -c qwencloud -n '__qwencloud_seen_path usage; and not __fish_seen_subcommand_from summary breakdown free-tier payg logs' -f -a logs -d 'Browse call logs'
complete -c qwencloud -n '__qwencloud_seen_path usage summary' -f
complete -c qwencloud -n '__qwencloud_seen_path usage summary' -s h -l help -d 'Show help'
complete -c qwencloud -n '__qwencloud_seen_path usage summary' -l format -r -d 'Output format' -a 'table json text auto'
complete -c qwencloud -n '__qwencloud_seen_path usage summary' -l from -r -d 'Start date or RFC3339 timestamp'
complete -c qwencloud -n '__qwencloud_seen_path usage summary' -l to -r -d 'End date or RFC3339 timestamp'
complete -c qwencloud -n '__qwencloud_seen_path usage summary' -l period -r -d 'Period preset' -a '${USAGE_PERIODS.join(' ')}'
complete -c qwencloud -n '__qwencloud_seen_path usage summary' -l workspace -r -d 'Workspace ID'
complete -c qwencloud -n '__qwencloud_seen_path usage payg' -f
complete -c qwencloud -n '__qwencloud_seen_path usage payg' -s h -l help -d 'Show help'
complete -c qwencloud -n '__qwencloud_seen_path usage payg' -l format -r -d 'Output format' -a 'table json text auto'
complete -c qwencloud -n '__qwencloud_seen_path usage payg' -l from -r -d 'Start date or RFC3339 timestamp'
complete -c qwencloud -n '__qwencloud_seen_path usage payg' -l to -r -d 'End date or RFC3339 timestamp'
complete -c qwencloud -n '__qwencloud_seen_path usage payg' -l period -r -d 'Period preset' -a '${USAGE_PERIODS.join(' ')}'
complete -c qwencloud -n '__qwencloud_seen_path usage payg' -l workspace -r -d 'Workspace ID'
complete -c qwencloud -n '__qwencloud_seen_path usage payg' -l model -r -d 'Model ID; repeat for multiple models'
complete -c qwencloud -n '__qwencloud_seen_path usage payg' -l days -r -d 'Days to look back'
complete -c qwencloud -n '__qwencloud_seen_path usage payg' -l page -r -d 'Page number'
complete -c qwencloud -n '__qwencloud_seen_path usage payg' -l page-size -r -d 'Page size' -a '${USAGE_PAYG_PAGE_SIZES.join(' ')}'
complete -c qwencloud -n '__qwencloud_seen_path usage payg' -l sort-field -r -d 'Sort field' -a 'callCount callSuccessCount'
complete -c qwencloud -n '__qwencloud_seen_path usage payg' -l sort-order -r -d 'Sort direction' -a 'asc desc none'
complete -c qwencloud -n '__qwencloud_seen_path usage breakdown' -f
complete -c qwencloud -n '__qwencloud_seen_path usage breakdown' -s h -l help -d 'Show help'
complete -c qwencloud -n '__qwencloud_seen_path usage breakdown' -l format -r -d 'Output format' -a 'table json text auto'
complete -c qwencloud -n '__qwencloud_seen_path usage breakdown' -l from -r -d 'Start date or RFC3339 timestamp'
complete -c qwencloud -n '__qwencloud_seen_path usage breakdown' -l to -r -d 'End date or RFC3339 timestamp'
complete -c qwencloud -n '__qwencloud_seen_path usage breakdown' -l period -r -d 'Period preset' -a '${USAGE_PERIODS.join(' ')}'
complete -c qwencloud -n '__qwencloud_seen_path usage breakdown' -l workspace -r -d 'Workspace ID'
complete -c qwencloud -n '__qwencloud_seen_path usage breakdown' -l model -r -d 'Model ID (required)'
complete -c qwencloud -n '__qwencloud_seen_path usage breakdown' -l days -r -d 'Days to look back'
complete -c qwencloud -n '__qwencloud_seen_path usage breakdown' -l granularity -r -d 'Time granularity' -a 'minute hour day'
complete -c qwencloud -n '__qwencloud_seen_path usage logs' -f
complete -c qwencloud -n '__qwencloud_seen_path usage logs' -s h -l help -d 'Show help'
complete -c qwencloud -n '__qwencloud_seen_path usage logs' -l format -r -d 'Output format' -a 'table json text auto'
complete -c qwencloud -n '__qwencloud_seen_path usage logs' -l from -r -d 'Start date or RFC3339 timestamp'
complete -c qwencloud -n '__qwencloud_seen_path usage logs' -l to -r -d 'End date or RFC3339 timestamp'
complete -c qwencloud -n '__qwencloud_seen_path usage logs' -l period -r -d 'Period preset' -a '${USAGE_LOG_PERIODS.join(' ')}'
complete -c qwencloud -n '__qwencloud_seen_path usage logs' -l workspace -r -d 'Workspace ID'
complete -c qwencloud -n '__qwencloud_seen_path usage logs' -l model -r -d 'Model ID; repeat for multiple models'
complete -c qwencloud -n '__qwencloud_seen_path usage logs' -l page -r -d 'Page number'
complete -c qwencloud -n '__qwencloud_seen_path usage logs' -l page-size -r -d 'Page size (1-50)'
complete -c qwencloud -n '__qwencloud_seen_path usage logs' -l status -r -d 'Status filter; repeat for multiple statuses' -a '0 2xx 4xx 5xx'
complete -c qwencloud -n '__qwencloud_seen_path usage logs' -l request-id -r -d 'Request ID'
complete -c qwencloud -n '__qwencloud_seen_path usage free-tier' -f
complete -c qwencloud -n '__qwencloud_seen_path usage free-tier' -s h -l help -d 'Show help'
complete -c qwencloud -n '__qwencloud_seen_path usage free-tier' -l format -r -d 'Output format' -a 'table json text auto'

# ── config subcommands ────────────────────────────────────────────────────────
complete -c qwencloud -n '__fish_seen_subcommand_from config; and not __fish_seen_subcommand_from list get set unset' -f
complete -c qwencloud -n '__fish_seen_subcommand_from config; and not __fish_seen_subcommand_from list get set unset' -a list  -d 'List config'
complete -c qwencloud -n '__fish_seen_subcommand_from config; and not __fish_seen_subcommand_from list get set unset' -a get   -d 'Get a value'
complete -c qwencloud -n '__fish_seen_subcommand_from config; and not __fish_seen_subcommand_from list get set unset' -a set   -d 'Set a value'
complete -c qwencloud -n '__fish_seen_subcommand_from config; and not __fish_seen_subcommand_from list get set unset' -a unset -d 'Remove a value'
complete -c qwencloud -n '__fish_seen_subcommand_from config; and __fish_seen_subcommand_from list get set unset' -l format -d 'Output format' -a 'table json text'

# ── completion subcommands ────────────────────────────────────────────────────
complete -c qwencloud -n '__fish_seen_subcommand_from completion; and not __fish_seen_subcommand_from install generate' -f
complete -c qwencloud -n '__fish_seen_subcommand_from completion; and not __fish_seen_subcommand_from install generate' -a install  -d 'Install tab completion'
complete -c qwencloud -n '__fish_seen_subcommand_from completion; and not __fish_seen_subcommand_from install generate' -a generate -d 'Print completion script'
complete -c qwencloud -n '__fish_seen_subcommand_from install generate' -l shell -d 'Shell type' -a 'bash zsh fish'

# ── subscription subcommands ─────────────────────────────────────────────────
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and not __fish_seen_subcommand_from status orders tokenplan' -f
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and not __fish_seen_subcommand_from status orders tokenplan' -a status    -d 'Subscription status'
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and not __fish_seen_subcommand_from status orders tokenplan' -a orders    -d 'Subscription orders'
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and not __fish_seen_subcommand_from status orders tokenplan' -a tokenplan -d 'Token plan management'
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from status' -l plan   -d 'Plan type' -a 'token coding'
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from status' -l format -d 'Output format' -a 'table json text'
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from orders' -l from          -d 'Start date'
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from orders' -l to            -d 'End date'
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from orders' -l type          -d 'Order type' -a 'purchase renew upgrade refund'
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from orders' -l page          -d 'Page number'
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from orders' -l page-size     -d 'Page size'
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from orders' -l format        -d 'Output format' -a 'table json text'
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from tokenplan; and not __fish_seen_subcommand_from list status seats addons' -a 'list status seats addons'
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from tokenplan; and __fish_seen_subcommand_from list status; and not __fish_seen_subcommand_from addons' -l edition -d 'Edition' -a 'individual team all'
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from tokenplan; and __fish_seen_subcommand_from list; and not __fish_seen_subcommand_from addons' -l billing-cycle -d 'Billing cycle' -a 'monthly quarterly yearly'
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from tokenplan; and __fish_seen_subcommand_from list; and not __fish_seen_subcommand_from addons' -l include-models -d 'Include supported models'
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from tokenplan; and __fish_seen_subcommand_from list' -l format -d 'Output format' -a 'table json text'
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from tokenplan; and __fish_seen_subcommand_from status' -l format    -d 'Output format' -a 'table json text'
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from tokenplan; and __fish_seen_subcommand_from seats' -l seat-type -d 'Seat type' -a 'standard pro max'
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from tokenplan; and __fish_seen_subcommand_from seats' -l status -d 'Seat status' -a 'active expired refunded all'
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from tokenplan; and __fish_seen_subcommand_from seats' -l page      -d 'Page number'
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from tokenplan; and __fish_seen_subcommand_from seats' -l page-size -d 'Page size'
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from tokenplan; and __fish_seen_subcommand_from seats' -l format    -d 'Output format' -a 'table json text'

complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from orders' -l order-id
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from orders' -l payment-status -a 'paid unpaid canceled'
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from orders' -l detail
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from tokenplan; and __fish_seen_subcommand_from seats' -l assignment -a 'assigned unassigned'
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from tokenplan; and __fish_seen_subcommand_from seats' -l member-id
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from tokenplan; and __fish_seen_subcommand_from addons; and not __fish_seen_subcommand_from list' -a list
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from tokenplan; and __fish_seen_subcommand_from addons; and __fish_seen_subcommand_from list' -l edition -a 'individual team'
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from tokenplan; and __fish_seen_subcommand_from addons; and __fish_seen_subcommand_from list' -l addon-id
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from tokenplan; and __fish_seen_subcommand_from addons; and __fish_seen_subcommand_from list' -l page
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from tokenplan; and __fish_seen_subcommand_from addons; and __fish_seen_subcommand_from list' -l page-size
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from tokenplan; and __fish_seen_subcommand_from addons; and __fish_seen_subcommand_from list' -l format -a 'table json text'
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from tokenplan; and __fish_seen_subcommand_from addons; and __fish_seen_subcommand_from list' -l status -a all
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from tokenplan; and __fish_seen_subcommand_from addons; and test (__qwencloud_addon_edition) = individual' -l status -a 'active'
complete -c qwencloud -n '__fish_seen_subcommand_from subscription; and __fish_seen_subcommand_from tokenplan; and __fish_seen_subcommand_from addons; and test (__qwencloud_addon_edition) = team' -l status -a 'active expired refunded'

# ── support subcommands ──────────────────────────────────────────────────────
complete -c qwencloud -n '__fish_seen_subcommand_from support; and not __fish_seen_subcommand_from list view create close reply rate' -f
complete -c qwencloud -n '__fish_seen_subcommand_from support; and not __fish_seen_subcommand_from list view create close reply rate' -a list    -d 'List tickets'
complete -c qwencloud -n '__fish_seen_subcommand_from support; and not __fish_seen_subcommand_from list view create close reply rate' -a view    -d 'View ticket'
complete -c qwencloud -n '__fish_seen_subcommand_from support; and not __fish_seen_subcommand_from list view create close reply rate' -a create  -d 'Create ticket'
complete -c qwencloud -n '__fish_seen_subcommand_from support; and not __fish_seen_subcommand_from list view create close reply rate' -a close   -d 'Close ticket'
complete -c qwencloud -n '__fish_seen_subcommand_from support; and not __fish_seen_subcommand_from list view create close reply rate' -a reply   -d 'Reply to ticket'
complete -c qwencloud -n '__fish_seen_subcommand_from support; and not __fish_seen_subcommand_from list view create close reply rate' -a rate    -d 'Rate ticket'
complete -c qwencloud -n '__fish_seen_subcommand_from support; and __fish_seen_subcommand_from list' -l page      -d 'Page number'
complete -c qwencloud -n '__fish_seen_subcommand_from support; and __fish_seen_subcommand_from list' -l page-size -d 'Page size'
complete -c qwencloud -n '__fish_seen_subcommand_from support; and __fish_seen_subcommand_from list view create close reply rate' -l format -d 'Output format' -a 'table json text'
complete -c qwencloud -n '__fish_seen_subcommand_from support; and __fish_seen_subcommand_from close' -l yes     -d 'Skip confirmation'
complete -c qwencloud -n '__fish_seen_subcommand_from support; and __fish_seen_subcommand_from reply'         -l message -d 'Reply message'
complete -c qwencloud -n '__fish_seen_subcommand_from support; and __fish_seen_subcommand_from rate'          -l rating  -d 'Rating'
complete -c qwencloud -n '__fish_seen_subcommand_from support; and __fish_seen_subcommand_from rate'          -l comment -d 'Comment'

# ── workspace subcommands ────────────────────────────────────────────────────
complete -c qwencloud -n '__fish_seen_subcommand_from workspace; and not __fish_seen_subcommand_from list limit' -f
complete -c qwencloud -n '__fish_seen_subcommand_from workspace; and not __fish_seen_subcommand_from list limit' -a list  -d 'List workspaces'
complete -c qwencloud -n '__fish_seen_subcommand_from workspace; and not __fish_seen_subcommand_from list limit' -a limit -d 'View workspace limits'
complete -c qwencloud -n '__fish_seen_subcommand_from workspace; and __fish_seen_subcommand_from list limit' -l format -d 'Output format' -a 'table json text'


# ── update options ───────────────────────────────────────────────────────────
complete -c qwencloud -n '__fish_seen_subcommand_from update' -a '' -d ''

# ── docs view ────────────────────────────────────────────────────────────────
complete -c qwencloud -n '__fish_seen_subcommand_from docs; and __fish_seen_subcommand_from view' -l format -d 'Output format' -a 'table json text'

# ── auth options ─────────────────────────────────────────────────────────────
complete -c qwencloud -n '__fish_seen_subcommand_from login'  -l format    -d 'Output format' -a 'table json text'
complete -c qwencloud -n '__fish_seen_subcommand_from login'  -l init-only -d 'Output device code and exit'
complete -c qwencloud -n '__fish_seen_subcommand_from login'  -l complete  -d 'Resume pending login session'
complete -c qwencloud -n '__fish_seen_subcommand_from login'  -l timeout   -d 'Polling timeout in seconds'
complete -c qwencloud -n '__fish_seen_subcommand_from logout' -l format -d 'Output format' -a 'table json text'
complete -c qwencloud -n '__fish_seen_subcommand_from status' -l format -d 'Output format' -a 'table json text'

# ── doctor options ───────────────────────────────────────────────────────────
complete -c qwencloud -n '__fish_seen_subcommand_from doctor' -l format -d 'Output format' -a 'table json text'

# ── version options ──────────────────────────────────────────────────────────
complete -c qwencloud -n '__fish_seen_subcommand_from version' -l check -d 'Check for updates'

# ── models list format (missing from above) ──────────────────────────────────
complete -c qwencloud -n '__fish_seen_subcommand_from models; and __fish_seen_subcommand_from list'   -l format    -d 'Output format' -a 'table json text'

# ── Global options ────────────────────────────────────────────────────────────
complete -c qwencloud -l format -d 'Output format' -a 'table json text'
complete -c qwencloud -s h -l help    -d 'Show help'
complete -c qwencloud -s v -l version -d 'Show version'
`;
}

function generateCompletion(shell: ShellType): string {
  switch (shell) {
    case 'zsh':
      return generateZshCompletion();
    case 'bash':
      return generateBashCompletion();
    case 'fish':
      return generateFishCompletion();
  }
}

export function registerCompletionCommand(program: Command): void {
  const completion = program.command('completion').description('Install shell tab completion');

  completion
    .command('install')
    .description('Install tab completion for your shell')
    .option('--shell <shell>', 'Shell type: bash, zsh, fish')
    .action((opts) => {
      const shell = (opts.shell as ShellType) ?? detectShell();
      if (!shell) {
        console.error('Error: Unable to detect shell. Use --shell <bash|zsh|fish>');
        process.exit(1);
      }

      if (!['zsh', 'bash', 'fish'].includes(shell)) {
        console.error(`Error: Unsupported shell '${shell}'. Supported: bash, zsh, fish`);
        process.exit(1);
      }

      console.log(`Detected shell: ${shell}`);

      const rcPath = getShellRcPath(shell);

      // Check if already installed
      if (existsSync(rcPath)) {
        const content = readFileSync(rcPath, 'utf-8');
        if (content.includes('qwencloud completion generate')) {
          console.log(
            `${theme.success(theme.symbols.pass)}  Completion already installed in ${rcPath}`,
          );
          return;
        }
      }

      const completionLine = getCompletionLine(shell);
      try {
        // Shells like fish keep their rc file under a nested config directory
        // (~/.config/fish) that may not exist yet on a fresh setup; create it
        // so the append does not fail with ENOENT.
        mkdirSync(dirname(rcPath), { recursive: true });
        appendFileSync(rcPath, completionLine);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        console.error(`Error: Failed to write completion config to ${rcPath}: ${reason}`);
        process.exit(1);
      }

      const sourceCmd = getSourceCommand(shell);
      console.log(
        `${theme.success(theme.symbols.pass)}  Done! Restart your terminal or run: ${sourceCmd}`,
      );
    });

  completion
    .command('generate')
    .description('Generate completion script')
    .option('--shell <shell>', 'Shell type: bash, zsh, fish')
    .action((opts) => {
      const shell = (opts.shell as ShellType) ?? detectShell();
      if (!shell) {
        console.error('Error: Unable to detect shell. Use --shell <bash|zsh|fish>');
        process.exit(1);
      }

      if (!['zsh', 'bash', 'fish'].includes(shell)) {
        console.error(`Error: Unsupported shell '${shell}'. Supported: bash, zsh, fish`);
        process.exit(1);
      }

      process.stdout.write(generateCompletion(shell));
    });

  completion.action(() => {
    completion.outputHelp();
    process.stdout.write('\n');
  });
}
