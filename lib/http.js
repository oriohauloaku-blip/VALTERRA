// Shared HTTP error type and small helpers used by the server handlers.

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function requireCaller(caller) {
  if (!caller) throw new HttpError(401, 'Authentication required');
  return caller;
}

export function requireAdmin(caller) {
  requireCaller(caller);
  if (!caller.isAdmin) throw new HttpError(403, 'Administrator access required');
  return caller;
}

export function pick(obj, keys) {
  const out = {};
  keys.forEach((k) => {
    if (obj && obj[k] !== undefined) out[k] = obj[k];
  });
  return out;
}
