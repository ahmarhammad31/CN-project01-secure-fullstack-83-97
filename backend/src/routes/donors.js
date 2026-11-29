// /api/v1/donors - the CRUD the PDF asks for, with ownership enforced on
// every single record access.

import { Router } from 'express'
import { query } from '../db.js'
import { donorSchema, toDetails, VALIDATION_MESSAGE } from '../schemas.js'
import { validate } from '../middleware/validate.js'
import { requireAuth } from '../middleware/auth.js'
import { encryptPhone, decryptPhone } from '../crypto.js'
import { ok, fail, CODES } from '../utils/respond.js'

export const donorsRouter = Router()

// requireAuth is attached to each route individually rather than with
// donorsRouter.use(). A router-wide guard would also run for paths this router
// does not actually serve (say POST /donors/1/2), and an anonymous caller
// would get 401 for a URL that simply does not exist. The contract is that an
// unmatched path is 404 "Unknown route." for everyone, so the guard is applied
// only where there is really something to guard.

/**
 * The only shape a donor record leaves the server in.
 * user_id and phone_enc are deliberately absent: the client has no use for the
 * internal owner id, and the ciphertext must never go out over the wire.
 */
function donorView(row, { withOwner = false } = {}) {
  const view = {
    id: row.id,
    full_name: row.full_name,
    blood_group: row.blood_group,
    city: row.city,
    phone: decryptPhone(row.phone_enc), // decrypted here, on every read
    available: row.available,
    created_at: row.created_at,
  }
  if (withOwner) view.owner_email = row.owner_email ?? null
  return view
}

/**
 * Path ids are validated before they are used.
 * Digits only (so '1 OR 1=1', '-1' and '1e3' never reach the query) and no
 * larger than PostgreSQL's int4 maximum - otherwise the database itself would
 * raise "value out of range for type integer", which is a 500 for what is
 * really a bad request.
 */
function parseId(raw) {
  if (!/^[0-9]+$/.test(raw)) return null
  const id = Number(raw)
  if (id < 1 || id > 2147483647) return null
  return id
}

/**
 * Fetch one record and decide whether this caller may touch it.
 * Returns either { error } (already shaped for the client) or { row }.
 *
 * The order is the contract and it is also the sensible order: 404 before 403.
 * Answering 403 for a record that does not exist would tell a caller that some
 * *other* user owns id 42, which is information they should not get; both a
 * missing record and someone else's record simply "are not theirs".
 */
async function loadForCaller(rawId, user) {
  const id = parseId(rawId)
  if (id === null) {
    return { error: { status: 400, code: CODES.VALIDATION_ERROR, message: 'The record id must be a positive integer.' } }
  }

  const { rows } = await query(
    `SELECT d.id, d.user_id, d.full_name, d.blood_group, d.city, d.phone_enc, d.available, d.created_at,
            u.email AS owner_email
       FROM donors d JOIN users u ON u.id = d.user_id
      WHERE d.id = $1`,
    [id],
  )
  if (rows.length === 0) {
    return { error: { status: 404, code: CODES.NOT_FOUND, message: 'No donor record with that id.' } }
  }

  const row = rows[0]
  // The ownership check. It is done here, on the server, against the row's
  // real user_id - never by trusting a "mine=true" flag from the client.
  if (row.user_id !== user.id && user.role !== 'admin') {
    return { error: { status: 403, code: CODES.FORBIDDEN, message: 'This record belongs to another user.' } }
  }
  return { row, id }
}

const sendError = (res, error) => fail(res, error.status, error.code, error.message)

// GET /donors -----------------------------------------------------------------
donorsRouter.get('/', requireAuth, async (req, res) => {
  const isAdmin = req.user.role === 'admin'

  // Two fixed statements rather than one with a stitched-on WHERE clause: the
  // SQL text is never assembled from anything, and the filter that keeps users
  // apart is in the query itself, so a user physically cannot receive another
  // user's row.
  const { rows } = isAdmin
    ? await query(
        `SELECT d.id, d.full_name, d.blood_group, d.city, d.phone_enc, d.available, d.created_at,
                u.email AS owner_email
           FROM donors d JOIN users u ON u.id = d.user_id
          ORDER BY d.id`,
      )
    : await query(
        `SELECT id, full_name, blood_group, city, phone_enc, available, created_at
           FROM donors WHERE user_id = $1 ORDER BY id`,
        [req.user.id],
      )

  return ok(res, rows.map((row) => donorView(row, { withOwner: isAdmin })))
})

// POST /donors ----------------------------------------------------------------
donorsRouter.post('/', requireAuth, validate(donorSchema), async (req, res) => {
  const { full_name, blood_group, city, phone, available } = req.valid

  const { rows } = await query(
    `INSERT INTO donors (user_id, full_name, blood_group, city, phone_enc, available)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, full_name, blood_group, city, phone_enc, available, created_at`,
    // The phone is encrypted here, before it is sent to the database, so the
    // clear number never exists in a table, a backup or the WAL.
    [req.user.id, full_name, blood_group, city, encryptPhone(phone), available],
  )

  // No owner_email on create, even for an admin: an admin creating a record
  // owns it, and the field only exists to label other people's rows.
  return ok(res, donorView(rows[0]), 201)
})

// GET /donors/:id --------------------------------------------------------------
donorsRouter.get('/:id', requireAuth, async (req, res) => {
  const { error, row } = await loadForCaller(req.params.id, req.user)
  if (error) return sendError(res, error)
  return ok(res, donorView(row, { withOwner: req.user.role === 'admin' }))
})

// PUT /donors/:id --------------------------------------------------------------
donorsRouter.put('/:id', requireAuth, async (req, res) => {
  // Existence and ownership are settled before the body is even looked at, so
  // a caller cannot learn whether record 42 exists by watching whether they
  // get a validation error or a 404.
  const { error, row } = await loadForCaller(req.params.id, req.user)
  if (error) return sendError(res, error)

  // Validated inline rather than with the validate() middleware, because that
  // middleware would run before the 404/403 checks above and would answer 400
  // for a record the caller is not allowed to know about.
  const parsed = donorSchema.safeParse(req.body ?? {})
  if (!parsed.success) {
    return fail(res, 400, CODES.VALIDATION_ERROR, VALIDATION_MESSAGE, toDetails(parsed.error))
  }
  const { full_name, blood_group, city, phone, available } = parsed.data

  // A full replace, as the contract says, and encryptPhone generates a brand
  // new random IV, so the stored ciphertext changes on every save even if the
  // number did not. user_id is never updated: a record cannot change owner.
  const { rows } = await query(
    `UPDATE donors
        SET full_name = $1, blood_group = $2, city = $3, phone_enc = $4, available = $5
      WHERE id = $6
      RETURNING id, full_name, blood_group, city, phone_enc, available, created_at`,
    [full_name, blood_group, city, encryptPhone(phone), available, row.id],
  )

  return ok(res, donorView({ ...rows[0], owner_email: row.owner_email }, { withOwner: req.user.role === 'admin' }))
})

// DELETE /donors/:id -----------------------------------------------------------
donorsRouter.delete('/:id', requireAuth, async (req, res) => {
  const { error, row } = await loadForCaller(req.params.id, req.user)
  if (error) return sendError(res, error)

  await query('DELETE FROM donors WHERE id = $1', [row.id])
  return ok(res, { deleted: row.id })
})
