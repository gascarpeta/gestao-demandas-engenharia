// Gera uma credencial individual e seu valor protegido para configurar o acesso.
const { generateCredentials } = require("../src/backend/auth.cjs");

generateCredentials().then(({ password, hash }) => {
  console.log("Senha individual (guarde em local seguro):\n" + password);
  console.log("Hash para PILOT_PROFILE_HASHES:\n" + hash);
}).catch(error => { console.error(error.name); process.exitCode = 1; });
