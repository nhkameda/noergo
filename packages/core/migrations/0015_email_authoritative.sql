-- When an authoritative identity (Google, for a Gmail or Workspace address) first proved this
-- account's address; NULL = never. Only such an account may be joined by another identity
-- with the same address (identity.ts): one opened by any other sign-in may belong to a former
-- holder of the address, who would keep their key to it. No backfill: an account opened by
-- Gmail or Workspace before this file gets it at that identity's next sign-in.
ALTER TABLE users ADD COLUMN email_authoritative_at timestamptz;
