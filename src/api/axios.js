// The app no longer uses axios: this path stays so the many `import api from '.../api/axios'` call
// sites (and test mocks) keep working. The client itself, with the token and session-expiry
// handling, lives in ./http.js.
export { default } from './http';
