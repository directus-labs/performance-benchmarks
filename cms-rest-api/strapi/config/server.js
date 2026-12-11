module.exports = ({ env }) => ({
  host: '0.0.0.0',
  port: 1337,
  app: { keys: env.array('APP_KEYS', ['bench-key-a', 'bench-key-b']) },
});
