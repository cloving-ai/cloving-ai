import { fail, ok, type Result } from "./errors.ts";
import { validateSignup, type SignupInput } from "./validator.ts";

export interface Account {
  readonly email: string;
  readonly tier: "standard";
}

export function runSignupPipeline(input: SignupInput): Result<Account> {
  const checked = validateSignup(input);
  if (!checked.ok) return fail(checked.code, checked.message);
  return ok({ email: checked.value.email, tier: "standard" });
}
