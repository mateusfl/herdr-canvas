---
name: backend-architecture-discipline
description: >-
  Backend clean architecture protocol, data access and concurrency discipline,
  security/scope isolation, API hygiene, and test quality (including prune-tests
  audit). Use before planning, implementing, refactoring, or reviewing backend
  modules, endpoints, services, contracts, or test suites.
---

# Backend Architecture Discipline — Design, Execution, and Testing Protocol

Companion skill for Herdr Canvas to keep backend systems cohesive, secure,
performant, and backed by high-signal test suites from the very first commit —
preventing monoliths, scope leaks, performance regressions, and
implementation-coupled tests. Apply to **every card or feature that modifies
backend, API, or tests**.

---

## 1. Cohesion, File Size Limits, and Package Architecture

Design decoupling **before** writing code, not as a late refactor:

1. **Explicit separation by layer:** organize modules into clear layers
   (entrypoint/API, services/use cases, pure utilities, data access,
   constants/configuration).
   - Avoid proliferating loose files at the module root or tiny orphan files
     without clear ownership.
2. **File size limits and real cohesion:**
   - **No monolithic files:** avoid bloated services or handlers. Once a file
     exceeds ~300–400 lines, split the domain by clear responsibility (e.g.,
     scoping, listing, mutations, undo/audit).
   - **No giant transactional functions:** do not mix validation, locking,
     mutation, side effects, and response assembly in a single function of
     hundreds of lines. Extract cohesive, explicitly named steps while keeping
     the transaction boundary short and readable.
3. **Centralized constants:** keep domain limits, enums, statuses, cache keys,
   and parameters in a single source of truth — with no duplication across
   modules and no dead constants.

---

## 2. Separation of Responsibilities and Acyclic Dependencies

1. **Pure functions in dedicated utility modules:**
   - Sanitization, parsers, normalizers, input/file validators, and I/O-free
     calculations must remain isolated from the database, HTTP layer, and
     domain services.
   - Never mix reusable pure logic inside business services.
2. **Cross-cutting primitives in neutral modules:**
   - Locks/concurrency, tenant/permission scoping, cache invalidation, and
     shared persistence helpers belong in common base modules (e.g., `common`,
     `queries`, `locking`).
   - **Never** import cross-cutting primitives from an arbitrary domain service.
3. **Acyclic dependency graph:**
   - Late/local imports inside functions or initialization workarounds to
     bypass circular dependencies are an architectural smell. Fix the
     dependency direction by extracting the abstraction or common base module.

---

## 3. Security Invariants, Scope, and Data Consistency

1. **Unified sanitization and normalization:**
   - Centralize sanitization and normalization in a single pipeline/helper
     applied to **all** surfaces that accept or display rich or structured
     content (HTML, Markdown, formatted text), avoiding unprotected secondary
     fields or flows.
   - Avoid naive string transformations that corrupt valid domain syntax
     (escapes, structured markup, embedded expressions).
2. **Strict scope / multi-tenant isolation:**
   - Every query, input validation, and mutation must enforce the active
     tenant/account scope.
   - Apply the same rigor to **all associated relationships** (including N:N
     links and client-supplied ID references) when creating, updating, or
     materializing records — never attach external IDs without confirming they
     belong to the same scope.
3. **Single creation point for composite entities:**
   - When an entity requires invariants, initial state, or mandatory metadata,
     concentrate its creation/materialization in a single canonical domain
     factory or helper.
   - All paths (manual creation, import, duplication, restoration, jobs) must go
     through that single point so invariants are never skipped in secondary
     flows.

---

## 4. Data, Concurrency, and Performance Discipline

1. **Zero N+1 in loops:**
   - Never fire per-item queries inside loops. Use batch lookups,
     joins/prefetches, or database-side grouped aggregations.
2. **Database-side filters and exclusions, never global in-memory materialization:**
   - Avoid loading large lists (especially without tenant/scope filtering) into
     application memory to build `IN`/`NOT IN` filters.
   - Prefer subqueries (`EXISTS` / `NOT EXISTS`) or scoped joins directly in
     the database.
3. **Reads proportional to the use case:**
   - Auxiliary or secondary endpoints (counters, filters, targeted actions) must
     fetch only the minimum required slice — never trigger the full heavy
     bootstrap of a screen or primary aggregate.
4. **Efficiency and consistency under lock:**
   - Avoid reloading the same primary entity or instantiating heavy policies
     and services multiple times in the same request/transaction.
   - Invalidate or bypass short-lived permission/state caches before
     authoritative reads and writes under a transactional lock, ensuring
     mutations decide based on current state.

---

## 5. API Hygiene, Contracts, and Per-Request State

1. **Per-request stateless handlers/views:**
   - Never mutate shared instance attributes of a handler/view while
     processing a request. Use local variables or method-level resolution to
     prevent state leakage across requests.
2. **Type fidelity at the contract boundary:**
   - Respect exact types in validators, schemas, and serializers (e.g., exact
     decimal types for sensitive numeric values instead of implicit floating
     point).
   - Validate contract rules at the input boundary before opening transactions
     or executing side effects.
3. **Lean payloads (anti-overfetching):**
   - Return only the fields actually consumed by the client on that endpoint;
     avoid serializing deep subtrees or unused heavy fields.

---

## 6. Test Quality and Organization (`prune-tests` Discipline)

Every test in the suite must justify its execution and maintenance cost by
proving **intended observable behavior** (input/output contracts, persisted
state, permissions, scope isolation, sanitization, and domain invariants).

### What to Prune (`prune-tests`)

Before completing or approving a delivery with tests, audit the suite and
**remove or rewrite** any test that falls into one of these patterns:

1. **Tests the framework, ORM, or runtime:** validates default behavior of an
   external library instead of your system's rules.
2. **Mocks the unit under test itself:** replaces the core function/method that
   should be exercised solely to assert the mock's configured return value.
3. **Mirrors production code logic in the expected value:** recomputes the
   expected result using the same production formula/helper or merely repeats
   constants.
4. **Assertions coupled to internal details:** asserts literal SQL/queries,
   tests private helpers directly when already covered by the public interface,
   or checks `call_count`/internal call order without observing a real effect.
5. **Duplicates with no new value:** tests the exact same behavior already
   covered by another test, without adding a new edge case, role, or invariant.

### Suite Organization

- **Named by domain, never by round/sprint:** name files after the
  responsibility under test (e.g., scoping, listing, mutations, permissions),
  never by wave, sprint, or round/PR number.
- **Size limit:** split test files exceeding **~600 lines** by
  domain/responsibility.
- **Centralized fixtures:** concentrate builders, factories, and common setups
  in dedicated fixture modules, avoiding verbose duplication across files.

---

## 7. Backend & Test Review Gate (5 Dimensions)

Before wrapping up a delivery or approving a `check` gate, explicitly audit
all 5 dimensions:

| # | Dimension | What to prove |
|---|---|---|
| 1 | **Cohesion & Layers** | Clear layers with no monoliths or orphan files, cross-cutting primitives in neutral modules, centralized constants, and an acyclic dependency graph. |
| 2 | **Security & Invariants** | Unified sanitization/normalization across all surfaces, strict scope/tenant isolation on entities and associated relationships, and composite creation via a canonical helper. |
| 3 | **Data & Concurrency** | Zero N+1 in loops, DB-side filters/exclusions (`EXISTS`/`NOT EXISTS`) instead of global in-memory lists, lean secondary reads, no duplicate lookups/policies, and cache cleared under lock. |
| 4 | **API / Contract Hygiene** | Per-request stateless handlers, exact types at the contract boundary, and lean payloads without overfetching. |
| 5 | **Tests (`prune-tests`)** | Only tests anchored to real observable behavior (no self-unit mocks, literal SQL, `call_count`, logic mirroring, or duplicates), domain-named test files (< 600 lines), and centralized fixtures. |

---

## 8. Standard for Herdr Canvas Cards

When creating any task/fix/feature card involving backend, API, or test
changes, include this explicit directive in the card body:

```markdown
> **Mandatory backend architecture and test discipline:** read and follow `~/.agents/skills/backend-architecture-discipline/SKILL.md` before implementing and during review (clean layers without monoliths/cycles, security/scope invariants, data/concurrency discipline, API hygiene, and `prune-tests` audit).
```
