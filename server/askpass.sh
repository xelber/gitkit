#!/bin/sh
# GIT_ASKPASS helper: git asks for a user name, then a password. GitKit passes both in the environment.
case "$1" in
  Username*) printf "%s\n" "$GITKIT_GIT_USER" ;;
  *) printf "%s\n" "$GITKIT_GIT_PASS" ;;
esac
