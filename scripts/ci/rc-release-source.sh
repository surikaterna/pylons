#!/bin/sh

reject_source() {
  printf 'RC source preflight failed: %s\n' "$1" >&2
  exit 1
}

check_clean_checkout() {
  test "$(pwd -P)" = "$(git rev-parse --show-toplevel)" || reject_source 'not the checkout root'
  test "$(git rev-parse --verify HEAD)" = "$1" || reject_source 'checkout HEAD does not equal the event SHA'
  status=$(git status --porcelain --untracked-files=all) || reject_source 'cannot inspect checkout status'
  test -z "$status" || reject_source 'checkout is dirty'
}

check_event_source() {
  case "$1:$2" in
    pull_request:develop) test -z "$4" || reject_source 'PR rehearsal cannot use a manual approval' ;;
    workflow_dispatch:refs/heads/develop)
      test "$3" = "$4" || reject_source 'approved_sha does not equal the develop event SHA'
      ;;
    *) reject_source 'expected a PR into develop or a manual dispatch on develop' ;;
  esac
  test "${#3}" -eq 40 || reject_source 'expected a full 40-character event SHA'
  case "$3" in *[!0-9a-f]*) reject_source 'expected a lowercase hexadecimal event SHA' ;; esac
  check_clean_checkout "$3"
}

require_upload_source() {
  test "$1:$2" = workflow_dispatch:refs/heads/develop || reject_source 'upload requires a manual develop dispatch'
  check_event_source "$@"
}

check_publish_request() {
  case "$1" in
    false) return 0 ;;
    true) ;;
    *) reject_source 'publish request must be true or false' ;;
  esac
  test "$2:$3:$4" = 'workflow_dispatch:surikaterna/pylons:1' ||
    reject_source 'publish requires a fresh manual dispatch in the canonical repository'
  test "$5" != 0.1.0-rc.0 ||
    reject_source 'immutable RC0 is already published; approve a new RC and required repository metadata separately'
}
