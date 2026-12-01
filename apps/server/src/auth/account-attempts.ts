import { HttpException, HttpStatus } from "@nestjs/common";

const WRONG_ATTEMPTS_ALLOWED = 5;
const WINDOW_MS = 15 * 60_000;

/**
 * Wrong passwords or codes on a signed-in person's own account pages (password change, two-factor on and off):
 * after five in fifteen minutes those actions are refused until the window passes, so a stolen session cannot
 * guess its way through them.
 */
// ponytail: in memory, per process; move to the database if sfcc-arcana ever runs on several instances.
export class AccountAttempts {
  private readonly failures = new Map<string, number[]>();

  assertAllowed(userId: string): void {
    if (this.recent(userId).length >= WRONG_ATTEMPTS_ALLOWED) {
      throw new HttpException("Too many wrong attempts: wait 15 minutes and try again", HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  recordFailure(userId: string): void {
    this.failures.set(userId, [...this.recent(userId), Date.now()]);
  }

  clear(userId: string): void {
    this.failures.delete(userId);
  }

  private recent(userId: string): number[] {
    const now = Date.now();
    return (this.failures.get(userId) ?? []).filter((at) => now - at < WINDOW_MS);
  }
}

/** One shared count per process: the account controller and services use the same instance. */
export const accountAttempts = new AccountAttempts();
