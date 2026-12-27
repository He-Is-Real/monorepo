-- access-clerk.surql: person sessions. Applied with the schema-NN-*.surql files, in the same
-- transaction, only when Terraform has Clerk's key (var.clerk_jwt_public_key, M0 task 0.5).
-- Without it the runner removes this access instead (REMOVE ACCESS IF EXISTS clerk), so no
-- token can open a person session: there is never a stand-in key whose private half exists.
-- $clerk_jwt_public_key is Clerk's PEM public key, pinned because GKE has no internet egress to
-- fetch the JWKS; it's public, so it can sit in tfvars. Tokens carry the ns/db/ac claims
-- SurrealDB needs (infra/clerk/dev.json).
-- An already-open person session outlives erasure (up to its 5m session), so every person write
-- in the schema also checks `$auth.status != 'deleted'`. $auth is a record id, so this reads
-- the user row as of the transaction's snapshot (not as of sign-in); a transaction that overlaps
-- erasure is caught by the person's fence conflict instead.
DEFINE ACCESS OVERWRITE clerk ON DATABASE TYPE RECORD
  WITH JWT ALGORITHM RS256 KEY $clerk_jwt_public_key
  AUTHENTICATE (SELECT VALUE id FROM user WHERE clerkUserId = $token.sub AND status != 'deleted' LIMIT 1)[0]
  -- risk: RISK-003 (an open page reads for up to 5 minutes after erasure)
  DURATION FOR SESSION 5m;
