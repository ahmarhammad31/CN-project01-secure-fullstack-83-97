// The response envelope, in one place so no handler can invent its own shape.
//
//   success:  { "success": true,  "data": ... }
//   failure:  { "success": false, "error": { "code", "message", "details"? } }
//
// `code` is a stable machine-readable string: the frontend branches on it (it
// treats UNAUTHENTICATED and INVALID_CREDENTIALS completely differently), and
// `message` is the human sentence shown in the form. Nothing else goes in a
// failure body - no stack trace, no SQL text, no field values.

export function ok(res, data, status = 200) {
  return res.status(status).json({ success: true, data })
}

export function fail(res, status, code, message, details) {
  const error = { code, message }
  if (details) error.details = details
  return res.status(status).json({ success: false, error })
}

// Codes used by more than one module, so a typo cannot create a code the
// frontend has never heard of.
export const CODES = {
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  EMAIL_IN_USE: 'EMAIL_IN_USE',
  INVALID_JSON: 'INVALID_JSON',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  DATABASE_UNAVAILABLE: 'DATABASE_UNAVAILABLE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
}
