/** An error carrying an HTTP status and a message safe to show a user. */
export class AppError extends Error {
  constructor(
    message: string,
    readonly status = 500,
    readonly userFacing = true,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'AppError';
  }
}

export class ClickUpError extends AppError {
  constructor(
    message: string,
    readonly httpStatus: number,
    readonly body?: unknown,
  ) {
    super(message, httpStatus === 401 || httpStatus === 403 ? httpStatus : 502);
    this.name = 'ClickUpError';
  }
}

export class ConfigurationError extends AppError {
  constructor(message: string) {
    super(message, 400);
    this.name = 'ConfigurationError';
  }
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
