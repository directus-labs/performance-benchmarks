-- Runs after Strapi has booted once and created its tables. Ids match the other
-- contenders: document_id holds the same UUID the others use as their primary key.
INSERT INTO authors (id, document_id, name, bio, created_at, updated_at, published_at)
SELECT g,
  '10000000-0000-4000-8000-' || lpad(to_hex(g), 12, '0'),
  'Author ' || g,
  'Bio for author number ' || g || ' writing about backend engineering and APIs.',
  TIMESTAMP '2025-01-01 00:00:00' + (g || ' hours')::interval,
  TIMESTAMP '2025-01-01 00:00:00' + (g || ' hours')::interval,
  TIMESTAMP '2025-01-01 00:00:00' + (g || ' hours')::interval
FROM generate_series(1, 200) AS g;

INSERT INTO posts (id, document_id, title, slug, body, status, created_at, updated_at, published_at)
SELECT g,
  '00000000-0000-4000-8000-' || lpad(to_hex(g), 12, '0'),
  CASE WHEN g % 23 = 0 THEN 'Quantum Architecture Guide #' || g ELSE 'Engineering Deep Dive #' || g END,
  'post-' || g,
  CASE WHEN g % 23 = 0
    THEN 'Exploring quantum indexing patterns and typed APIs in article #' || g || '. ' || repeat('Lorem ipsum dolor sit amet. ', 6)
    ELSE 'Practical backend engineering notes and SQL performance tips in article #' || g || '. ' || repeat('Lorem ipsum dolor sit amet. ', 6)
  END,
  CASE WHEN g % 7 = 0 THEN 'draft' ELSE 'published' END,
  TIMESTAMP '2025-02-01 00:00:00' + (g || ' minutes')::interval,
  TIMESTAMP '2025-02-01 00:00:00' + (g || ' minutes')::interval,
  TIMESTAMP '2025-02-01 00:00:00' + (g || ' minutes')::interval
FROM generate_series(1, 10000) AS g;

INSERT INTO posts_author_lnk (post_id, author_id, post_ord)
SELECT g, (g % 200) + 1, g FROM generate_series(1, 10000) AS g;

INSERT INTO pages (id, document_id, title, slug, created_at, updated_at, published_at)
SELECT g,
  '20000000-0000-4000-8000-' || lpad(to_hex(g), 12, '0'),
  'Landing Page #' || g,
  'page-' || g,
  TIMESTAMP '2025-03-01 00:00:00' + (g || ' hours')::interval,
  TIMESTAMP '2025-03-01 00:00:00' + (g || ' hours')::interval,
  TIMESTAMP '2025-03-01 00:00:00' + (g || ' hours')::interval
FROM generate_series(1, 100) AS g;

INSERT INTO components_blocks_heroes (id, headline, subheadline)
SELECT g, 'Hero Headline #' || g, 'Subheadline copy for hero block #' || g FROM generate_series(1, 200) AS g;
INSERT INTO components_blocks_ctas (id, title, button_label, button_href)
SELECT g, 'Call to Action #' || g, 'Get Started', '/signup/' || g FROM generate_series(1, 200) AS g;
INSERT INTO components_blocks_richtexts (id, heading, content)
SELECT g, 'Section Heading #' || g, 'Rich editorial block content #' || g || '. ' || repeat('Modular page copy. ', 4) FROM generate_series(1, 200) AS g;

INSERT INTO pages_cmps (entity_id, cmp_id, component_type, field, "order")
SELECT p, p * 2 - 1, 'blocks.hero', 'sections', 1 FROM generate_series(1, 100) AS p
UNION ALL SELECT p, p * 2 - 1, 'blocks.richtext', 'sections', 2 FROM generate_series(1, 100) AS p
UNION ALL SELECT p, p * 2 - 1, 'blocks.cta', 'sections', 3 FROM generate_series(1, 100) AS p
UNION ALL SELECT p, p * 2, 'blocks.hero', 'sections', 4 FROM generate_series(1, 100) AS p
UNION ALL SELECT p, p * 2, 'blocks.richtext', 'sections', 5 FROM generate_series(1, 100) AS p
UNION ALL SELECT p, p * 2, 'blocks.cta', 'sections', 6 FROM generate_series(1, 100) AS p;

SELECT setval('authors_id_seq', 200);
SELECT setval('posts_id_seq', 10000);
SELECT setval('pages_id_seq', 100);
SELECT setval('posts_author_lnk_id_seq', 10000);
SELECT setval('components_blocks_heroes_id_seq', 200);
SELECT setval('components_blocks_ctas_id_seq', 200);
SELECT setval('components_blocks_richtexts_id_seq', 200);
SELECT setval('pages_cmps_id_seq', (SELECT max(id) FROM pages_cmps));

CREATE INDEX IF NOT EXISTS idx_posts_created_at ON posts (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_status ON posts (status);
CREATE INDEX IF NOT EXISTS idx_pages_created_at ON pages (created_at DESC);
ANALYZE authors; ANALYZE posts; ANALYZE posts_author_lnk; ANALYZE pages; ANALYZE pages_cmps;
ANALYZE components_blocks_heroes; ANALYZE components_blocks_ctas; ANALYZE components_blocks_richtexts;
