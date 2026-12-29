// Tells problems a user can act on, shown as one line, from bugs, shown with their stack.
class SidegraftError extends Error {
  name = "SidegraftError";
}

export function fail(message) {
  throw new SidegraftError(message);
}

/** Also true for errors from the system (ENOENT, EAI_AGAIN), but not for Node's own ERR_... codes, which mean misuse. */
export function isExpected(error) {
  return error instanceof SidegraftError || (error instanceof Error && /^E(?!RR_)[A-Z0-9_]+$/.test(error.code));
}
