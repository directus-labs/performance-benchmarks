-- Tables the Directus contender reads, plus the Directus metadata that registers them.
-- Runs after `directus bootstrap` has created the system tables.
CREATE TABLE authors (
	id uuid PRIMARY KEY,
	name text NOT NULL,
	bio text,
	created_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE posts (
	id uuid PRIMARY KEY,
	title text NOT NULL,
	slug text NOT NULL UNIQUE,
	body text,
	status text NOT NULL DEFAULT 'draft',
	author_id uuid REFERENCES authors(id),
	created_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE page_hero (
	id uuid PRIMARY KEY,
	headline text NOT NULL,
	subheadline text,
	created_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE page_cta (
	id uuid PRIMARY KEY,
	title text NOT NULL,
	button_label text NOT NULL,
	button_href text NOT NULL,
	created_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE page_richtext (
	id uuid PRIMARY KEY,
	heading text NOT NULL,
	content text NOT NULL,
	created_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE pages (
	id uuid PRIMARY KEY,
	title text NOT NULL,
	slug text NOT NULL UNIQUE,
	created_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE pages_sections (
	id uuid PRIMARY KEY,
	pages_id uuid NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
	collection text NOT NULL,
	item text NOT NULL,
	sort integer
);
-- accountability NULL: Directus writes no activity or revision rows for these collections.
INSERT INTO directus_collections (collection, accountability)
VALUES ('authors', NULL), ('posts', NULL), ('pages', NULL), ('pages_sections', NULL), ('page_hero', NULL), ('page_cta', NULL), ('page_richtext', NULL)
ON CONFLICT (collection) DO UPDATE SET accountability = NULL;
INSERT INTO directus_fields (collection, field, special) VALUES ('authors', 'posts', 'o2m'), ('pages', 'sections', 'm2a') ON CONFLICT DO NOTHING;
INSERT INTO directus_relations (many_collection, many_field, one_collection, one_field, sort_field)
VALUES ('posts', 'author_id', 'authors', 'posts', NULL), ('pages_sections', 'pages_id', 'pages', 'sections', 'sort') ON CONFLICT DO NOTHING;
INSERT INTO directus_relations (many_collection, many_field, one_collection, one_collection_field, one_allowed_collections)
VALUES ('pages_sections', 'item', NULL, 'collection', 'page_hero,page_cta,page_richtext') ON CONFLICT DO NOTHING;
