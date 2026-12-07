import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { clientIp } from '../src/http';

const request = (headers: Record<string, string>, remoteAddress = '10.0.0.2') => ({ headers, socket: { remoteAddress } }) as unknown as IncomingMessage;

describe('clientIp', () => {
  it('reads X-Real-IP, which the reverse proxy sets', () => {
    expect(clientIp(request({ 'x-real-ip': ' 203.0.113.7 ', 'x-forwarded-for': '198.51.100.1' }))).toBe('203.0.113.7');
  });

  it('never takes the address a client put in X-Forwarded-For', () => {
    expect(clientIp(request({ 'x-forwarded-for': '198.51.100.1' }))).toBe('10.0.0.2');
    expect(clientIp(request({ 'x-forwarded-for': '198.51.100.2, 203.0.113.7', 'x-real-ip': '' }))).toBe('10.0.0.2');
  });
});
