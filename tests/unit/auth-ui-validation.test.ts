import assert from "node:assert/strict";
import test from "node:test";
import { assessPassword } from "../../src/components/password-strength";
import { passwordSchema, registerSchema } from "../../src/lib/validation/auth";

test("password strength avoids rewarding common and repeated passwords", () => {
  assert.equal(assessPassword("password123456789").label, "Weak");
  assert.equal(assessPassword("aaaaaaaaaaaaaaaa").label, "Weak");
  assert.equal(assessPassword("abcdefghijklmnop").label, "Weak");
});

test("password strength includes length and varied character types", () => {
  assert.equal(assessPassword("GardenStudio22").label, "Fair");
  assert.equal(assessPassword("Cedar!Orbit72Cloud").label, "Strong");
});

test("registration confirmation is checked by the server schema", () => {
  const base = { fullName: "Sample User", email: "user@example.test", password: "Cedar!Orbit72Cloud" };
  assert.equal(registerSchema.safeParse({ ...base, confirmPassword: "different-password" }).success, false);
  assert.equal(registerSchema.safeParse({ ...base, confirmPassword: base.password }).success, true);
  assert.equal(passwordSchema.safeParse({ password: "Cedar!Orbit72Cloud", confirmPassword: "Cedar!Orbit72Cloud" }).success, true);
});
