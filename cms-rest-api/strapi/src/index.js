const READ = ['find', 'findOne'];
const WRITE = ['create', 'update', 'delete'];
const TYPES = ['api::author.author', 'api::post.post', 'api::page.page'];

async function grant(strapi, roleType, actions) {
  const role = await strapi.db.query('plugin::users-permissions.role').findOne({ where: { type: roleType } });
  for (const type of TYPES) {
    for (const action of actions) {
      const name = `${type}.${action}`;
      const existing = await strapi.db.query('plugin::users-permissions.permission').findOne({ where: { action: name, role: role.id } });
      if (!existing) {
        await strapi.db.query('plugin::users-permissions.permission').create({ data: { action: name, role: role.id } });
      }
    }
  }
  return role;
}

module.exports = {
  register() {},
  // Public can read everything; the logged-in benchmark user can also write.
  async bootstrap({ strapi }) {
    await grant(strapi, 'public', READ);
    const authenticated = await grant(strapi, 'authenticated', [...READ, ...WRITE]);
    const users = strapi.db.query('plugin::users-permissions.user');
    if (!(await users.findOne({ where: { email: 'admin@example.com' } }))) {
      await strapi.plugin('users-permissions').service('user').add({
        username: 'admin',
        email: 'admin@example.com',
        password: 'password123',
        provider: 'local',
        confirmed: true,
        role: authenticated.id,
      });
    }
  },
};
