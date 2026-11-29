// /api/v1/admin - the admin-only routes the PDF requires ("two roles, user and
// admin, enforced by server-side middleware, with at least one admin-only
// route"). The frontend hides the Admin link from a normal user, but that is
// only cosmetic: this is where the decision is actually made.

import { Router } from 'express'
import { query } from '../db.js'
import { requireAdmin } from '../middleware/auth.js'
import { BLOOD_GROUPS } from '../schemas.js'
import { ok } from '../utils/respond.js'

export const adminRouter = Router()

// requireAdmin authenticates first, so an anonymous caller gets 401 and a
// logged-in non-admin gets 403 - the two different answers the PDF asks us to
// demonstrate and compare with a firewall block. It is attached per route, not
// with adminRouter.use(), so that an unmatched path such as /admin/nothing is
// a plain 404 rather than a 401 about a route that does not exist.

// GET /admin/users -------------------------------------------------------------
adminRouter.get('/users', requireAdmin, async (req, res) => {
  // password_hash is not in the SELECT list, so even this admin-only view
  // cannot leak it. COUNT() comes back from PostgreSQL as bigint, which the
  // driver gives us as a *string* (JavaScript numbers cannot hold every
  // bigint); ::int makes it the number the frontend expects.
  const { rows } = await query(
    `SELECT u.id, u.name, u.email, u.role, u.created_at,
            COUNT(d.id)::int AS donor_count
       FROM users u LEFT JOIN donors d ON d.user_id = u.id
      GROUP BY u.id
      ORDER BY u.id`,
  )
  return ok(res, rows)
})

// GET /admin/stats --------------------------------------------------------------
adminRouter.get('/stats', requireAdmin, async (req, res) => {
  const [users, donors, groups] = await Promise.all([
    query('SELECT COUNT(*)::int AS count FROM users'),
    query('SELECT COUNT(*)::int AS total, (COUNT(*) FILTER (WHERE available))::int AS available FROM donors'),
    query('SELECT blood_group, COUNT(*)::int AS count FROM donors GROUP BY blood_group'),
  ])

  // Start from all eight groups at zero so the shape of the response never
  // changes with the data - the frontend can render a fixed table.
  const by_blood_group = Object.fromEntries(BLOOD_GROUPS.map((group) => [group, 0]))
  for (const row of groups.rows) by_blood_group[row.blood_group] = row.count

  return ok(res, {
    users: users.rows[0].count,
    donors: donors.rows[0].total,
    available_donors: donors.rows[0].available,
    by_blood_group,
  })
})
