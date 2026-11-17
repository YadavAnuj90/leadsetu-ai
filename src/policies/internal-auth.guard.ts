import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'crypto';

@Injectable()
export class InternalAuthGuard implements CanActivate {
  constructor(private readonly configService: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{
      headers: Record<string, string | string[] | undefined>;
      path?: string;
      url?: string;
    }>();

    const url = req.path || req.url || '';
    if (url.endsWith('/health') || url === '/ai/health') {
      return true;
    }

    const expected = this.configService.get<string>('INTERNAL_API_SECRET')?.trim();
    if (!expected) {
      // Allow local development only when no INTERNAL_API_SECRET is set
      if (this.configService.get<string>('NODE_ENV') === 'production') {
        throw new UnauthorizedException('INTERNAL_API_SECRET is not configured.');
      }
      return true;
    }

    const rawHeader = req.headers['x-internal-secret'];
    const provided = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
    if (!provided) {
      throw new UnauthorizedException('Missing x-internal-secret header.');
    }

    const a = Buffer.from(provided.trim());
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new UnauthorizedException('Invalid internal service secret.');
    }
    return true;
  }
}
