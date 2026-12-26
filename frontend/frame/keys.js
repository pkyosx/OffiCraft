// The public halves of the keys that sign a station's console: the main one and
// the spare. JWK, ECDSA P-256. A fork that signs its own releases lists its own.
// To replace a key, publish the page with the new key first and only then sign with
// it: a published page opens nothing signed with a key it does not list.
self.OC_FRAME_KEYS = [
  {"kty":"EC","crv":"P-256","x":"FcAUYIsZUC7Rg6E601ZMZ0FJpm_b4iLmfnGZHXdjA_8","y":"3ZKXgoQVd6SxO0Ri5pQ4y-6KbP3ol3SMqOGVjBogKYQ"},
  {"kty":"EC","crv":"P-256","x":"2fyoUGhQSwrdluED4rje8aTRVR3Gqnp0GU0whgApsEY","y":"xJui1BpkAgkoJSyNJin-fvodO6Ib96CzKL_oRZDC4K8"},
];
