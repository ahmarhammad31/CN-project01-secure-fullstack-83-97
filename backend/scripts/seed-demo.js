// Creates (or resets) the shared demo account and its made-up donor records.
//
//   node scripts/seed-demo.js
//
// Reads DEMO_EMAIL and DEMO_PASSWORD from the environment. The password is
// public (it is shown on the login page), so this account is always a normal
// user and never an admin.
//
// Idempotent: each run restores the password and replaces the demo account's
// donor records with the list below. The AWS server runs it every hour, which
// clears whatever visitors added. Other accounts are never touched.

import { pool } from '../src/db.js'
import { encryptPhone } from '../src/crypto.js'
import { hashPassword } from '../src/middleware/auth.js'
import { donorSchema, registerSchema } from '../src/schemas.js'

// Invented people. The phone numbers are deliberately impossible ones.
const DONORS = [
  { full_name: 'Sample Donor Ayesha', blood_group: 'O+', city: 'Lahore', phone: '+920000000001', available: true },
  { full_name: 'Sample Donor Bilal', blood_group: 'A+', city: 'Karachi', phone: '+920000000002', available: true },
  { full_name: 'Sample Donor Chris', blood_group: 'B-', city: 'Islamabad', phone: '+920000000003', available: false },
  { full_name: 'Sample Donor Dania', blood_group: 'AB+', city: 'Multan', phone: '+920000000004', available: true },
  { full_name: 'Sample Donor Emma', blood_group: 'O-', city: 'Faisalabad', phone: '+920000000005', available: true },
  { full_name: 'Sample Donor Farhan', blood_group: 'A-', city: 'Peshawar', phone: '+920000000006', available: false },
]

async function seed() {
  // The same rules the API enforces, for the account and for every record.
  const account = registerSchema.safeParse({
    name: 'Demo User',
    email: process.env.DEMO_EMAIL,
    password: process.env.DEMO_PASSWORD,
  })
  if (!account.success) {
    throw new Error('DEMO_EMAIL must be a valid email and DEMO_PASSWORD must meet the password rules')
  }
  const { name, email, password } = account.data
  const donors = DONORS.map((donor) => donorSchema.parse(donor))
  const passwordHash = await hashPassword(password)

  // One transaction, so a visitor never sees a half-finished reset.
  const client = await pool.connect()
  try {
    await client.query('BEGIN')

    // The WHERE means an existing admin is never demoted or given the public
    // password: no row comes back and the script stops.
    const { rows } = await client.query(
      `INSERT INTO users (name, email, password_hash, role)
       VALUES ($1, $2, $3, 'user')
       ON CONFLICT (email) DO UPDATE
         SET name = EXCLUDED.name, password_hash = EXCLUDED.password_hash
         WHERE users.role = 'user'
       RETURNING id`,
      [name, email, passwordHash],
    )
    if (rows.length === 0) throw new Error('DEMO_EMAIL belongs to an admin account; choose another address')
    const userId = rows[0].id

    await client.query('DELETE FROM donors WHERE user_id = $1', [userId])
    for (const donor of donors) {
      await client.query(
        `INSERT INTO donors (user_id, full_name, blood_group, city, phone_enc, available)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [userId, donor.full_name, donor.blood_group, donor.city, encryptPhone(donor.phone), donor.available],
      )
    }

    await client.query('COMMIT')
    console.log(`[seed-demo] ${email} reset with ${donors.length} made-up donor records`)
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
}

try {
  await seed()
} catch (err) {
  console.error('[seed-demo] failed:', err.message)
  process.exitCode = 1
} finally {
  await pool.end()
}
