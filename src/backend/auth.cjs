// Protege as credenciais individuais e confere quem pode entrar no sistema.
const { randomBytes, scrypt, timingSafeEqual, createHmac } = require("node:crypto");
const { promisify } = require("node:util");

const derive = promisify(scrypt);
const options = { N: 32768, r: 8, p: 3, maxmem: 48 * 1024 * 1024 };
const cacheKey = randomBytes(32);
const verified = new Map();
const pending = new Map();

// Cria uma senha aleatória e uma representação protegida para guardar na configuração.
async function generateCredentials() {
  const password = randomBytes(24).toString("base64url");
  const salt = randomBytes(16);
  const hash = await derive(password, salt, 32, options);
  return { password, hash: `scrypt-v1$${salt.toString("hex")}$${hash.toString("hex")}` };
}

// Confere se a credencial configurada está no formato esperado.
function parseHash(value) {
  const parts = /^scrypt-v1\$([0-9a-f]{32})\$([0-9a-f]{64})$/.exec(value || "");
  if (!parts) return null;
  return { salt: Buffer.from(parts[1], "hex"), digest: Buffer.from(parts[2], "hex") };
}

function parseBasic(header) {
  const match = /^Basic ([A-Za-z0-9+/]{1,400}={0,2})$/i.exec(header || "");
  if (!match) return null;
  const credentials = Buffer.from(match[1], "base64").toString("utf8");
  const separator = credentials.indexOf(":");
  if (separator < 1) return null;
  return { username: credentials.slice(0, separator), password: credentials.slice(separator + 1) };
}

// Confere a senha informada e limita as verificações simultâneas.
async function verifyCredential(password, hash, stored) {
  if (password.length < 16) return false;

  // Cache limitado de credenciais verificadas, sem armazenar a senha.
  const fingerprint = createHmac("sha256", cacheKey).update(hash).update("\0").update(password).digest("hex");
  if ((verified.get(fingerprint) || 0) > Date.now()) return true;
  if (pending.has(fingerprint)) return pending.get(fingerprint);
  if (pending.size >= 16) return false;
  const verification = (async () => {
    const digest = await derive(password, stored.salt, stored.digest.length, options);
    if (!timingSafeEqual(digest, stored.digest)) return false;
    if (verified.size >= 128) verified.delete(verified.keys().next().value);
    verified.set(fingerprint, Date.now() + 300_000);
    return true;
  })();
  pending.set(fingerprint, verification);
  try { return await verification; }
  finally { pending.delete(fingerprint); }
}

// Relaciona cada perfil à sua credencial individual e valida o acesso.
function createProfileAuthenticator(raw) {
  const entries = JSON.parse(raw || "{}");
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) throw new Error("PILOT_PROFILE_HASHES inválido.");
  const profiles = new Map();
  const hashes = new Set();
  for (const [name, hash] of Object.entries(entries)) {
    const stored = typeof hash === "string" && parseHash(hash);
    if (!name || name.includes(":") || !stored || hashes.has(hash)) throw new Error("Credencial de perfil inválida ou duplicada.");
    hashes.add(hash);
    profiles.set(name, { hash, stored });
  }
  if (!profiles.size) throw new Error("Configure as credenciais dos perfis para o modo individual.");
  return async header => {
    const credentials = parseBasic(header);
    if (!credentials) return null;
    const profile = profiles.get(credentials.username);
    if (!profile || !(await verifyCredential(credentials.password, profile.hash, profile.stored))) return null;
    return credentials.username;
  };
}

module.exports = { generateCredentials, createProfileAuthenticator };
