// Copyright (C) 2026 MYDCT
//
// Negative control for scripts/verify-quint.mjs. Never part of the real
// specification set: the runner only globs docs/verification/quint/*.qnt, so
// this file lives one directory down and is used exclusively to prove that the
// invariant checker reports a violation instead of passing everything.
//
// `invNeverReached` is true at init (x == 0) and false after the first step.

module known_bad {

  var x: int

  action init = x' = 0

  action step = x' = x + 1

  val invNeverReached = x < 1
}
