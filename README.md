# Mujeeb

A customer-support AI platform that answers from company knowledge and takes real, guarded actions in a company's systems, in English and Arabic (MSA, Gulf, Egyptian, Arabizi). It runs entirely on free tiers.

## Known limits

- **Arabic full-text stemming** (Postgres 18's built-in `arabic` config) strips prefixes (`ال`, `بال`) and pronoun suffixes (`منطقتك` → `منطق`), but not a bare plural `ـات` without the article: `انقطاعات` → `انقطاعا`, which doesn't match `انقطاع`. Vector search covers these cases, and Phase 1's Arabic normalization will add more.

Setup instructions are coming in Phase 0, Task 5. The design is in [docs/superpowers/specs](docs/superpowers/specs/2026-11-28-support-agent-platform-design.md).
