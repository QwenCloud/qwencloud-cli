import {
  BENEFIT_CHILDREN,
  BENEFIT_FLAGS,
  BENEFIT_FORMAT_VALUES,
  BENEFIT_VALUES,
} from './metadata.js';

export function benefitShellBlock(shell: 'bash' | 'zsh'): string {
  const current = shell === 'bash' ? '$COMP_CWORD' : '$CURRENT';
  const index = shell === 'bash' ? 1 : 2;
  const token = shell === 'bash' ? '${COMP_WORDS[$benefit_i]}' : '${words[$benefit_i]}';
  const skipEquals =
    shell === 'bash'
      ? `
          if [ "$benefit_i" -lt "${current}" ] && [ "${token}" = '=' ]; then
            benefit_i=$((benefit_i + 1))
          fi`
      : '';
  const childCases = Object.entries(BENEFIT_CHILDREN)
    .flatMap(([path, children]) =>
      children.map((child) => `      '${path}/${child}') benefit_key='${path} ${child}' ;;`),
    )
    .join('\n');
  const valueCases = Object.entries(BENEFIT_VALUES)
    .flatMap(([path, flags]) =>
      Object.entries(flags).map(
        ([flag, values]) => `      '${path}|${flag}') benefit_choices='${values.join(' ')}' ;;`,
      ),
    )
    .join('\n');
  const paths = [...new Set([...Object.keys(BENEFIT_CHILDREN), ...Object.keys(BENEFIT_FLAGS)])];
  const pathCases = paths
    .map(
      (path) =>
        `      '${path}') benefit_choices='${[...(BENEFIT_CHILDREN[path] ?? []), ...(BENEFIT_FLAGS[path] ?? []), '--help'].join(' ')}' ;;`,
    )
    .join('\n');
  const formats = BENEFIT_FORMAT_VALUES.join('|');
  return `local benefit_key='' benefit_i=${index} benefit_choices='' benefit_word
  while [ "$benefit_i" -lt "${current}" ]; do
    benefit_word="${token}"
    case "$benefit_word" in
      --format)
        benefit_i=$((benefit_i + 1))${skipEquals}
        if [ "$benefit_i" -ge "${current}" ]; then break; fi
        case "${token}" in ${formats}) ;; *) break ;; esac
        ;;
      --format=*)
        case "\${benefit_word#--format=}" in ${formats}) ;; *) break ;; esac
        ;;
      *)
        case "$benefit_key/$benefit_word" in
          '/benefit') benefit_key=benefit ;;
${childCases}
          *) break ;;
        esac
        ;;
    esac
    benefit_i=$((benefit_i + 1))
  done
  if [ -n "$benefit_key" ]; then
    case "$benefit_key" in
${pathCases}
    esac
    if [ "$benefit_key" = 'benefit free-tier free-quota-only set' ]; then
      if [ "$benefit_i" -eq "${current}" ]; then benefit_choices='on off --help'; fi
      while [ "$benefit_i" -lt "${current}" ]; do
        benefit_word="${token}"
        case "\${benefit_word%%=*}" in
          --model|--all) benefit_choices='--confirm --format --help'; break ;;
          --models) benefit_choices='--models --confirm --format --help' ;;
        esac
        benefit_i=$((benefit_i + 1))
      done
      case "$prev" in
        --model|--models) benefit_choices='' ;;
      esac
    fi
    case "$benefit_key|$prev" in
${valueCases}
      *'|--format') benefit_choices='${BENEFIT_FORMAT_VALUES.join(' ')}' ;;
    esac
    ${shell === 'bash' ? 'COMPREPLY=( $(compgen -W "$benefit_choices" -- "$cur") ); return 0' : 'local -a benefit_items; benefit_items=(${=benefit_choices}); compadd -- $benefit_items; return'}
  fi`;
}

export function benefitFishCompletion(): string {
  const lines = [
    'function __qwencloud_benefit_path',
    '  set -l words (commandline -opc)',
    '  set -e words[1]',
    '  set -l tokens',
    '  set -l i 1',
    '  while test $i -le (count $words)',
    '    set -l word $words[$i]',
    '    set -l next (math $i + 1)',
    `    if test "$word" = --format; and contains -- "$words[$next]" ${BENEFIT_FORMAT_VALUES.join(' ')}`,
    '      set i (math $i + 2)',
    '      continue',
    '    end',
    '    if string match -q -- "--format=*" "$word"',
    '      set -l value (string replace -- "--format=" "" "$word")',
    `      if contains -- "$value" ${BENEFIT_FORMAT_VALUES.join(' ')}`,
    '        set i $next',
    '        continue',
    '      end',
    '    end',
    '    set -a tokens "$word"',
    '    set i $next',
    '  end',
    '  set -l expected (string split " " -- $argv[1])',
    '  set -l n (count $expected)',
    '  test (count $tokens) -ge $n; or return 1',
    '  test (string join " " -- $tokens[1..$n]) = "$argv[1]"; or return 1',
    '  set -l next (math $n + 1)',
    '  not contains -- $tokens[$next] free-tier coupon free-quota-only status set',
    'end',
    "complete -c qwencloud -n 'not __fish_seen_subcommand_from auth benefit chat image video audio task billing completion config docs doctor models subscription support usage version workspace update' -a benefit -d 'View account benefits'",
  ];
  for (const [path, children] of Object.entries(BENEFIT_CHILDREN))
    for (const child of children)
      lines.push(`complete -c qwencloud -n '__qwencloud_benefit_path "${path}"' -a '${child}'`);
  for (const [path, flags] of Object.entries(BENEFIT_FLAGS))
    for (const flag of flags) {
      const scopeGuard =
        path.endsWith(' set') && ['--model', '--models', '--all'].includes(flag)
          ? `; and not __fish_seen_argument -l model -l all${flag === '--models' ? '' : ' -l models'}`
          : '';
      const values =
        BENEFIT_VALUES[path]?.[flag] ??
        (flag === '--format' ? ['auto', 'table', 'text', 'json'] : []);
      const requires = !['--all', '--confirm'].includes(flag) ? ' -r' : '';
      lines.push(
        `complete -c qwencloud -n '__qwencloud_benefit_path "${path}"${scopeGuard}' -l ${flag.slice(2)}${requires}${values.length ? ` -a '${values.join(' ')}'` : ''}`,
      );
    }
  lines.push(
    "complete -c qwencloud -n '__qwencloud_benefit_path \"benefit free-tier free-quota-only set\"; and not __fish_seen_subcommand_from on off' -a 'on off'",
  );
  return lines.join('\n');
}
