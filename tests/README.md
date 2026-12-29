# Test structure

- `unit/`: deterministic domain/schema/hash/state tests (mock provider only)
- `integration/`: isolated PostgreSQL, RLS, RPC, and concurrency assertions
- `e2e/`: Playwright journeys with separate synthetic users and organizations
- `fixtures/`: synthetic and adversarial files/text only

Suites are added with the phase they verify. No live Claude calls belong in routine test suites.
