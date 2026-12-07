# Every command typed in an interactive bash on a worker machine goes to the journal (CWA-8l:
# "yes but also log typed commands"), one line each, tagged worker-shell, with the login session
# number from shell-session's "shell opened" line (the kernel keeps it across sudo). Read them
# with `journalctl -t worker-shell`. A developer is root (CWA-8k), so this records what the
# shell is asked to run; it is not a barrier against someone who turns it off.
if [ -n "${BASH_VERSION:-}" ] && [[ $- == *i* ]] && [ -z "${WORKER_SHELL_LOGGING:-}" ]; then
  WORKER_SHELL_LOGGING=1
  # Every command becomes a new history entry, repeats and ones starting with a space included
  # (Fedora's /etc/profile sets ignoredups): an unchanged entry number means nothing was typed.
  HISTCONTROL=''
  HISTIGNORE=''
  readonly HISTCONTROL HISTIGNORE
  __worker_shell_last=''
  __worker_shell_log() {
    local entry number command
    entry="$(HISTTIMEFORMAT='' builtin history 1)"
    number="${entry%%[^ 0-9]*}"
    number="${number// /}"
    command="${entry#*[0-9]  }"
    if [ -n "$number" ] && [ "$number" != "$__worker_shell_last" ]; then
      __worker_shell_last="$number"
      logger -t worker-shell -p authpriv.notice -- \
        "session $(cat /proc/self/sessionid 2>/dev/null) $(id -un) in $PWD: $command"
    fi
  }
  # The first prompt shows no command yet.
  __worker_shell_last="$(HISTTIMEFORMAT='' builtin history 1 | sed 's/^ *\([0-9]*\).*/\1/')"
  PROMPT_COMMAND="__worker_shell_log${PROMPT_COMMAND:+; $PROMPT_COMMAND}"
  readonly PROMPT_COMMAND
fi
