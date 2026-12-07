#!/bin/sh

launch_detached() {
  platform="$1"
  shift
  if [ "$platform" != macos ] && command -v setsid >/dev/null 2>&1; then
    exec setsid -f "$@" >/dev/null 2>&1 </dev/null
  fi
  nohup "$@" >/dev/null 2>&1 </dev/null &
}

action="$1"
shift

case "$action" in
  status|do)
    HERDR_APP_HOME="$1"
    export HERDR_APP_HOME
    shift
    exec herdr-app "$action" "$@"
    ;;
  focus)
    if command -v hyprctl >/dev/null 2>&1; then
      hyprctl dispatch focuswindow "title:^Herdr Canvas" >/dev/null 2>&1 || true
    fi
    ;;
  launch)
    HERDR_APP_HOME="$1"
    export HERDR_APP_HOME
    launch_detached "${2-}" herdr-app
    ;;
  open-directory)
    [ -e "$1" ] || exit 2
    launch_detached linux xdg-open "$1"
    ;;
  *)
    exit 2
    ;;
esac
