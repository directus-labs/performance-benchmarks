module.exports = ({ env }) => ({
  auth: { secret: env('ADMIN_JWT_SECRET', 'bench-admin-secret') },
  apiToken: { salt: env('API_TOKEN_SALT', 'bench-api-token-salt') },
  transfer: { token: { salt: env('TRANSFER_TOKEN_SALT', 'bench-transfer-salt') } },
  secrets: { encryptionKey: env('ENCRYPTION_KEY', 'bench-encryption-key') },
});
