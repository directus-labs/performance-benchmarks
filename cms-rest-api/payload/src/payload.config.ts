import { postgresAdapter } from '@payloadcms/db-postgres';
import { buildConfig } from 'payload';

export default buildConfig({
	secret: process.env.PAYLOAD_SECRET || 'bench-secret-must-be-at-least-32-chars-long',
	telemetry: false,
	db: postgresAdapter({
		idType: 'uuid',
		push: true,
		pool: {
			connectionString:
				process.env.DATABASE_URL || 'postgres://postgres:postgres@bench-pg:5432/bench_payload',
		},
	}),
	collections: [
		{
			slug: 'users',
			auth: true,
			fields: [{ name: 'role', type: 'text', defaultValue: 'admin' }],
		},
		{
			slug: 'authors',
			access: {
				read: () => true,
				create: ({ req }) => Boolean(req.user),
				update: ({ req }) => Boolean(req.user),
				delete: ({ req }) => Boolean(req.user),
			},
			fields: [
				{ name: 'name', type: 'text', required: true },
				{ name: 'bio', type: 'textarea' },
				{ name: 'posts', type: 'join', collection: 'posts', on: 'author', defaultLimit: 5 },
			],
		},
		{
			slug: 'posts',
			access: {
				read: ({ req }) => {
					if (req.user) return true;
					return { status: { equals: 'published' } };
				},
				create: ({ req }) => Boolean(req.user),
				update: ({ req }) => Boolean(req.user),
				delete: ({ req }) => Boolean(req.user),
			},
			fields: [
				{ name: 'title', type: 'text', required: true },
				{ name: 'slug', type: 'text', required: true, unique: true },
				{ name: 'body', type: 'textarea' },
				{
					name: 'status',
					type: 'select',
					defaultValue: 'draft',
					options: ['draft', 'published'],
				},
				{
					name: 'author',
					type: 'relationship',
					relationTo: 'authors',
				},
			],
		},
		{
			slug: 'pages',
			access: {
				read: () => true,
				create: ({ req }) => Boolean(req.user),
				update: ({ req }) => Boolean(req.user),
				delete: ({ req }) => Boolean(req.user),
			},
			fields: [
				{ name: 'title', type: 'text', required: true },
				{ name: 'slug', type: 'text', required: true, unique: true },
				{
					name: 'sections',
					type: 'blocks',
					blocks: [
						{
							slug: 'hero',
							fields: [
								{ name: 'headline', type: 'text', required: true },
								{ name: 'subheadline', type: 'text' },
							],
						},
						{
							slug: 'cta',
							fields: [
								{ name: 'title', type: 'text', required: true },
								{ name: 'buttonLabel', type: 'text', required: true },
								{ name: 'buttonHref', type: 'text', required: true },
							],
						},
						{
							slug: 'richtext',
							fields: [
								{ name: 'heading', type: 'text', required: true },
								{ name: 'content', type: 'textarea', required: true },
							],
						},
					],
				},
			],
		},
	],
});
