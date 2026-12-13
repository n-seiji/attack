/** Errors whose message alone is enough for the user; anything else is a bug and gets a stack trace. */
export class UserError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
  }
}

export const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));
