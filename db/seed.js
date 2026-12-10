// seed.js - creates test accounts so the server can be tried before the UI has login
//   node db/seed.js
const { register } = require('./accounts');

for (const name of ['alice', 'bob', 'carol', 'dave']) {
  const result = register(name, 'password123');
  console.log(name, result.ok ? 'created' : result.error);
}
