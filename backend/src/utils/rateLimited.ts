import type { Request, Response } from 'express';
import { logWithReq } from '../lib/logger';
import { fail } from './apiResponse';

// Responds to a rate-limited request. express-rate-limit handlers bypass the
// error middleware, so this logs the rejection in the same request_error shape
// it uses; otherwise repeated attempts would only show up as request_finish 429.
export function rateLimited(req: Request, res: Response, code: string, message: string) {
  logWithReq(req, 'warn', 'request_error', { code, errorMessage: message });
  return fail(res, req, 429, code, message);
}
