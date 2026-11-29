// Server-side validation. The browser's own checks are a convenience for the
// user and nothing more - curl never runs them - so every request is validated
// here before it reaches the database.
//
// Three deliberate choices:
//  * z.object() STRIPS unknown keys. A client that posts {"role":"admin"} on
//    register simply has that key dropped; it never reaches the INSERT.
//  * Non-string input for a string field is coerced to '' by the preprocess
//    step, so {"name": {"$ne": null}} or {"name": [1,2]} produces the normal
//    validation message instead of a 500 from .trim() on a non-string.
//  * The messages are the exact strings the frontend's tests expect; they are
//    written once here and nowhere else.

import { z } from 'zod'

export const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-']

const M = {
  name: 'Name must be 2 to 100 characters.',
  email: 'Enter a valid email address.',
  emailRequired: 'Email is required.',
  passwordRequired: 'Password is required.',
  passwordLength: 'Password must be 8 to 72 characters.',
  passwordComplexity: 'Password must contain at least one letter and one digit.',
  fullName: 'Full name must be 2 to 100 characters.',
  bloodGroup: `Blood group must be one of ${BLOOD_GROUPS.join(', ')}.`,
  city: 'City must be 2 to 80 characters.',
  phone: 'Phone must be 10 to 13 digits, with an optional leading +.',
  available: 'Available must be true or false.',
}

export const VALIDATION_MESSAGE = 'Please correct the errors below.'

// --- building blocks --------------------------------------------------------

const asTrimmedString = (value) => (typeof value === 'string' ? value.trim() : '')
const asString = (value) => (typeof value === 'string' ? value : '')

/** Trimmed, length-checked text. min and max share one message, as the mock does. */
const text = (min, max, message) =>
  z.preprocess(asTrimmedString, z.string().min(min, message).max(max, message))

// Same shape as the frontend's own hint and as the mock. Deliberately not
// zod's built-in .email(): its regex is stricter and would reject addresses
// the already-tested frontend contract accepts.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const email = z.preprocess(
  (value) => (typeof value === 'string' ? value.trim().toLowerCase() : ''),
  z.string().refine((value) => EMAIL_RE.test(value), M.email),
)

// superRefine rather than a chain of .refine() calls so that exactly ONE issue
// is reported per field: a 5-character password is "8 to 72 characters", not
// that plus "needs a letter and a digit".
const password = z.preprocess(
  asString,
  z.string().superRefine((value, ctx) => {
    // Length in characters, and separately in BYTES: bcrypt silently ignores
    // everything past 72 bytes, so a 40-character password of 3-byte emoji
    // would be truncated and a different password would also match it.
    if (value.length < 8 || value.length > 72 || Buffer.byteLength(value, 'utf8') > 72) {
      ctx.addIssue({ code: 'custom', message: M.passwordLength })
      return
    }
    if (!/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) {
      ctx.addIssue({ code: 'custom', message: M.passwordComplexity })
    }
  }),
)

// --- request schemas --------------------------------------------------------

export const registerSchema = z.object({
  name: text(2, 100, M.name),
  email,
  password,
})

// Login only checks that something was sent. It must NOT apply the register
// rules: telling a caller that their password "needs a digit" at the login
// form would confirm nothing useful to the user and would help an attacker
// profile stored passwords.
export const loginSchema = z.object({
  email: z.preprocess(
    (value) => (typeof value === 'string' ? value.trim().toLowerCase() : ''),
    z.string().min(1, M.emailRequired),
  ),
  password: z.preprocess(asString, z.string().min(1, M.passwordRequired)),
})

export const changePasswordSchema = z.object({
  // new_password is listed first so that, if both were ever to fail, the new
  // password's message is the one the form shows. current_password carries no
  // rules at all: it is checked against the stored bcrypt hash, not against a
  // pattern, and complaining that the password someone *already has* is too
  // short would be nonsense.
  new_password: password,
  current_password: z.preprocess(asString, z.string()),
})

export const donorSchema = z.object({
  full_name: text(2, 100, M.fullName),
  blood_group: z.preprocess(
    asTrimmedString,
    z.string().refine((value) => BLOOD_GROUPS.includes(value), M.bloodGroup),
  ),
  city: text(2, 80, M.city),
  // Spaces and dashes are removed BEFORE the pattern is applied, and the
  // cleaned value is what gets encrypted and stored, so "+92 300-1234567" and
  // "+923001234567" are one number and always read back the same way.
  phone: z.preprocess(
    (value) => (typeof value === 'string' ? value.replace(/[\s-]/g, '') : ''),
    z.string().refine((value) => /^\+?[0-9]{10,13}$/.test(value), M.phone),
  ),
  available: z.preprocess(
    (value) => (value === undefined ? true : value),
    z.any().refine((value) => typeof value === 'boolean', M.available),
  ),
})

/**
 * Turn a zod error into the API's `details` array: [{field, message}].
 * At most one entry per field, in schema order, which is what the frontend
 * renders next to each input.
 */
export function toDetails(error) {
  const details = []
  const seen = new Set()
  for (const issue of error.issues) {
    const field = String(issue.path?.[0] ?? '')
    if (seen.has(field)) continue
    seen.add(field)
    details.push({ field, message: issue.message })
  }
  return details
}
