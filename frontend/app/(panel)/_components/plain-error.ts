import {
  ApiError,
  SESSION_ENDED,
  SESSION_ENDED_SAVE,
  describeError,
} from "@/lib/api";

const signedOut = (error: unknown) =>
  error instanceof ApiError && error.status === 401;

/**
 * Why something failed, in plain words. A 401 always means that the operator's
 * own way in has ended, also with a certificate, where the kit cannot know it.
 */
export function plainError(error: unknown): string {
  return signedOut(error) ? SESSION_ENDED : describeError(error);
}

/** The same for a form that keeps what was typed. */
export function plainSaveError(error: unknown): string {
  return signedOut(error) ? SESSION_ENDED_SAVE : describeError(error);
}

/** For a `ConfirmDialog`, which shows the message of what is thrown. */
export function plainThrow(error: unknown): unknown {
  return signedOut(error) ? new Error(SESSION_ENDED) : error;
}

/** Nobody knows whether it was done, so it must not be pressed again blindly. */
export const isUnknownOutcome = (error: unknown) =>
  error instanceof ApiError && error.outcomeUnknown;

export const isNotFound = (error: unknown) =>
  error instanceof ApiError && error.status === 404;

export const isConflict = (error: unknown) =>
  error instanceof ApiError && error.status === 409;
