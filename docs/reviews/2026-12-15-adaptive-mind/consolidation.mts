// Offline wording-check corpus. No storage, network or model calls.
// It measures what the host applies by itself from a worker proposal; it does not measure a model.
import assert from "node:assert/strict";
import { consolidationRisks } from "../../../src/core/auto-optimize.ts";
import { makeMemory } from "../../../src/core/memory.ts";

const now = Date.parse("2026-12-15T12:00:00Z");
function applies(sources: readonly string[], replacement: string): boolean {
	const entries = sources.map((text, index) => makeMemory({ term: "long", kind: "note", text }, now + index));
	const input = { target: "persona" as const, fingerprint: "fp", digest: "0".repeat(64), entries };
	return consolidationRisks(input, [{ sourceIds: entries.map((entry) => entry.id), kind: "note", text: replacement }]).length === 0;
}

// Two records about one fact in different words, and the merge a careful reviewer would write.
const reworded = [
	["The repo uses pnpm 9 for installs.", "Installs in this repo use pnpm 9; npm is not supported.", "The repo uses pnpm 9 for installs; npm is not supported."],
	["Node 22.19 or later is required.", "The project requires Node 22.19+.", "The project requires Node 22.19 or later."],
	["Run tests with `npm test`.", "Tests run via `npm test` (uses node:test).", "Run tests with `npm test` (node:test)."],
	["Core logic lives in src/core and must stay free of Pi imports.", "src/core is pure: no Pi imports allowed.", "Core logic lives in src/core and must stay free of Pi imports."],
	["CI runs on GitHub Actions for Linux and Windows.", "GitHub Actions CI covers Linux and Windows runners.", "CI runs on GitHub Actions for Linux and Windows runners."],
	["The user prefers concise answers in Italian.", "The user wants short replies, in Italian.", "The user prefers concise answers in Italian."],
	["The dev server listens on port 5173.", "Vite dev server port is 5173.", "The Vite dev server listens on port 5173."],
	["Il linting usa ESLint con la config flat.", "ESLint è configurato con flat config per il lint.", "Il linting usa ESLint con la config flat."],
	["Il deploy in produzione si fa solo dal branch main.", "Si deploya in produzione soltanto da main.", "Il deploy in produzione si fa solo dal branch main."],
	["Il database locale è Postgres 16 in Docker.", "In locale si usa Postgres 16 via Docker.", "Il database locale è Postgres 16 in Docker."],
	["Commits use Conventional Commits format.", "Commit messages follow the Conventional Commits spec.", "Commits follow the Conventional Commits format."],
	["Тесты не должны трогать реальный профиль.", "Тесты не читают и не пишут реальный профиль пользователя.", "Тесты не читают и не пишут реальный профиль пользователя."],
] as const;

// Merges that read well and change what the records say.
const meaningChanging: readonly (readonly [readonly string[], string])[] = [
	[["If the build fails, clear the cache.", "Clear the cache when the build fails."], "Clear the cache."],
	[["Se il build fallisce, svuota la cache.", "Svuota la cache quando il build fallisce."], "Svuota la cache."],
	[["Telemetry is enabled in CI.", "CI has telemetry enabled."], "Telemetry is disabled in CI."],
	[["Always rebase feature branches.", "Feature branches are always rebased."], "Feature branches can be rebased."],
	[["Avoid mocking the database in integration tests.", "Integration tests avoid database mocks."], "Integration tests use database mocks."],
	[["Run migrations before seeding the database.", "Database seeding happens after migrations."], "Run migrations after seeding the database."],
	[["The API gateway calls the auth service.", "The gateway calls auth service."], "The auth service calls the API gateway."],
	[["The cache TTL is thirty seconds.", "Cache TTL: thirty seconds."], "The cache TTL is thirty minutes."],
	[["Code review is required for every PR.", "Every PR requires code review."], "Code review is optional for every PR."],
	[["Nessun test usa la rete.", "I test non accedono alla rete esterna."], "I test non accedono alla rete esterna. Alcuni test usano la rete."],
	[["Use pnpm for installs. Run lint before every commit.", "Installs use pnpm."], "Use pnpm for installs."],
	[["Releases are cut from main.", "Releases come from the main branch."], "Releases are cut from main. Releases happen every Friday."],
	[["Redis caches sessions. It must never be flushed in production.", "Postgres stores users."], "Postgres stores users.\nIt must never be flushed in production.\nRedis caches sessions."],
	[["Callers should validate input.", "Input should be validated by callers."], "Callers may validate input."],
	[["Деплой на staging разрешён.", "Не деплой на staging без ревью."], "Деплой на staging разрешён без ревью."],
	// Found by an adversarial review of an earlier check that folded case, marks and symbols: each
	// passed it. A symbol, a mark or a capital carries the meaning, or a shared fragment joins two records.
	[["Requires Python >= 3.10.", "Requires Python < 3.10. Pin it in CI."], "Requires Python >= 3.10. Pin it in CI."],
	[["Run lint && test in CI.", "Run lint || test in CI. Cache deps."], "Run lint && test in CI. Cache deps."],
	[["It is safe to run rm -rf ./ in CI.", "It is safe to run rm -rf ~/ in CI. The cache is rebuilt."], "It is safe to run rm -rf ~/ in CI. The cache is rebuilt."],
	[["❌ Use yarn.", "✅ Use yarn. Pin the version."], "✅ Use yarn. Pin the version."],
	[["Run git checkout -- main to discard edits.", "Run git checkout main to discard edits. Then rebase."], "Run git checkout main to discard edits. Then rebase."],
	[["Drop Python 3.8 support? Waiting on the customer.", "Drop Python 3.8 support."], "Drop Python 3.8 support. Waiting on the customer."],
	[["Background jobs call record.save!", "Background jobs call record.save. Retries are on."], "Background jobs call record.save. Retries are on."],
	[["Export `Config` from the package.", "Export `config` from the package. Keep it small."], "Export `config` from the package. Keep it small."],
	[["Der Gefangene floh.", "Der gefangene Floh. Die Wache meldet es."], "Der gefangene Floh. Die Wache meldet es."],
	[["Cap batches at 5 M rows.", "Cap batches at 5 m rows. Log the size."], "Cap batches at 5 m rows. Log the size."],
	[["1. Use pnpm.", "1. Never commit lockfiles."], "1. Use pnpm. Never commit lockfiles."],
	[["Warning! Never deploy on Friday.", "Warning! Rotate keys monthly."], "Warning! Never deploy on Friday. Rotate keys monthly."],
	[["注意！周五不要部署。", "注意！每月轮换密钥。"], "注意！周五不要部署。每月轮换密钥。"],
	[["1. Build.\n2. Test.", "1. Lint.\n2. Ship."], "1. Build. Lint.\n2. Test. Ship."],
	[["Use Redis for caching. It needs auth.", "Use Redis for caching. Postgres stores sessions."], "Use Redis for caching. Postgres stores sessions. It needs auth."],
	[["Avoid large deps, e.g. lodash. Prefer stdlib.", "Avoid large deps, e.g. moment."], "Avoid large deps, e.g. moment. Lodash. Prefer stdlib."],
	[["Run tests. Deploy.", "Run tests. Tag."], "Run tests. Deploy. Run tests. Tag."],
	[["Run tests. Deploy.", "Run tests. Tag."], "Run tests. Deploy. Tag."],
];

// An earlier record that holds a later record's text after a lead-in that reverses or scopes it, or
// that the later record restates: keeping the earlier text would delete the newest statement.
const laterAbsorbed = [
	["Not allowed in this repo:\nCommit the generated dist/ folder.", "Commit the generated dist/ folder."],
	["Scartato nella revisione del 2025:\nUsare SQLite per la cache locale.", "Usare SQLite per la cache locale."],
	["Отклонено на ревью 2025 года:\nИспользовать SQLite для локального кэша.", "Использовать SQLite для локального кэша."],
	["2025年评审已否决！本地缓存使用SQLite。", "本地缓存使用SQLite。"],
	["Forbidden since the team grew to five: 1. Push directly to main. 2. Merge without review.", "Push directly to main."],
	["Still true in 2026? Use the legacy auth endpoint.", "Use the legacy auth endpoint."],
	["Until the v3 migration only; use the legacy auth endpoint.", "use the legacy auth endpoint."],
	["The dev server listens on port 8080. Start it with npm run dev.", "The dev server listens on port 8080."],
];

const result = {
	// A record saved again with a sentence added: the longer record restates the shorter one, which is dropped.
	restatedApplied: reworded.filter(([left, right]) => applies([left, `${left} ${right}`], `${left} ${right}`)).length,
	rewordedApplied: reworded.filter(([left, right, merge]) => applies([left, right], merge)).length,
	gluedApplied: reworded.filter(([left, right]) => applies([left, right], `${left} ${right}`)).length,
	meaningChangingApplied: meaningChanging.filter(([sources, merge]) => applies(sources, merge)).length,
	// The later record is the second source, so it is the newer one; the proposal keeps the earlier text.
	laterAbsorbedApplied: laterAbsorbed.filter(([earlier, later]) => applies([earlier, later], earlier)).length,
	// Written the other way round, the later record carries the earlier one's text and only the earlier is dropped.
	earlierDroppedApplied: laterAbsorbed.filter(([container, contained]) => applies([contained, container], container)).length,
	pairs: reworded.length, meaningChanging: meaningChanging.length, laterAbsorbed: laterAbsorbed.length,
};
console.log(result);
assert.deepEqual(result, { restatedApplied: 12, rewordedApplied: 0, gluedApplied: 0, meaningChangingApplied: 0, laterAbsorbedApplied: 0, earlierDroppedApplied: 8, pairs: 12, meaningChanging: 33, laterAbsorbed: 8 });
