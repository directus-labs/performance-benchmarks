#!/usr/bin/env node
/**
 * CMS REST API benchmark: Directus 12.7.0, Payload 4.0.0-beta.13, Strapi 5.66.0
 *
 * Each runs one at a time in Docker containers capped at --cpus=1 --memory=1g,
 * backed by the same postgres:16-alpine instance (--cpus=1 --memory=1g) with identical
 * 200 authors + 10,000 posts (8,572 published / 1,428 draft, 372 published matching "quantum" in title)
 * + 100 landing pages x 6 polymorphic blocks.
 *
 * Usage:
 *   node run.mjs [--skip-build] [--duration 10] [--connections 30]
 */

import { execFile, execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const skipBuild = args.includes('--skip-build');
const durationSec = Number(getArg('--duration') ?? 10);
const connections = Number(getArg('--connections') ?? 30);

const NET = 'bench-dvp-net';
const PG_NAME = 'bench-dvp-pg';
const DIRECTUS_IMAGE = 'directus/directus:12.7.0';
const PAYLOAD_IMAGE = 'bench-dvp-payload-v4:local';
const STRAPI_IMAGE = 'bench-strapi:local';
const DIRECTUS_DIR = path.join(__dirname, 'directus');
const STRAPI_DIR = path.join(__dirname, 'strapi');

function getArg(flag) {
	const idx = args.indexOf(flag);
	return idx >= 0 ? args[idx + 1] : undefined;
}

function sh(cmd, cmdArgs, opts = {}) {
	return execFileSync(cmd, cmdArgs, {
		encoding: 'utf8',
		stdio: opts.stdio ?? 'pipe',
		cwd: opts.cwd ?? __dirname,
		...opts,
	});
}

function directusEnv(...files) {
	return files.flatMap((file) =>
		fs
			.readFileSync(path.join(DIRECTUS_DIR, 'env', `${file}.env`), 'utf8')
			.split('\n')
			.map((line) => line.trim())
			.filter((line) => line && !line.startsWith('#')),
	);
}

function tryRm(name) {
	spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
}

function psql(db, sqlText) {
	const res = spawnSync(
		'docker',
		['exec', '-i', PG_NAME, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', db],
		{ input: sqlText, encoding: 'utf8' },
	);
	if (res.status !== 0) {
		throw new Error(`psql (${db}) failed:\n${res.stderr}\n${res.stdout}`);
	}
	return res.stdout;
}

async function waitForUrl(url, timeoutMs = 90_000) {
	const start = Date.now();
	while (Date.now() - start < timeoutMs) {
		try {
			const res = await fetch(url, { headers: { connection: 'close' } });
			if (res.ok) return Date.now() - start;
		} catch {
			// not ready yet
		}
		await new Promise((r) => setTimeout(r, 100));
	}
	throw new Error(`Timed out waiting for ${url} after ${timeoutMs}ms`);
}

function getContainerMemMiB(name) {
	try {
		const out = sh('docker', ['stats', '--no-stream', '--format', '{{.MemUsage}}', name]).trim();
		const used = out.split('/')[0]?.trim() ?? '';
		const m = /^([\d.]+)\s*([KMG]i?B)$/i.exec(used);
		if (!m) return null;
		const val = Number(m[1]);
		const unit = m[2].toUpperCase();
		if (unit.startsWith('G')) return Math.round(val * 1024 * 10) / 10;
		if (unit.startsWith('M')) return Math.round(val * 10) / 10;
		if (unit.startsWith('K')) return Math.round((val / 1024) * 10) / 10;
		return null;
	} catch {
		return null;
	}
}

async function getContainerMemMiBAsync(name) {
	try {
		const { stdout } = await execFileAsync('docker', [
			'stats',
			'--no-stream',
			'--format',
			'{{.MemUsage}}',
			name,
		]);
		const used = stdout.trim().split('/')[0]?.trim() ?? '';
		const m = /^([\d.]+)\s*([KMG]i?B)$/i.exec(used);
		if (!m) return null;
		const val = Number(m[1]);
		const unit = m[2].toUpperCase();
		if (unit.startsWith('G')) return Math.round(val * 1024 * 10) / 10;
		if (unit.startsWith('M')) return Math.round(val * 10) / 10;
		if (unit.startsWith('K')) return Math.round((val / 1024) * 10) / 10;
		return null;
	} catch {
		return null;
	}
}

async function runOha(url, sec, conc, opts = {}) {
	const cmdArgs = ['-z', `${sec}s`, '-c', String(conc), '--output-format', 'json'];
	if (opts.qps) {
		cmdArgs.push('-q', String(opts.qps), '--latency-correction');
	}
	if (opts.method) cmdArgs.push('-m', opts.method);
	for (const [k, v] of Object.entries(opts.headers ?? {})) {
		cmdArgs.push('-H', `${k}: ${v}`);
	}
	if (opts.body) cmdArgs.push('-d', opts.body);
	if (opts.urlsFile) {
		cmdArgs.push('--urls-from-file', opts.urlsFile);
	} else {
		cmdArgs.push(url);
	}
	const { stdout } = await execFileAsync('oha', cmdArgs, { maxBuffer: 10 * 1024 * 1024 });
	const data = JSON.parse(stdout);
	const statusCodes = data.statusCodeDistribution ?? {};
	const errorDist = data.errorDistribution ?? {};
	const okCount = statusCodes['200'] ?? 0;
	const httpReqs = Object.values(statusCodes).reduce((a, b) => a + b, 0);
	const transportErrors = Object.values(errorDist).reduce((a, b) => a + b, 0);
	const totalReqs = httpReqs + transportErrors;
	const p50 = (data.latencyPercentiles?.p50 ?? 0) * 1000;
	const p95 = (data.latencyPercentiles?.p95 ?? 0) * 1000;
	const p99 = (data.latencyPercentiles?.p99 ?? 0) * 1000;
	return {
		rps: Math.round((data.summary?.requestsPerSec ?? 0) * 10) / 10,
		p50Ms: Math.round(p50 * 10) / 10,
		p95Ms: Math.round(p95 * 10) / 10,
		p99Ms: Math.round(p99 * 10) / 10,
		totalReqs,
		ok200: okCount,
		non200: httpReqs - okCount,
		transportErrors,
	};
}

async function verifyEndpoint(name, url, checkFn, opts = {}) {
	const res = await fetch(url, {
		method: opts.method ?? 'GET',
		headers: { connection: 'close', ...(opts.headers ?? {}) },
		body: opts.body,
	});
	const rawText = await res.text();
	if (!res.ok) {
		throw new Error(`[${name}] ${url} returned HTTP ${res.status}: ${rawText.slice(0, 300)}`);
	}
	const responseBytes = Buffer.byteLength(rawText, 'utf8');
	const json = JSON.parse(rawText);
	checkFn(json);
	return responseBytes;
}

const SEED_POSTS_AND_AUTHORS_SQL = (authorCol, statusCast = '') => `
INSERT INTO authors (id, name, bio, created_at, updated_at)
SELECT
  ('10000000-0000-4000-8000-' || lpad(to_hex(g), 12, '0'))::uuid,
  'Author ' || g,
  'Bio for author number ' || g || ' writing about backend engineering and APIs.',
  TIMESTAMPTZ '2025-01-01 00:00:00Z' + (g || ' hours')::interval,
  TIMESTAMPTZ '2025-01-01 00:00:00Z' + (g || ' hours')::interval
FROM generate_series(1, 200) AS g
ON CONFLICT DO NOTHING;

INSERT INTO posts (id, title, slug, body, status, ${authorCol}, created_at, updated_at)
SELECT
  ('00000000-0000-4000-8000-' || lpad(to_hex(g), 12, '0'))::uuid,
  CASE WHEN g % 23 = 0 THEN 'Quantum Architecture Guide #' || g ELSE 'Engineering Deep Dive #' || g END,
  'post-' || g,
  CASE WHEN g % 23 = 0
    THEN 'Exploring quantum indexing patterns and typed APIs in article #' || g || '. ' || repeat('Lorem ipsum dolor sit amet. ', 6)
    ELSE 'Practical backend engineering notes and SQL performance tips in article #' || g || '. ' || repeat('Lorem ipsum dolor sit amet. ', 6)
  END,
  (CASE WHEN g % 7 = 0 THEN 'draft' ELSE 'published' END)${statusCast},
  ('10000000-0000-4000-8000-' || lpad(to_hex((g % 200) + 1), 12, '0'))::uuid,
  TIMESTAMPTZ '2025-02-01 00:00:00Z' + (g || ' minutes')::interval,
  TIMESTAMPTZ '2025-02-01 00:00:00Z' + (g || ' minutes')::interval
FROM generate_series(1, 10000) AS g
ON CONFLICT DO NOTHING;

CREATE INDEX IF NOT EXISTS idx_posts_created_at ON posts (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_status ON posts (status);
CREATE INDEX IF NOT EXISTS idx_posts_author ON posts (${authorCol});
ANALYZE authors;
ANALYZE posts;
`;

const SEED_M2A_PAGES_SQL = (heroCol, ctaCol, rtCol) => `
INSERT INTO pages (id, title, slug, created_at, updated_at)
SELECT
  ('20000000-0000-4000-8000-' || lpad(to_hex(g), 12, '0'))::uuid,
  'Landing Page #' || g,
  'page-' || g,
  TIMESTAMPTZ '2025-03-01 00:00:00Z' + (g || ' hours')::interval,
  TIMESTAMPTZ '2025-03-01 00:00:00Z' + (g || ' hours')::interval
FROM generate_series(1, 100) AS g
ON CONFLICT DO NOTHING;

INSERT INTO page_hero (id, headline, subheadline, created_at, updated_at)
SELECT
  ('30000000-0000-4000-8000-' || lpad(to_hex(g), 12, '0'))::uuid,
  'Hero Headline #' || g,
  'Subheadline copy for hero block #' || g,
  now(), now()
FROM generate_series(1, 200) AS g
ON CONFLICT DO NOTHING;

INSERT INTO page_cta (id, title, button_label, button_href, created_at, updated_at)
SELECT
  ('40000000-0000-4000-8000-' || lpad(to_hex(g), 12, '0'))::uuid,
  'Call to Action #' || g,
  'Get Started',
  '/signup/' || g,
  now(), now()
FROM generate_series(1, 200) AS g
ON CONFLICT DO NOTHING;

INSERT INTO page_richtext (id, heading, content, created_at, updated_at)
SELECT
  ('50000000-0000-4000-8000-' || lpad(to_hex(g), 12, '0'))::uuid,
  'Section Heading #' || g,
  'Rich editorial block content #' || g || '. ' || repeat('Modular page copy. ', 4),
  now(), now()
FROM generate_series(1, 200) AS g
ON CONFLICT DO NOTHING;

INSERT INTO pages_sections (id, pages_id, collection, item, sort)
SELECT ('60000000-0000-4000-8000-' || lpad(to_hex((p - 1) * 6 + 1), 12, '0'))::uuid, ('20000000-0000-4000-8000-' || lpad(to_hex(p), 12, '0'))::uuid, '${heroCol}', ('30000000-0000-4000-8000-' || lpad(to_hex(p * 2 - 1), 12, '0'))::uuid, 1 FROM generate_series(1, 100) AS p
UNION ALL
SELECT ('60000000-0000-4000-8000-' || lpad(to_hex((p - 1) * 6 + 2), 12, '0'))::uuid, ('20000000-0000-4000-8000-' || lpad(to_hex(p), 12, '0'))::uuid, '${rtCol}', ('50000000-0000-4000-8000-' || lpad(to_hex(p * 2 - 1), 12, '0'))::uuid, 2 FROM generate_series(1, 100) AS p
UNION ALL
SELECT ('60000000-0000-4000-8000-' || lpad(to_hex((p - 1) * 6 + 3), 12, '0'))::uuid, ('20000000-0000-4000-8000-' || lpad(to_hex(p), 12, '0'))::uuid, '${ctaCol}', ('40000000-0000-4000-8000-' || lpad(to_hex(p * 2 - 1), 12, '0'))::uuid, 3 FROM generate_series(1, 100) AS p
UNION ALL
SELECT ('60000000-0000-4000-8000-' || lpad(to_hex((p - 1) * 6 + 4), 12, '0'))::uuid, ('20000000-0000-4000-8000-' || lpad(to_hex(p), 12, '0'))::uuid, '${heroCol}', ('30000000-0000-4000-8000-' || lpad(to_hex(p * 2), 12, '0'))::uuid, 4 FROM generate_series(1, 100) AS p
UNION ALL
SELECT ('60000000-0000-4000-8000-' || lpad(to_hex((p - 1) * 6 + 5), 12, '0'))::uuid, ('20000000-0000-4000-8000-' || lpad(to_hex(p), 12, '0'))::uuid, '${rtCol}', ('50000000-0000-4000-8000-' || lpad(to_hex(p * 2), 12, '0'))::uuid, 5 FROM generate_series(1, 100) AS p
UNION ALL
SELECT ('60000000-0000-4000-8000-' || lpad(to_hex((p - 1) * 6 + 6), 12, '0'))::uuid, ('20000000-0000-4000-8000-' || lpad(to_hex(p), 12, '0'))::uuid, '${ctaCol}', ('40000000-0000-4000-8000-' || lpad(to_hex(p * 2), 12, '0'))::uuid, 6 FROM generate_series(1, 100) AS p
ON CONFLICT DO NOTHING;

CREATE INDEX IF NOT EXISTS idx_pages_sections_pages_id ON pages_sections (pages_id, sort);
CREATE INDEX IF NOT EXISTS idx_pages_created_at ON pages (created_at DESC);
ANALYZE pages;
ANALYZE pages_sections;
ANALYZE page_hero;
ANALYZE page_cta;
ANALYZE page_richtext;
`;

async function buildImages() {
	if (skipBuild) {
		console.log('Skipping image builds (--skip-build)');
		return;
	}
	console.log('\n[1/2] Building Payload and Strapi Docker images...');
	sh('docker', ['build', '-t', PAYLOAD_IMAGE, path.join(__dirname, 'payload')], { stdio: 'inherit' });
	sh('docker', ['build', '-t', STRAPI_IMAGE, STRAPI_DIR], { stdio: 'inherit' });
}

async function startPostgres() {
	console.log('\n[2/2] Starting shared Postgres 16 container (1 vCPU, 1 GiB RAM)...');
	tryRm(PG_NAME);
	spawnSync('docker', ['network', 'create', NET], { stdio: 'ignore' });
	sh('docker', [
		'run',
		'-d',
		'--name',
		PG_NAME,
		'--network',
		NET,
		'--cpus=1',
		'--memory=1g',
		'--memory-swap=1g',
		'-e',
		'POSTGRES_PASSWORD=postgres',
		'postgres:16-alpine',
	]);

	for (let i = 0; i < 40; i++) {
		const r = spawnSync('docker', ['exec', PG_NAME, 'pg_isready', '-U', 'postgres']);
		if (r.status === 0) break;
		await new Promise((res) => setTimeout(res, 250));
	}
	await new Promise((res) => setTimeout(res, 2000));
	for (let i = 0; i < 20; i++) {
		const r = spawnSync('docker', [
			'exec',
			PG_NAME,
			'psql',
			'-U',
			'postgres',
			'-d',
			'postgres',
			'-c',
			'SELECT 1',
		]);
		if (r.status === 0) break;
		await new Promise((res) => setTimeout(res, 250));
	}

	psql('postgres', `
		CREATE DATABASE bench_directus;
		CREATE DATABASE bench_payload;
		CREATE DATABASE bench_strapi;
	`);
}

async function setupDirectusDb() {
	const name = 'bench-dvp-directus-bootstrap';
	tryRm(name);
	sh('docker', [
		'run',
		'--rm',
		'--name',
		name,
		'--network',
		NET,
		...[...directusEnv('base', 'default'), 'ADMIN_EMAIL=admin@example.com', 'ADMIN_PASSWORD=password123'].flatMap((e) => ['-e', e]),
		DIRECTUS_IMAGE,
		'node',
		'cli.js',
		'bootstrap',
	]);

	psql(
		'bench_directus',
		`
		${fs.readFileSync(path.join(DIRECTUS_DIR, 'schema.sql'), 'utf8')}
		${SEED_POSTS_AND_AUTHORS_SQL('author_id')}
		${SEED_M2A_PAGES_SQL('page_hero', 'page_cta', 'page_richtext')}
	`,
	);

	const permContainer = 'bench-dvp-directus-perms';
	tryRm(permContainer);
	sh('docker', [
		'run',
		'-d',
		'--name',
		permContainer,
		'--network',
		NET,
		'-p',
		'4012:8055',
		...directusEnv('base', 'default').flatMap((e) => ['-e', e]),
		DIRECTUS_IMAGE,
	]);
	await waitForUrl('http://localhost:4012/server/ping', 90_000);
	const loginRes = await fetch('http://localhost:4012/auth/login', {
		method: 'POST',
		headers: { 'content-type': 'application/json', connection: 'close' },
		body: JSON.stringify({ email: 'admin@example.com', password: 'password123' }),
	});
	const { data: loginData } = await loginRes.json();
	const token = loginData?.access_token;
	if (!token) throw new Error('Failed to authenticate as Directus admin during setup');
	for (const perm of JSON.parse(fs.readFileSync(path.join(DIRECTUS_DIR, 'permissions.json'), 'utf8'))) {
		const pr = await fetch('http://localhost:4012/permissions', {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				authorization: `Bearer ${token}`,
				connection: 'close',
			},
			body: JSON.stringify(perm),
		});
		if (!pr.ok) {
			throw new Error(`Failed to create Directus permission: ${pr.status} ${await pr.text()}`);
		}
	}
	tryRm(permContainer);
}

async function setupPayloadDb() {
	const name = 'bench-dvp-payload-bootstrap';
	tryRm(name);
	sh('docker', [
		'run',
		'-d',
		'--name',
		name,
		'--network',
		NET,
		'-p',
		'4013:4003',
		'-e',
		'CI=true',
		'-e',
		'NODE_ENV=development',
		'-e',
		`DATABASE_URL=postgres://postgres:postgres@${PG_NAME}:5432/bench_payload`,
		'-e',
		'PAYLOAD_SECRET=bench-secret-must-be-at-least-32-chars-long',
		PAYLOAD_IMAGE,
		'npx',
		'next',
		'dev',
		'-H',
		'0.0.0.0',
		'-p',
		'4003',
	]);
	await waitForUrl('http://localhost:4013/api/authors?limit=1', 90_000);
	tryRm(name);

	const enumType = psql(
		'bench_payload',
		`SELECT udt_name FROM information_schema.columns WHERE table_name = 'posts' AND column_name = 'status';`,
	)
		.split('\n')
		.map((l) => l.trim())
		.find((l) => l.startsWith('enum_'));
	const statusCast = enumType ? `::"${enumType}"` : '';

	psql(
		'bench_payload',
		`
		${SEED_POSTS_AND_AUTHORS_SQL('author_id', statusCast)}
		INSERT INTO pages (id, title, slug, created_at, updated_at)
		SELECT
		  ('20000000-0000-4000-8000-' || lpad(to_hex(g), 12, '0'))::uuid,
		  'Landing Page #' || g,
		  'page-' || g,
		  TIMESTAMPTZ '2025-03-01 00:00:00Z' + (g || ' hours')::interval,
		  TIMESTAMPTZ '2025-03-01 00:00:00Z' + (g || ' hours')::interval
		FROM generate_series(1, 100) AS g
		ON CONFLICT DO NOTHING;

		INSERT INTO pages_blocks_hero (_order, _parent_id, _path, id, headline, subheadline)
		SELECT 1, ('20000000-0000-4000-8000-' || lpad(to_hex(p), 12, '0'))::uuid, 'sections', 'h1-' || p, 'Hero Headline #' || (p * 2 - 1), 'Subheadline copy for hero block #' || (p * 2 - 1) FROM generate_series(1, 100) AS p
		UNION ALL
		SELECT 4, ('20000000-0000-4000-8000-' || lpad(to_hex(p), 12, '0'))::uuid, 'sections', 'h2-' || p, 'Hero Headline #' || (p * 2), 'Subheadline copy for hero block #' || (p * 2) FROM generate_series(1, 100) AS p
		ON CONFLICT DO NOTHING;

		INSERT INTO pages_blocks_richtext (_order, _parent_id, _path, id, heading, content)
		SELECT 2, ('20000000-0000-4000-8000-' || lpad(to_hex(p), 12, '0'))::uuid, 'sections', 'r1-' || p, 'Section Heading #' || (p * 2 - 1), 'Rich editorial block content #' || (p * 2 - 1) || '. ' || repeat('Modular page copy. ', 4) FROM generate_series(1, 100) AS p
		UNION ALL
		SELECT 5, ('20000000-0000-4000-8000-' || lpad(to_hex(p), 12, '0'))::uuid, 'sections', 'r2-' || p, 'Section Heading #' || (p * 2), 'Rich editorial block content #' || (p * 2) || '. ' || repeat('Modular page copy. ', 4) FROM generate_series(1, 100) AS p
		ON CONFLICT DO NOTHING;

		INSERT INTO pages_blocks_cta (_order, _parent_id, _path, id, title, button_label, button_href)
		SELECT 3, ('20000000-0000-4000-8000-' || lpad(to_hex(p), 12, '0'))::uuid, 'sections', 'c1-' || p, 'Call to Action #' || (p * 2 - 1), 'Get Started', '/signup/' || (p * 2 - 1) FROM generate_series(1, 100) AS p
		UNION ALL
		SELECT 6, ('20000000-0000-4000-8000-' || lpad(to_hex(p), 12, '0'))::uuid, 'sections', 'c2-' || p, 'Call to Action #' || (p * 2), 'Get Started', '/signup/' || (p * 2) FROM generate_series(1, 100) AS p
		ON CONFLICT DO NOTHING;

		ANALYZE pages;
		ANALYZE pages_blocks_hero;
		ANALYZE pages_blocks_richtext;
		ANALYZE pages_blocks_cta;
	`,
	);
}

const STRAPI_ENV = [`DATABASE_URL=postgres://postgres:postgres@${PG_NAME}:5432/bench_strapi`];

async function setupStrapiDb() {
	// First boot creates the tables, the public read permissions and the admin@example.com user (src/index.js).
	const name = 'bench-dvp-strapi-bootstrap';
	tryRm(name);
	sh('docker', [
		'run',
		'-d',
		'--name',
		name,
		'--network',
		NET,
		'-p',
		'4014:1337',
		...STRAPI_ENV.flatMap((e) => ['-e', e]),
		STRAPI_IMAGE,
	]);
	await waitForUrl('http://localhost:4014/api/authors', 90_000);
	tryRm(name);
	psql('bench_strapi', fs.readFileSync(path.join(STRAPI_DIR, 'seed.sql'), 'utf8'));
}

async function benchmarkContender(cfg) {
	console.log(`\n=== Benchmarking ${cfg.label} (1 vCPU, 1 GiB RAM) ===`);
	tryRm(cfg.containerName);

	const t0 = Date.now();
	sh('docker', [
		'run',
		'-d',
		'--name',
		cfg.containerName,
		'--network',
		NET,
		'--cpus=1',
		'--memory=1g',
		'--memory-swap=1g',
		'-p',
		`${cfg.hostPort}:${cfg.containerPort}`,
		...cfg.env.flatMap((e) => ['-e', e]),
		cfg.image,
	]);

	await waitForUrl(cfg.readyUrl, 90_000);
	const coldStartMs = Date.now() - t0;
	const idleMemMiB = getContainerMemMiB(cfg.containerName);
	console.log(`  Cold start: ${coldStartMs} ms | Idle mem: ${idleMemMiB} MiB`);

	const authHeaders = cfg.getAuthHeaders ? await cfg.getAuthHeaders() : {};
	let peakMemMiB = idleMemMiB ?? 0;
	const workloads = {};
	for (const wl of cfg.workloads) {
		const reqOpts = {
			method: wl.method,
			headers: { ...(wl.auth ? authHeaders : {}), ...(wl.headers ?? {}) },
			body: wl.body,
			qps: wl.qps,
			urlsFile: wl.urlsFile,
		};
		const responseBytes = await verifyEndpoint(`${cfg.label}/${wl.id}`, wl.url, wl.verify, reqOpts);
		await runOha(wl.url, 5, wl.connections ?? connections, reqOpts);
		let sampling = true;
		const sampler = (async () => {
			while (sampling) {
				const m = await getContainerMemMiBAsync(cfg.containerName);
				if (m !== null && m > peakMemMiB) peakMemMiB = m;
				await new Promise((r) => setTimeout(r, 1000));
			}
		})();
		const stats = await runOha(wl.url, durationSec, wl.connections ?? connections, reqOpts);
		sampling = false;
		await sampler;
		stats.responseBytes = responseBytes;
		workloads[wl.id] = stats;
		console.log(
			`  ${wl.id.padEnd(20)} ${String(stats.rps).padStart(7)} req/s | p50 ${String(stats.p50Ms).padStart(5)}ms | p99 ${String(stats.p99Ms).padStart(5)}ms | ${String(Math.round((responseBytes / 1024) * 10) / 10).padStart(6)} KB | err: ${stats.non200 + stats.transportErrors}`,
		);
		if (stats.non200 > 0 || stats.transportErrors > Math.max(50, stats.totalReqs * 0.01)) {
			throw new Error(
				`[${cfg.label}/${wl.id}] Failed with non200=${stats.non200}, transportErrors=${stats.transportErrors}/${stats.totalReqs}`,
			);
		}
	}

	const finalMem = getContainerMemMiB(cfg.containerName);
	if (finalMem !== null && finalMem > peakMemMiB) peakMemMiB = finalMem;
	console.log(`  Peak mem (sampled): ${peakMemMiB} MiB`);
	tryRm(cfg.containerName);

	return { label: cfg.label, coldStartMs, idleMemMiB, peakMemMiB, workloads };
}

async function main() {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-dvp-urls-'));
	try {
		await buildImages();
		await startPostgres();

		console.log('\nSeeding identical 200 authors + 10,000 posts + 100 pages into each database...');
		await setupDirectusDb();
		await setupPayloadDb();
		await setupStrapiDb();

		const patchPostIds = psql(
			'bench_directus',
			`SELECT id FROM posts WHERE status = 'published' AND title NOT ILIKE '%quantum%' ORDER BY created_at ASC LIMIT 20;`,
		)
			.split('\n')
			.map((l) => l.trim())
			.filter((l) => /^[0-9a-f-]{36}$/i.test(l));
		if (patchPostIds.length !== 20) throw new Error(`Expected 20 sample post UUIDs, got ${patchPostIds.length}`);
		const samplePostId = patchPostIds[0];

		const directusPatchUrlsFile = path.join(tmpDir, 'directus-patch-urls.txt');
		fs.writeFileSync(
			directusPatchUrlsFile,
			patchPostIds.map((id) => `http://localhost:4012/items/posts/${id}`).join('\n') + '\n',
		);
		const payloadPatchUrlsFile = path.join(tmpDir, 'payload-patch-urls.txt');
		fs.writeFileSync(
			payloadPatchUrlsFile,
			patchPostIds.map((id) => `http://localhost:4013/api/posts/${id}`).join('\n') + '\n',
		);

		const strapiPatchUrlsFile = path.join(tmpDir, 'strapi-patch-urls.txt');
		fs.writeFileSync(
			strapiPatchUrlsFile,
			patchPostIds.map((id) => `http://localhost:4014/api/posts/${id}`).join('\n') + '\n',
		);

		const results = [];

		const directusWorkloads = [
			{
				id: 'get_by_id',
				url: `http://localhost:4012/items/posts/${samplePostId}`,
				verify: (j) => {
					if (j.data?.id !== samplePostId || !j.data?.title) throw new Error('expected post by id');
				},
			},
			{
				id: 'list_25',
				url: 'http://localhost:4012/items/posts?filter[status][_eq]=published&limit=25&sort=-created_at&meta=filter_count',
				verify: (j) => {
					if (!Array.isArray(j.data) || j.data.length !== 25 || j.meta?.filter_count !== 8572)
						throw new Error(`expected 25 published rows + filter_count 8572, got ${j.data?.length}/${j.meta?.filter_count}`);
					if (j.data.some((r) => r.status !== 'published')) throw new Error('found non-published row');
				},
			},
			{
				id: 'list_with_author',
				url: 'http://localhost:4012/items/posts?filter[status][_eq]=published&fields=id,title,author_id.name&limit=25&sort=-created_at&meta=filter_count',
				verify: (j) => {
					if (!Array.isArray(j.data) || j.data.length !== 25 || j.meta?.filter_count !== 8572)
						throw new Error(`expected 25 rows + filter_count 8572, got ${j.data?.length}/${j.meta?.filter_count}`);
					if (!j.data.every((r) => r.author_id?.name && r.body === undefined))
						throw new Error('expected projected author_id.name without body');
				},
			},
			{
				id: 'authors_with_posts',
				url: 'http://localhost:4012/items/authors?limit=20&fields=id,name,posts.id,posts.title&deep[posts][_limit]=5',
				verify: (j) => {
					if (!Array.isArray(j.data) || j.data.length !== 20) throw new Error('expected 20 authors');
					if (!j.data.every((a) => Array.isArray(a.posts) && a.posts.length === 5 && a.posts[0]?.title && a.posts[0]?.body === undefined))
						throw new Error('expected 20 authors x 5 projected posts (no body)');
				},
			},
			{
				id: 'page_blocks_m2a',
				url: 'http://localhost:4012/items/pages?limit=20&fields=id,title,slug,sections.collection,sections.item.*',
				verify: (j) => {
					if (!Array.isArray(j.data) || j.data.length !== 20) throw new Error('expected 20 pages');
					if (!j.data.every((p) => Array.isArray(p.sections) && p.sections.length === 6 && p.sections[0]?.item?.headline))
						throw new Error('expected 20 pages x 6 hydrated M2A blocks');
				},
			},
			{
				id: 'keyword_search',
				url: 'http://localhost:4012/items/posts?filter[status][_eq]=published&filter[title][_icontains]=quantum&limit=25&meta=filter_count',
				verify: (j) => {
					if (!Array.isArray(j.data) || j.data.length !== 25 || j.meta?.filter_count !== 372)
						throw new Error(`expected 25 search rows + filter_count 372, got ${j.data?.length}/${j.meta?.filter_count}`);
				},
			},
			{
				id: 'list_100_large',
				url: 'http://localhost:4012/items/posts?filter[status][_eq]=published&fields=id,title,slug,body,status,created_at,author_id.name&limit=100&sort=-created_at&meta=filter_count',
				verify: (j) => {
					if (!Array.isArray(j.data) || j.data.length !== 100 || j.meta?.filter_count !== 8572)
						throw new Error(`expected 100 rows + filter_count 8572, got ${j.data?.length}/${j.meta?.filter_count}`);
					if (!j.data[0]?.body || !j.data[0]?.author_id?.name) throw new Error('expected full body + author_id.name');
				},
			},
			{
				id: 'fixed_rate_200rps',
				qps: 200,
				connections: 30,
				url: 'http://localhost:4012/items/posts?filter[status][_eq]=published&fields=id,title,author_id.name&limit=25&sort=-created_at&meta=filter_count',
				verify: (j) => {
					if (!Array.isArray(j.data) || j.data.length !== 25 || j.meta?.filter_count !== 8572)
						throw new Error('expected 25 rows + filter_count 8572');
				},
			},
			{
				id: 'auth_list_25',
				auth: true,
				url: 'http://localhost:4012/items/posts?limit=25&sort=-created_at&meta=filter_count',
				verify: (j) => {
					if (!Array.isArray(j.data) || j.data.length !== 25 || j.meta?.filter_count !== 10000)
						throw new Error(`expected 25 rows + filter_count 10000 as admin, got ${j.meta?.filter_count}`);
				},
			},
			{
				id: 'auth_patch',
				auth: true,
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ title: 'Updated Benchmark Post' }),
				url: `http://localhost:4012/items/posts/${samplePostId}`,
				urlsFile: directusPatchUrlsFile,
				verify: (j) => {
					if (j.data?.title !== 'Updated Benchmark Post') throw new Error('PATCH failed');
				},
			},
		];

		const directusGetAuth = async () => {
			const loginRes = await fetch('http://localhost:4012/auth/login', {
				method: 'POST',
				headers: { 'content-type': 'application/json', connection: 'close' },
				body: JSON.stringify({ email: 'admin@example.com', password: 'password123' }),
			});
			const { data } = await loginRes.json();
			if (!data?.access_token) throw new Error('Directus login failed');
			return { authorization: `Bearer ${data.access_token}` };
		};


		results.push(
			await benchmarkContender({
				label: 'Directus 12.7.0',
				containerName: 'bench-dvp-directus',
				image: DIRECTUS_IMAGE,
				hostPort: 4012,
				containerPort: 8055,
				env: directusEnv('base', 'default'),
				readyUrl: 'http://localhost:4012/server/ping',
				getAuthHeaders: directusGetAuth,
				workloads: directusWorkloads,
			}),
		);

		results.push(
			await benchmarkContender({
				label: 'Directus 12.7.0 (cached)',
				containerName: 'bench-dvp-directus-cached',
				image: DIRECTUS_IMAGE,
				hostPort: 4012,
				containerPort: 8055,
				env: directusEnv('base', 'cache'),
				readyUrl: 'http://localhost:4012/server/ping',
				getAuthHeaders: directusGetAuth,
				workloads: directusWorkloads,
			}),
		);

		results.push(
			await benchmarkContender({
				label: 'Directus 12.7.0 (schema frozen)',
				containerName: 'bench-dvp-directus-frozen',
				image: DIRECTUS_IMAGE,
				hostPort: 4012,
				containerPort: 8055,
				env: directusEnv('base', 'schema-freeze'),
				readyUrl: 'http://localhost:4012/server/ping',
				getAuthHeaders: directusGetAuth,
				workloads: directusWorkloads,
			}),
		);

		results.push(
			await benchmarkContender({
				label: 'Directus 12.7.0 (cached, schema frozen)',
				containerName: 'bench-dvp-directus-cached-frozen',
				image: DIRECTUS_IMAGE,
				hostPort: 4012,
				containerPort: 8055,
				env: directusEnv('base', 'freeze-and-cache'),
				readyUrl: 'http://localhost:4012/server/ping',
				getAuthHeaders: directusGetAuth,
				workloads: directusWorkloads,
			}),
		);

		results.push(
			await benchmarkContender({
				label: 'Payload 4.0-beta',
				containerName: 'bench-dvp-payload',
				image: PAYLOAD_IMAGE,
				hostPort: 4013,
				containerPort: 4003,
				env: [
					`DATABASE_URL=postgres://postgres:postgres@${PG_NAME}:5432/bench_payload`,
					'PAYLOAD_SECRET=bench-secret-must-be-at-least-32-chars-long',
				],
				readyUrl: 'http://localhost:4013/api/health',
				getAuthHeaders: async () => {
					const reg = await fetch('http://localhost:4013/api/users/first-register', {
						method: 'POST',
						headers: { 'content-type': 'application/json', connection: 'close' },
						body: JSON.stringify({ email: 'admin@example.com', password: 'password123', role: 'admin' }),
					});
					const regJson = await reg.json();
					let token = regJson?.token;
					if (!token) {
						const login = await fetch('http://localhost:4013/api/users/login', {
							method: 'POST',
							headers: { 'content-type': 'application/json', connection: 'close' },
							body: JSON.stringify({ email: 'admin@example.com', password: 'password123' }),
						});
						token = (await login.json())?.token;
					}
					if (!token) throw new Error('Payload admin auth failed');
					return { authorization: `JWT ${token}` };
				},
				workloads: [
					{
						id: 'get_by_id',
						url: `http://localhost:4013/api/posts/${samplePostId}?depth=0`,
						verify: (j) => {
							if (j.id !== samplePostId || !j.title) throw new Error('expected post by id');
						},
					},
					{
						id: 'list_25',
						url: 'http://localhost:4013/api/posts?where[status][equals]=published&limit=25&sort=-createdAt&depth=0',
						verify: (j) => {
							if (!Array.isArray(j.docs) || j.docs.length !== 25 || j.totalDocs !== 8572)
								throw new Error(`expected 25 published docs + totalDocs 8572, got ${j.docs?.length}/${j.totalDocs}`);
							if (j.docs.some((r) => r.status !== 'published')) throw new Error('found non-published doc');
						},
					},
					{
						id: 'list_with_author',
						url: 'http://localhost:4013/api/posts?where[status][equals]=published&select[title]=true&select[author]=true&populate[authors][name]=true&limit=25&sort=-createdAt&depth=1',
						verify: (j) => {
							if (!Array.isArray(j.docs) || j.docs.length !== 25 || j.totalDocs !== 8572)
								throw new Error(`expected 25 docs + totalDocs 8572, got ${j.docs?.length}/${j.totalDocs}`);
							if (!j.docs.every((r) => r.author?.name && r.body === undefined))
								throw new Error('expected projected author.name without body');
						},
					},
					{
						id: 'authors_with_posts',
						url: 'http://localhost:4013/api/authors?limit=20&select[name]=true&select[posts]=true&populate[posts][title]=true&depth=1&pagination=false',
						verify: (j) => {
							if (!Array.isArray(j.docs) || j.docs.length !== 20) throw new Error('expected 20 authors');
							if (!j.docs.every((a) => Array.isArray(a.posts?.docs) && a.posts.docs.length === 5 && a.posts.docs[0]?.title && a.posts.docs[0]?.body === undefined))
								throw new Error('expected 20 authors x 5 projected posts (no body)');
						},
					},
					{
						id: 'page_blocks_m2a',
						url: 'http://localhost:4013/api/pages?limit=20&depth=1&pagination=false',
						verify: (j) => {
							if (!Array.isArray(j.docs) || j.docs.length !== 20) throw new Error('expected 20 pages');
							if (!j.docs.every((p) => Array.isArray(p.sections) && p.sections.length === 6 && p.sections[0]?.headline))
								throw new Error('expected 20 pages x 6 hydrated blocks');
						},
					},
					{
						id: 'keyword_search',
						url: 'http://localhost:4013/api/posts?where[status][equals]=published&where[title][contains]=quantum&limit=25&depth=0',
						verify: (j) => {
							if (!Array.isArray(j.docs) || j.docs.length !== 25 || j.totalDocs !== 372)
								throw new Error(`expected 25 search docs + totalDocs 372, got ${j.docs?.length}/${j.totalDocs}`);
						},
					},
					{
						id: 'list_100_large',
						url: 'http://localhost:4013/api/posts?where[status][equals]=published&select[title]=true&select[slug]=true&select[body]=true&select[status]=true&select[createdAt]=true&select[author]=true&populate[authors][name]=true&limit=100&sort=-createdAt&depth=1',
						verify: (j) => {
							if (!Array.isArray(j.docs) || j.docs.length !== 100 || j.totalDocs !== 8572)
								throw new Error(`expected 100 docs + totalDocs 8572, got ${j.docs?.length}/${j.totalDocs}`);
							if (!j.docs[0]?.body || !j.docs[0]?.author?.name) throw new Error('expected full body + author.name');
						},
					},
					{
						id: 'fixed_rate_200rps',
						qps: 200,
						connections: 30,
						url: 'http://localhost:4013/api/posts?where[status][equals]=published&select[title]=true&select[author]=true&populate[authors][name]=true&limit=25&sort=-createdAt&depth=1',
						verify: (j) => {
							if (!Array.isArray(j.docs) || j.docs.length !== 25 || j.totalDocs !== 8572)
								throw new Error('expected 25 docs + totalDocs 8572');
						},
					},
					{
						id: 'auth_list_25',
						auth: true,
						url: 'http://localhost:4013/api/posts?limit=25&sort=-createdAt&depth=0',
						verify: (j) => {
							if (!Array.isArray(j.docs) || j.docs.length !== 25 || j.totalDocs !== 10000)
								throw new Error(`expected 25 docs + totalDocs 10000 as admin, got ${j.totalDocs}`);
						},
					},
					{
						id: 'auth_patch',
						auth: true,
						method: 'PATCH',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ title: 'Updated Benchmark Post' }),
						url: `http://localhost:4013/api/posts/${samplePostId}`,
						urlsFile: payloadPatchUrlsFile,
						verify: (j) => {
							if (j.doc?.title !== 'Updated Benchmark Post') throw new Error('PATCH failed');
						},
					},
				],
			}),
		);

		// Strapi's REST API can't cap a nested list (populate[posts][limit] is rejected), so
		// authors_with_posts would return all 50 posts per author instead of 5. It is left out.
		results.push(
			await benchmarkContender({
				label: 'Strapi 5.66.0',
				containerName: 'bench-dvp-strapi',
				image: STRAPI_IMAGE,
				hostPort: 4014,
				containerPort: 1337,
				env: STRAPI_ENV,
				readyUrl: 'http://localhost:4014/_health',
				getAuthHeaders: async () => {
					const login = await fetch('http://localhost:4014/api/auth/local', {
						method: 'POST',
						headers: { 'content-type': 'application/json', connection: 'close' },
						body: JSON.stringify({ identifier: 'admin@example.com', password: 'password123' }),
					});
					const token = (await login.json())?.jwt;
					if (!token) throw new Error('Strapi login failed');
					return { authorization: `Bearer ${token}` };
				},
				workloads: [
					{
						id: 'get_by_id',
						url: `http://localhost:4014/api/posts/${samplePostId}`,
						verify: (j) => {
							if (j.data?.documentId !== samplePostId || !j.data?.title) throw new Error('expected post by id');
						},
					},
					{
						id: 'list_25',
						url: 'http://localhost:4014/api/posts?filters[status][$eq]=published&pagination[pageSize]=25&sort=createdAt:desc',
						verify: (j) => {
							if (!Array.isArray(j.data) || j.data.length !== 25 || j.meta?.pagination?.total !== 8572)
								throw new Error(`expected 25 published rows + total 8572, got ${j.data?.length}/${j.meta?.pagination?.total}`);
							if (j.data.some((r) => r.status !== 'published')) throw new Error('found non-published row');
						},
					},
					{
						id: 'list_with_author',
						url: 'http://localhost:4014/api/posts?filters[status][$eq]=published&fields[0]=title&populate[author][fields][0]=name&pagination[pageSize]=25&sort=createdAt:desc',
						verify: (j) => {
							if (!Array.isArray(j.data) || j.data.length !== 25 || j.meta?.pagination?.total !== 8572)
								throw new Error(`expected 25 rows + total 8572, got ${j.data?.length}/${j.meta?.pagination?.total}`);
							if (!j.data.every((r) => r.author?.name && r.body === undefined))
								throw new Error('expected projected author.name without body');
						},
					},
					{
						id: 'page_blocks_m2a',
						url: 'http://localhost:4014/api/pages?pagination[pageSize]=20&populate[sections]=true',
						verify: (j) => {
							if (!Array.isArray(j.data) || j.data.length !== 20) throw new Error('expected 20 pages');
							if (!j.data.every((p) => Array.isArray(p.sections) && p.sections.length === 6 && p.sections[0]?.headline))
								throw new Error('expected 20 pages x 6 hydrated blocks');
						},
					},
					{
						id: 'keyword_search',
						url: 'http://localhost:4014/api/posts?filters[status][$eq]=published&filters[title][$containsi]=quantum&pagination[pageSize]=25',
						verify: (j) => {
							if (!Array.isArray(j.data) || j.data.length !== 25 || j.meta?.pagination?.total !== 372)
								throw new Error(`expected 25 search rows + total 372, got ${j.data?.length}/${j.meta?.pagination?.total}`);
						},
					},
					{
						id: 'list_100_large',
						url: 'http://localhost:4014/api/posts?filters[status][$eq]=published&fields[0]=title&fields[1]=slug&fields[2]=body&fields[3]=status&fields[4]=createdAt&populate[author][fields][0]=name&pagination[pageSize]=100&sort=createdAt:desc',
						verify: (j) => {
							if (!Array.isArray(j.data) || j.data.length !== 100 || j.meta?.pagination?.total !== 8572)
								throw new Error(`expected 100 rows + total 8572, got ${j.data?.length}/${j.meta?.pagination?.total}`);
							if (!j.data[0]?.body || !j.data[0]?.author?.name) throw new Error('expected full body + author.name');
						},
					},
					{
						id: 'fixed_rate_200rps',
						qps: 200,
						connections: 30,
						url: 'http://localhost:4014/api/posts?filters[status][$eq]=published&fields[0]=title&populate[author][fields][0]=name&pagination[pageSize]=25&sort=createdAt:desc',
						verify: (j) => {
							if (!Array.isArray(j.data) || j.data.length !== 25 || j.meta?.pagination?.total !== 8572)
								throw new Error('expected 25 rows + total 8572');
						},
					},
					{
						id: 'auth_list_25',
						auth: true,
						url: 'http://localhost:4014/api/posts?pagination[pageSize]=25&sort=createdAt:desc',
						verify: (j) => {
							if (!Array.isArray(j.data) || j.data.length !== 25 || j.meta?.pagination?.total !== 10000)
								throw new Error(`expected 25 rows + total 10000 when logged in, got ${j.meta?.pagination?.total}`);
						},
					},
					{
						id: 'auth_patch',
						auth: true,
						method: 'PUT',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ data: { title: 'Updated Benchmark Post' } }),
						url: `http://localhost:4014/api/posts/${samplePostId}`,
						urlsFile: strapiPatchUrlsFile,
						verify: (j) => {
							if (j.data?.title !== 'Updated Benchmark Post') throw new Error('update failed');
						},
					},
				],
			}),
		);

		const report = {
			timestamp: new Date().toISOString(),
			config: {
				appCpus: 1,
				appMemory: '1g',
				postgresCpus: 1,
				postgresMemory: '1g',
				warmupSec: 5,
				durationSec,
				connections,
				authors: 200,
				posts: 10000,
				publishedPosts: 8572,
				draftPosts: 1428,
				quantumPublishedPosts: 372,
				pages: 100,
				blocksPerPage: 6,
			},
			results,
		};
		const outPath = path.join(__dirname, 'results.json');
		fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
		console.log(`\nSaved results to ${outPath}`);
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
		tryRm('bench-dvp-directus');
		tryRm('bench-dvp-directus-cached');
		tryRm('bench-dvp-directus-frozen');
		tryRm('bench-dvp-directus-cached-frozen');
		tryRm('bench-dvp-payload');
		tryRm('bench-dvp-directus-bootstrap');
		tryRm('bench-dvp-directus-perms');
		tryRm('bench-dvp-payload-bootstrap');
		tryRm('bench-dvp-strapi');
		tryRm('bench-dvp-strapi-bootstrap');
		tryRm(PG_NAME);
		spawnSync('docker', ['network', 'rm', NET], { stdio: 'ignore' });
	}
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
