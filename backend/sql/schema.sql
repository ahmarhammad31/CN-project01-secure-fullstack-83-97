-- Blood Donor Registry schema. Idempotent: safe to run on every deploy.
--
--   psql "postgresql://lab_app@127.0.0.1:5432/donorlab" -f sql/schema.sql
--
-- Notes that matter for the viva:
--  * password_hash holds a bcrypt digest, never a password. VARCHAR(255) is
--    far more than the 60 characters bcrypt produces, so a future change of
--    algorithm does not need a migration.
--  * phone_enc holds "v1:<iv>:<tag>:<ciphertext>", all base64 - never a phone
--    number in clear text. TEXT because the length depends on the number.
--  * The CHECK constraints are a second line of defence behind the zod
--    validation: even a bug in the API cannot store a ninth blood group or an
--    unknown role.
--  * ON DELETE CASCADE: removing a user removes their donor records, so no row
--    is ever left pointing at a user id that no longer exists.

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY, name VARCHAR(100) NOT NULL, email VARCHAR(255) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role VARCHAR(10) NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS donors (
  id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  full_name VARCHAR(100) NOT NULL,
  blood_group VARCHAR(3) NOT NULL CHECK (blood_group IN ('A+','A-','B+','B-','AB+','AB-','O+','O-')),
  city VARCHAR(80) NOT NULL, phone_enc TEXT NOT NULL, available BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS idx_donors_user_id ON donors(user_id);
