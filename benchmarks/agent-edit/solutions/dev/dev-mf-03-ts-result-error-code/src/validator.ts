import { fail, ok, type Result } from "./errors.ts";

export interface SignupInput {
  readonly email: string;
  readonly age: number;
}

export function validateSignup(input: SignupInput): Result<SignupInput> {
  if (!input.email.trim()) return fail("EMPTY_INPUT", "email is empty");
  if (!input.email.includes("@")) return fail("INVALID_EMAIL", "email is invalid");
  if (input.age < 18) return fail("UNDERAGE", "must be 18 or older");
  return ok({ email: input.email.trim().toLowerCase(), age: input.age });
}
