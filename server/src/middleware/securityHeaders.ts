import type { NextFunction, Request, Response } from 'express';

export function isHttpsRequest(req: Request): boolean {
  if (req.secure) {
    return true;
  }
  const forwardedProto = req.headers['x-forwarded-proto'];
  if (typeof forwardedProto === 'string') {
    const first = forwardedProto.split(',')[0]?.trim().toLowerCase();
    return first === 'https';
  }
  if (Array.isArray(forwardedProto) && forwardedProto.length > 0) {
    return forwardedProto[0].split(',')[0]?.trim().toLowerCase() === 'https';
  }
  return false;
}

export function securityHeadersMiddleware(req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

  if (isHttpsRequest(req)) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  const requestPath = (req.originalUrl || req.url || req.path || '').split('?')[0];
  if (requestPath.startsWith('/api/') || requestPath === '/api') {
    res.setHeader('Cache-Control', 'no-store');
  }

  next();
}
