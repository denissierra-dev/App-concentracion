import type { NextFunction, Request, Response } from 'express';
import { AppError } from '../errors/AppError.js';
import { isLocalClientIp } from '../security/network.js';

export interface TransportSecurityOptions {
  enforceExternalHttps: boolean;
  allowPrivateNetworkHttp?: boolean;
  hstsMaxAgeSec?: number;
}

const DEFAULT_HSTS_MAX_AGE_SEC = 31_536_000;

/**
 * Enforces HTTPS for all non-local requests while allowing local loopback traffic over HTTP.
 * Sets HSTS strictly on HTTPS responses so local HTTP endpoints are never HSTS-pinned.
 */
export function createTransportSecurityMiddleware(options: TransportSecurityOptions) {
  const allowPrivateNetworkHttp = options.allowPrivateNetworkHttp ?? false;
  const hstsMaxAgeSec = options.hstsMaxAgeSec ?? DEFAULT_HSTS_MAX_AGE_SEC;

  return (req: Request, res: Response, next: NextFunction): void => {
    const isHttps = req.secure;
    const clientIp = req.ip || req.socket.remoteAddress;
    const isLocal = isLocalClientIp(clientIp, allowPrivateNetworkHttp);

    if (options.enforceExternalHttps && !isHttps && !isLocal) {
      next(new AppError(403, 'HTTPS_REQUIRED', 'HTTPS is required for external requests'));
      return;
    }

    if (isHttps && hstsMaxAgeSec > 0) {
      res.setHeader(
        'Strict-Transport-Security',
        `max-age=${hstsMaxAgeSec}; includeSubDomains`
      );
    }

    next();
  };
}
