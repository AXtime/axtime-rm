#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# Builds and runs the fake timer's host tests with the computer's C++ compiler (g++ or clang++).
set -e
dir=$(cd "$(dirname "$0")/.." && pwd)
out="${TMPDIR:-/tmp}/fake-timer-host-test"
"${CXX:-c++}" -std=c++17 -Wall -Wextra -Werror -I "$dir/fake_timer" \
  "$dir/test/host_test.cpp" "$dir/fake_timer/timer_core.cpp" -o "$out"
"$out"
