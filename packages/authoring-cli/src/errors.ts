export const EXIT_CODE = {
  OK: 0,
  RUNTIME_ERROR: 1,
  VALIDATION_ERROR: 2,
  SYNC_CONFLICT: 3,
} as const

export type ExitCode = (typeof EXIT_CODE)[keyof typeof EXIT_CODE]

export class AuthoringCliError extends Error {
  constructor(
    message: string,
    readonly exitCode: ExitCode = EXIT_CODE.RUNTIME_ERROR,
    readonly code: string = 'cli.runtime_error',
    readonly details?: unknown,
  ) {
    super(message)
    this.name = 'AuthoringCliError'
  }
}

export class ValidationCliError extends AuthoringCliError {
  constructor(message: string, code = 'cli.validation_error', details?: unknown) {
    super(message, EXIT_CODE.VALIDATION_ERROR, code, details)
    this.name = 'ValidationCliError'
  }
}

export class SyncConflictCliError extends AuthoringCliError {
  constructor(message: string, code = 'cli.sync_conflict', details?: unknown) {
    super(message, EXIT_CODE.SYNC_CONFLICT, code, details)
    this.name = 'SyncConflictCliError'
  }
}

export function resolveCliExitCode(error: unknown): ExitCode {
  if (error instanceof AuthoringCliError) return error.exitCode
  if (error instanceof Error && error.name === 'ZodError') {
    return EXIT_CODE.VALIDATION_ERROR
  }
  const nodeCode = error && typeof error === 'object' && 'code' in error
    ? String((error as { code?: unknown }).code)
    : undefined
  if (nodeCode === 'EEXIST' || nodeCode === 'ENOENT' || nodeCode === 'EISDIR' || nodeCode === 'ENOTDIR') {
    return EXIT_CODE.VALIDATION_ERROR
  }
  return EXIT_CODE.RUNTIME_ERROR
}

export function formatCliError(error: unknown): {
  message: string
  code: string
  exitCode: ExitCode
  details?: unknown
} {
  const exitCode = resolveCliExitCode(error)
  if (error instanceof AuthoringCliError) {
    return {
      message: error.message,
      code: error.code,
      exitCode,
      ...(error.details !== undefined ? { details: error.details } : {}),
    }
  }
  return {
    message: error instanceof Error ? error.message : String(error),
    code: exitCode === EXIT_CODE.VALIDATION_ERROR ? 'cli.validation_error' : 'cli.runtime_error',
    exitCode,
  }
}
