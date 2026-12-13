import { UserError } from "../errors.ts";

export class BlockedRequestError extends UserError {}

export class BudgetExceededError extends UserError {
  constructor(max: number) {
    super(`リクエスト予算 (${max} 回) を使い切りました`);
  }
}

export class RequestFailedError extends UserError {}
