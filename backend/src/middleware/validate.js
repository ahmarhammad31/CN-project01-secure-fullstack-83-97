// One validation middleware for every route that takes a body.
//
// The parsed, cleaned, stripped result is put on req.valid, and handlers read
// ONLY req.valid - never req.body. That is what makes "unknown fields are
// ignored" a property of the whole API rather than a promise each handler has
// to keep: a smuggled {"role":"admin"} is not in req.valid, so it cannot be
// used even by accident.

import { toDetails, VALIDATION_MESSAGE } from '../schemas.js'
import { fail, CODES } from '../utils/respond.js'

export function validate(schema) {
  return (req, res, next) => {
    // In Express 5 req.body is undefined when the request carried no body.
    // An empty object gives the normal "this field is required" messages
    // instead of a crash.
    const result = schema.safeParse(req.body ?? {})
    if (!result.success) {
      return fail(res, 400, CODES.VALIDATION_ERROR, VALIDATION_MESSAGE, toDetails(result.error))
    }
    req.valid = result.data
    return next()
  }
}
